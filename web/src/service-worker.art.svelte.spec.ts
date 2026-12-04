import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArtFile } from '$lib/downloads/art';
import { forgetKeys, loadKey } from '$lib/downloads/key';
import { MAX_IMAGES, imageCache } from '$lib/image-cache';

vi.mock('$service-worker', () => ({ base: '', build: [], files: [], version: '1' }));

// The service worker's images against the browser's own IndexedDB, OPFS and Cache Storage, with
// the art written by `writeArt` in a worker, as the catalog worker writes it, and read by the
// real `heldArt`. The network is a stand-in that counts what it is asked.

/** A listener the worker adds, called with a fake event. */
type Handler = (event: Record<string, unknown>) => void;

/** How many times the worker was loaded. */
let loads = 0;

/**
 * Loads the worker afresh, as the browser starts one, keeping its listeners rather than adding them
 * to the page.
 */
async function load() {
	const handlers: Record<string, Handler> = {};
	const spy = vi
		.spyOn(self, 'addEventListener')
		.mockImplementation((type: string, handler: unknown) => (handlers[type] = handler as Handler));
	// By a variable, so the worker's own `webworker` types stay out of the page's program.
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
	/**
	 * What the worker answers a picture's request for `url` with, or another's for `destination`,
	 * once what it keeps of the answer is kept; `undefined` if it leaves the request alone.
	 */
	const answer = async (url: string, destination = 'image') => {
		let reply: Promise<Response> | undefined;
		const kept: Promise<unknown>[] = [];
		const request = new Request(new URL(url, location.origin));
		handlers.fetch({
			request: Object.defineProperty(request, 'destination', { value: destination }),
			respondWith: (promise: Promise<Response>) => (reply = promise),
			waitUntil: (promise: Promise<unknown>) => kept.push(promise)
		});
		const response = await reply;
		await Promise.all(kept);
		return response as Response;
	};
	return { tell, answer };
}

const USER = '7';
const LIBRARY = '11';
/** The URL a page asks for `key` of `library` at `size` pixels. */
const image = (key: string, size: number, library = LIBRARY) =>
	`/api/v1/libraries/${library}/images/${key}?size=${size}`;

/** Bytes of `length` that stand for one picture, told apart by `seed`. */
const picture = (seed: number, length = 2000) =>
	Uint8Array.from({ length }, (_, i) => (i * 7 + seed) & 0xff);

/** Writes each of `files` with `writeArt` in a worker, under the key the device keeps. */
async function write(...files: { file: ArtFile; bytes: Uint8Array<ArrayBuffer> }[]) {
	const worker = new Worker(new URL('./lib/downloads/fake-art-worker.ts', import.meta.url), {
		type: 'module'
	});
	try {
		for (const { file, bytes } of files)
			await new Promise((resolve, reject) => {
				worker.onmessage = ({ data }) =>
					typeof data === 'number' ? resolve(data) : reject(new Error(data));
				worker.onerror = reject;
				worker.postMessage({ file, bytes, type: 'image/webp' });
			});
	} finally {
		worker.terminate();
	}
}

/** The art of `key` of `library`: a picture of each rendition, told apart by their sizes. */
const art = (key: string, library = LIBRARY) =>
	[256, 1024].map((size) => ({
		file: { user: USER, library, key, size },
		bytes: picture(size / 256)
	}));

/** The account's key, fetched once and kept in IndexedDB as the app keeps it. */
const fetchKey = () =>
	loadKey(USER, async () =>
		btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
	);

/** The network's stand-in: each image's body is its URL. */
let network: ReturnType<typeof vi.fn>;

/** The bytes of `response`. */
const bytes = async (response: Response) => new Uint8Array(await response.arrayBuffer());

/** The URLs the account's image cache holds. */
const cached = async () =>
	(await (await caches.open(imageCache(USER))).keys()).map((request) => request.url);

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
	await (
		await navigator.storage.getDirectory()
	)
		.removeEntry('art', { recursive: true })
		.catch(() => {});
	await deleteKeys();
}

beforeEach(async () => {
	await clear();
	network = vi
		.spyOn(globalThis, 'fetch')
		.mockImplementation(async (request) => new Response((request as Request).url));
});
afterEach(async () => {
	vi.restoreAllMocks();
	await clear();
});

