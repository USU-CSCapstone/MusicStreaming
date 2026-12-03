import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { crypt, freshNonce, writeHeader } from '$lib/downloads/cipher';
import { path } from '$lib/downloads/files';
import { forgetKeys, loadKey, type KeyRecord } from '$lib/downloads/key';
import { REASON_HEADER, localUrl } from '$lib/downloads/local';
import { LISTED, SIGNED_IN_CACHE, unlist } from '$lib/image-cache';

vi.mock('$service-worker', () => ({ base: '', build: [], files: [], version: '1' }));

// The service worker's local tracks against the browser's own IndexedDB, OPFS and Cache Storage,
// which is where the key, the files and who is signed in are kept.

/** A listener the worker adds, called with a fake event. */
type Handler = (event: Record<string, unknown>) => void;

/** How many times the worker was loaded. */
let loads = 0;

/**
 * Loads the worker afresh, as the browser starts one: nothing of an earlier load is in its own
 * memory. Its listeners are kept, not added to the page.
 */
async function load() {
	const handlers: Record<string, Handler> = {};
	const spy = vi
		.spyOn(self, 'addEventListener')
		.mockImplementation((type: string, handler: unknown) => (handlers[type] = handler as Handler));
	// By a variable, so the worker's own `webworker` types stay out of the page's program; each
	// load a module of its own, as the browser keeps one per URL.
	const module = `./service-worker?load=${++loads}`;
	await import(/* @vite-ignore */ module);
	spy.mockRestore();

	/** A page's message saying `user` is signed in and listed `libraries`, or no one. */
	const tell = async (user: string | null, libraries?: string[]) => {
		let wait: Promise<unknown> = Promise.resolve();
		handlers.message({
			data: { type: 'user', user, libraries },
			waitUntil: (promise: Promise<unknown>) => (wait = promise)
		});
		await wait;
	};
	/** What the worker answers a request for `url` with, or `undefined` if it leaves it alone. */
	const answer = async (url: string, range?: string, mode = 'no-cors') => {
		let reply: Promise<Response> | undefined;
		const request = new Request(new URL(url, location.origin), {
			headers: range ? { range } : {}
		});
		handlers.fetch({
			request: Object.defineProperty(request, 'mode', { value: mode }),
			respondWith: (promise: Promise<Response>) => (reply = promise),
			waitUntil: () => {}
		});
		return reply;
	};
	return { tell, answer };
}

const USER = '7';
const LIBRARY = '11';
const TRACK = '1234';
const URL_ = localUrl('', LIBRARY, TRACK);
/** The plaintext of the track kept. */
const PLAIN = Uint8Array.from({ length: 5000 }, (_, i) => (i * 13) & 0xff);

/** The browser's storage root. */
const root = () => navigator.storage.getDirectory();

/** Keeps `bytes` at `names` under the OPFS root. */
async function put(names: string[], bytes: Uint8Array<ArrayBuffer>) {
	let dir = await root();
	for (const name of names.slice(0, -1)) dir = await dir.getDirectoryHandle(name, { create: true });
	const writable = await (
		await dir.getFileHandle(names[names.length - 1], { create: true })
	).createWritable();
	await writable.write(bytes);
	await writable.close();
}

/** Keeps the track of `library` as a download under `key`. */
async function keep(key: KeyRecord, library = LIBRARY, track = TRACK) {
	const nonce = freshNonce();
	const header = writeHeader({ nonce, type: 'audio/mpeg', check: key.check });
	const body = await crypt(key.key, nonce, 0, PLAIN.slice());
	const file = new Uint8Array(header.length + body.length);
	file.set(header);
	file.set(body, header.length);
	await put(path(USER, library, track), file);
}

/** The account's key, fetched once and kept in IndexedDB as the app keeps it. */
const fetchKey = () =>
	loadKey(USER, async () =>
		btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
	);

/** The reason `answer` refuses with. */
const reason = (answer: Response | undefined) => {
	expect(answer?.status).toBe(404);
	return answer?.headers.get(REASON_HEADER);
};

/** Deletes the database, which closes every connection to it first. */
const deleteKeys = () =>
	new Promise<void>((resolve, reject) => {
		const request = indexedDB.deleteDatabase('jewelcase-keys');
		request.onsuccess = () => resolve();
		request.onerror = () => reject(request.error);
		request.onblocked = () => reject(new Error('The deletion was blocked.'));
	});

/** Empties the storage these specs use. */
async function clear() {
	for (const name of await caches.keys()) await caches.delete(name);
	await (await root()).removeEntry('audio', { recursive: true }).catch(() => {});
	await deleteKeys();
}

beforeEach(clear);
afterEach(clear);

describe('the service worker’s local tracks', () => {
	it('plays a range of a listed library’s track for the signed-in account', async () => {
		await keep((await fetchKey())!);
		const worker = await load();
		await worker.tell(USER, [LIBRARY]);
		const answer = await worker.answer(URL_, 'bytes=100-199');
		expect(answer?.status).toBe(206);
		expect(new Uint8Array(await answer!.arrayBuffer())).toEqual(PLAIN.subarray(100, 200));
	});

	it('answers each reason for its case', async () => {
		const key = (await fetchKey())!;
		await keep(key);
		const worker = await load();
		expect(reason(await worker.answer(URL_, 'bytes=0-1'))).toBe('no-account');
		await worker.tell(USER, ['12']);
		expect(reason(await worker.answer(URL_, 'bytes=0-1'))).toBe('no-library');
		await worker.tell(USER, [LIBRARY]);
		expect(reason(await worker.answer(localUrl('', LIBRARY, '99'), 'bytes=0-1'))).toBe('no-file');
		// A library with no directory at all.
		await worker.tell(USER, [LIBRARY, '12']);
		expect(reason(await worker.answer(localUrl('', '12', TRACK), 'bytes=0-1'))).toBe('no-file');
		await put(path(USER, LIBRARY, '98'), new Uint8Array(10));
		expect(reason(await worker.answer(localUrl('', LIBRARY, '98'), 'bytes=0-1'))).toBe('short');
		// The same file under a key the account no longer has.
		await keep({ ...key, check: new Uint8Array([1, 2, 3, 4]) }, LIBRARY, '97');
		expect(reason(await worker.answer(localUrl('', LIBRARY, '97'), 'bytes=0-1'))).toBe('wrong-key');
		// Storage that fails otherwise than by a missing file is no reason to download it again.
		const names = path(USER, LIBRARY, '96');
		let dir = await root();
		for (const name of names) dir = await dir.getDirectoryHandle(name, { create: true });
		await expect(worker.answer(localUrl('', LIBRARY, '96'), 'bytes=0-1')).rejects.toThrow();
		await forgetKeys();
		expect(reason(await worker.answer(URL_, 'bytes=0-1'))).toBe('no-key');
	});

	it('refuses a path whose IDs are not IDs, and leaves a path outside the route alone', async () => {
		const key = (await fetchKey())!;
		await keep(key);
		// Tracks a path would reach were its IDs not checked.
		await keep(key, LIBRARY, `0${TRACK}`);
		await keep(key, '01');
		await keep(key, LIBRARY, '1e3');
		const worker = await load();
		await worker.tell(USER, [LIBRARY, '01']);
		for (const path of [
			`/local/${LIBRARY}`,
			`/local/${LIBRARY}/${TRACK}/x`,
			`/local/${LIBRARY}/${TRACK}/`,
			`/local/${LIBRARY}//${TRACK}`,
			`/local/01/${TRACK}`,
			`/local/${LIBRARY}/0${TRACK}`,
			`/local/${LIBRARY}/-1`,
			`/local/${LIBRARY}/%2E%2E`,
			`/local/${LIBRARY}/1e3`
		])
			expect(reason(await worker.answer(path, 'bytes=0-1')), path).toBe('no-file');
		expect((await worker.answer(URL_, 'bytes=0-1'))?.status).toBe(206);
		expect(await worker.answer('/local')).toBeUndefined();
	});

	it('decrypts nothing for a track served before a sign-out', async () => {
		await keep((await fetchKey())!);
		const worker = await load();
		await worker.tell(USER, [LIBRARY]);
		expect((await worker.answer(URL_, 'bytes=0-1'))?.status).toBe(206);
		await worker.tell(null);
		expect(reason(await worker.answer(URL_, 'bytes=0-1'))).toBe('no-account');
		// Nor once the worker is started again, nor for the same account signed in with no list.
		const restarted = await load();
		expect(reason(await restarted.answer(URL_, 'bytes=0-1'))).toBe('no-account');
		await restarted.tell(USER);
		expect(reason(await restarted.answer(URL_, 'bytes=0-1'))).toBe('no-library');
	});

	it('refuses the next range once the key is cleared, with no message to the worker', async () => {
		await keep((await fetchKey())!);
		const worker = await load();
		await worker.tell(USER, [LIBRARY]);
		expect((await worker.answer(URL_, 'bytes=0-1'))?.status).toBe(206);
		expect((await worker.answer(URL_, 'bytes=2-3'))?.status).toBe(206);
		await forgetKeys();
		expect(reason(await worker.answer(URL_, 'bytes=4-5'))).toBe('no-key');
	});

	it('plays a library gained mid-session at once, and refuses one lost at once', async () => {
		const key = (await fetchKey())!;
		await keep(key);
		await keep(key, '12');
		const worker = await load();
		await worker.tell(USER, [LIBRARY]);
		expect(reason(await worker.answer(localUrl('', '12', TRACK), 'bytes=0-1'))).toBe('no-library');
		await worker.tell(USER, [LIBRARY, '12']);
		expect((await worker.answer(localUrl('', '12', TRACK), 'bytes=0-1'))?.status).toBe(206);
		// As the page tells it on `accessChanged`.
		await worker.tell(USER, ['12']);
		expect(reason(await worker.answer(URL_, 'bytes=0-1'))).toBe('no-library');
		// As the catalog worker's `lost` hook writes it, from a worker served from another
		// directory, with no message to the service worker.
		const catalog = new Worker(new URL('./lib/fake-unlist-worker.ts', import.meta.url), {
			type: 'module'
		});
		const done = new Promise((resolve) => (catalog.onmessage = resolve));
		catalog.postMessage({ user: USER, library: '12' });
		await done;
		catalog.terminate();
		expect(reason(await worker.answer(localUrl('', '12', TRACK), 'bytes=0-1'))).toBe('no-library');
	});

	it('keeps another account’s list from the account signed in, and leaves it be when unlisting', async () => {
		await keep((await fetchKey())!);
		const worker = await load();
		await worker.tell('8', [LIBRARY]);
		await unlist(USER, LIBRARY);
		await worker.tell(USER);
		expect(reason(await worker.answer(URL_, 'bytes=0-1'))).toBe('no-library');
		// The other account's list is still whole.
		const kept = await (await caches.open(SIGNED_IN_CACHE)).match(LISTED);
		expect(await kept?.json()).toEqual({ user: '8', libraries: [LIBRARY] });
	});

	it('answers the next range after a restart mid-track, with no message since', async () => {
		await keep((await fetchKey())!);
		await (await load()).tell(USER, [LIBRARY]);
		const restarted = await load();
		const answer = await restarted.answer(URL_, 'bytes=4000-');
		expect(answer?.status).toBe(206);
		expect(new Uint8Array(await answer!.arrayBuffer())).toEqual(PLAIN.subarray(4000));
	});

	it('never answers from a cache or keeps an answer in one, even for a navigation', async () => {
		await keep((await fetchKey())!);
		const shell = await caches.open('shell-1');
		await shell.put('/', new Response('the app'));
		await shell.put(URL_, new Response('kept'));
		const worker = await load();
		await worker.tell(USER, [LIBRARY]);
		const kept = async () => {
			const urls = [];
			for (const name of await caches.keys())
				for (const request of await (await caches.open(name)).keys()) urls.push(request.url);
			return urls.filter((url) => url.includes('/local/'));
		};
		const before = await kept();
		for (const mode of ['no-cors', 'navigate']) {
			const answer = await worker.answer(URL_, undefined, mode);
			expect(answer?.status).toBe(200);
			expect(new Uint8Array(await answer!.arrayBuffer())).toEqual(PLAIN);
			expect(answer?.headers.get('cache-control')).toBe('no-store');
		}
		expect(await kept()).toEqual(before);
	});
});