describe('the service worker’s downloaded art', () => {
	it('answers a row and a header each from the rendition meant for it, keeping neither', async () => {
		await fetchKey();
		await write(...art('40'), ...art('m1-2-3-4'));
		const worker = await load();
		await worker.tell(USER, [LIBRARY]);
		// A row of 44 CSS pixels and a header of 200, at a device pixel ratio of 2.
		for (const key of ['40', 'm1-2-3-4']) {
			const row = await worker.answer(image(key, 88));
			expect(await bytes(row)).toEqual(picture(1));
			expect(row.headers.get('content-type')).toBe('image/webp');
			expect(await bytes(await worker.answer(image(key, 400)))).toEqual(picture(4));
		}
		// No size asked: the largest.
		expect(await bytes(await worker.answer(`/api/v1/libraries/${LIBRARY}/images/40`))).toEqual(
			picture(4)
		);
		expect(network).not.toHaveBeenCalled();
		expect(await cached()).toEqual([]);
	});

	it('answers a screen of 30 covers within 150 ms', async () => {
		await fetchKey();
		const keys = Array.from({ length: 30 }, (_, i) => String(100 + i));
		// A 256-pixel cover is some tens of kilobytes.
		await write(
			...keys.map((key, i) => ({
				file: { user: USER, library: LIBRARY, key, size: 256 },
				bytes: picture(i, 30_000)
			}))
		);
		const worker = await load();
		await worker.tell(USER, [LIBRARY]);
		await bytes(await worker.answer(image('100', 88)));

		// The best of up to ten screens, stopping at the first in time, so the time is the worker's
		// and not that of other work on a loaded host.
		const times: number[] = [];
		for (let screen = 0; screen < 10 && !times.some((time) => time < 150); screen++) {
			const start = performance.now();
			const answers = await Promise.all(
				keys.map(async (key) => bytes(await worker.answer(image(key, 88))))
			);
			times.push(performance.now() - start);
			expect(answers.map((answer) => answer.length)).toEqual(keys.map(() => 30_000));
		}
		expect(Math.min(...times), `${times.join(', ')} ms`).toBeLessThan(150);
		expect(network).not.toHaveBeenCalled();
	});

	it('answers what the cache holds first, and keeps held art when the cache is filled past its bound', async () => {
		await fetchKey();
		await write(...art('40'));
		const worker = await load();
		await worker.tell(USER, [LIBRARY]);
		const cache = await caches.open(imageCache(USER));
		const seen = new URL(image('40', 400), location.origin).href;
		await cache.put(seen, new Response('seen online'));
		expect(await (await worker.answer(seen)).text()).toBe('seen online');

		// More than the cache keeps, then one more through the worker, which trims it.
		await cache.delete(seen);
		await Promise.all(
			Array.from({ length: MAX_IMAGES }, (_, i) =>
				cache.put(image(String(5000 + i), 88), new Response(''))
			)
		);
		expect(await (await worker.answer(image('9999', 88))).text()).toContain('/images/9999');
		expect(await cached()).toHaveLength(MAX_IMAGES);

		network.mockClear();
		expect(await bytes(await worker.answer(image('40', 88)))).toEqual(picture(1));
		expect(await bytes(await worker.answer(image('40', 400)))).toEqual(picture(4));
		expect(network).not.toHaveBeenCalled();
	});

	it('opens no file and reads no key for a library with nothing downloaded', async () => {
		await fetchKey();
		await write(...art('40'));
		const worker = await load();
		await worker.tell(USER, [LIBRARY, '12']);
		const files = vi.spyOn(FileSystemDirectoryHandle.prototype, 'getFileHandle');
		const reads = vi.spyOn(IDBObjectStore.prototype, 'get');
		expect(await (await worker.answer(image('40', 88, '12'))).text()).toContain('/images/40');
		// Nor with nothing downloaded at all.
		await (await navigator.storage.getDirectory()).removeEntry('art', { recursive: true });
		expect(await (await worker.answer(image('40', 88))).text()).toContain('/images/40');
		expect(files).not.toHaveBeenCalled();
		expect(reads).not.toHaveBeenCalled();
	});

	it('answers a held image from the network once the key is cleared, or not at all', async () => {
		await fetchKey();
		await write(...art('40'));
		const worker = await load();
		await worker.tell(USER, [LIBRARY]);
		expect(await bytes(await worker.answer(image('40', 88)))).toEqual(picture(1));
		await forgetKeys();
		expect(await (await worker.answer(image('40', 88))).text()).toContain('/images/40');
		network.mockRejectedValue(new TypeError('offline'));
		await expect(worker.answer(image('40', 400))).rejects.toThrow('offline');
	});

	it('leaves alone a request for an image that is not a picture’s, as the catalog worker’s download of art', async () => {
		await fetchKey();
		await write(...art('40'));
		const worker = await load();
		await worker.tell(USER, [LIBRARY]);
		expect(await worker.answer(image('40', 1024), '')).toBeUndefined();
	});

	it('answers no held image for a library not listed, nor with no one signed in', async () => {
		await fetchKey();
		await write(...art('40'));
		const worker = await load();
		await worker.tell(USER, ['12']);
		expect(await (await worker.answer(image('40', 88))).text()).toContain('/images/40');
		await worker.tell(null);
		expect(await (await worker.answer(image('40', 88))).text()).toContain('/images/40');
		expect(network).toHaveBeenCalledTimes(2);
	});
});
