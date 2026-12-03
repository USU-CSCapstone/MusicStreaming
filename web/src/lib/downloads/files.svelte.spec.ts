import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HEADER_BYTES, checkValue, crypt, readHeader } from './cipher';
import type { Harness } from './fake-files-worker';
import { path } from './files';
import { artPath } from './art';
import type { KeyRecord } from './key';

/** What a test asks of a worker, each call answered when the worker is done. */
type Remote<T> = {
	[K in keyof T]: T[K] extends (...args: infer A) => infer R
		? (...args: A) => Promise<Awaited<R>>
		: never;
};

// Sync access handles exist only in a dedicated worker, so the store runs in one
// (`fake-files-worker.ts`), against a fake server, and the tests ask it what it did.
let calls = 0;
const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

/** Starts a worker whose answers settle the calls waiting on it. */
function spawn() {
	const worker = new Worker(new URL('./fake-files-worker.ts', import.meta.url), { type: 'module' });
	worker.onmessage = ({ data: { id, result, error } }) => {
		const { resolve, reject } = waiting.get(id)!;
		waiting.delete(id);
		if (error === undefined) resolve(result);
		else reject(new Error(error));
	};
	return worker;
}

/** A proxy whose calls go to the harness of `worker`'s method of the same name. */
function remote(worker: Worker) {
	return new Proxy({} as Remote<Harness>, {
		get:
			(_, path) =>
			(...args: unknown[]) =>
				new Promise((resolve, reject) => {
					const id = ++calls;
					waiting.set(id, { resolve, reject });
					worker.postMessage({ id, path, args });
				})
	});
}

/** The length of each test's source file: many chunks, not a whole number of blocks. */
const LENGTH = 100_003;
/** `length` random bytes, as a source audio file. */
const source = (length = LENGTH) => {
	const bytes = new Uint8Array(length);
	for (let at = 0; at < length; at += 65536) {
		crypto.getRandomValues(bytes.subarray(at, Math.min(at + 65536, length)));
	}
	return bytes;
};

let worker: Worker;
let h: Remote<Harness>;
let key: KeyRecord;

/** The plaintext of `raw`, a stored file, by its header and the key. */
async function decrypt(raw: Uint8Array<ArrayBuffer>) {
	const header = readHeader(raw.slice(0, HEADER_BYTES))!;
	return {
		header,
		plain: await crypt(key.key, header.nonce, 0, raw.slice(HEADER_BYTES))
	};
}

/** The ciphertext `bytes` make from byte 0 under `nonce`, as an uninterrupted download writes. */
const sealed = (nonce: Uint8Array, bytes: Uint8Array<ArrayBuffer>) =>
	crypt(key.key, nonce, 0, bytes);

/** A new key and its check value, as `loadKey` answers. */
async function newKey(): Promise<KeyRecord> {
	const cryptoKey = await crypto.subtle.generateKey({ name: 'AES-CTR', length: 256 }, false, [
		'encrypt',
		'decrypt'
	]);
	return { key: cryptoKey, check: await checkValue(cryptoKey) };
}

beforeAll(async () => {
	key = await newKey();
	worker = spawn();
	h = remote(worker);
});
afterAll(() => worker.terminate());
beforeEach(() => h.reset(key));

describe('path', () => {
	it('puts a track in one of 256 shards of its user and library, the same every time', () => {
		expect(path('1', '2', '345')).toEqual(path('1', '2', '345'));
		const [audio, user, library, shard, track] = path('1', '2', '345');
		expect([audio, user, library, track]).toEqual(['audio', '1', '2', '345']);
		expect(shard).toMatch(/^[0-9a-f]{2}$/);
		const shards = new Set(Array.from({ length: 20_000 }, (_, i) => path('1', '2', `${i}`)[3]));
		expect(shards.size).toBe(256);
	});
});

describe('fetchInto', () => {
	it('stores ciphertext that decrypts to the source, with the media type and check value', async () => {
		const bytes = source();
		await h.serve(bytes, '"a"', 'audio/flac; charset=binary');
		expect(await h.fetch('7')).toEqual({ size: LENGTH, etag: '"a"' });
		const raw = await h.raw('7');
		expect(raw.slice(HEADER_BYTES)).not.toEqual(bytes);
		const { header, plain } = await decrypt(raw);
		expect(plain).toEqual(bytes);
		expect(header.type).toBe('audio/flac');
		expect(header.check).toEqual(key.check);
		expect(await h.size('7')).toBe(LENGTH);
	});

	it('awaits onBegin with the answer before writing any audio byte', async () => {
		await h.serve(source(), '"a"', 'audio/mpeg');
		await h.fetch('7');
		const begins = await h.begun();
		expect(begins).toEqual([
			{
				etag: '"a"',
				total: LENGTH,
				type: 'audio/mpeg',
				writesBefore: 1,
				writesAfter: 1
			}
		]);
	});

	it('resumes a download cut at a random byte to the ciphertext of an uninterrupted one', async () => {
		const bytes = source();
		const cut = 1 + Math.floor(Math.random() * (LENGTH - 1));
		await h.serve(bytes, '"a"');
		await h.cutAt(cut);
		expect(await h.fetch('7')).toEqual({ error: 'TypeError' });
		expect(await h.size('7')).toBe(cut);
		const before = await h.raw('7');
		const [{ etag, total }] = await h.begun();

		expect(await h.fetch('7', { etag, total })).toEqual({
			size: LENGTH,
			etag: '"a"'
		});
		expect(await h.asked()).toEqual([null, `bytes=${cut}-`]);
		const raw = await h.raw('7');
		expect(raw.slice(0, HEADER_BYTES)).toEqual(before.slice(0, HEADER_BYTES));
		const { header } = await decrypt(raw);
		expect(raw.slice(HEADER_BYTES)).toEqual(await sealed(header.nonce, bytes));
		expect((await h.begun()).length).toBe(1);
	});

	it('restarts a resume answered from a changed file, ignoring If-Range as the server does', async () => {
		await h.serve(source(), '"a"');
		await h.cutAt(40_000);
		await h.fetch('7');
		const old = (await decrypt(await h.raw('7'))).header.nonce;
		const [{ etag, total }] = await h.begun();
		// The same length, so only the ETag tells the files apart.
		const changed = source();
		await h.serve(changed, '"b"');

		expect(await h.fetch('7', { etag, total })).toBe('restarted');
		expect(await h.size('7')).toBe(0);
		expect(await h.fetch('7', { etag, total })).toEqual({
			size: LENGTH,
			etag: '"b"'
		});
		expect(await h.asked()).toEqual([null, 'bytes=40000-', null]);
		const { header, plain } = await decrypt(await h.raw('7'));
		expect(header.nonce).not.toEqual(old);
		expect(plain).toEqual(changed);
		expect((await h.begun())[1]).toMatchObject({ etag: '"b"', total: LENGTH });
	});

	it('restarts a resume whose answer has the same ETag and another total', async () => {
		await h.serve(source(), '"a"');
		await h.cutAt(40_000);
		await h.fetch('7');
		const [{ etag, total }] = await h.begun();
		await h.serve(source(LENGTH + 1), '"a"');
		expect(await h.fetch('7', { etag, total })).toBe('restarted');
		expect(await h.size('7')).toBe(0);
	});

	it('restarts a resume whose answer starts elsewhere than the bytes held', async () => {
		await h.serve(source(), '"a"');
		await h.cutAt(40_000);
		await h.fetch('7');
		const [{ etag, total }] = await h.begun();
		await h.partialNext(40_000 - 16);
		expect(await h.fetch('7', { etag, total })).toBe('restarted');
		expect(await h.size('7')).toBe(0);
	});

	it('writes the whole file afresh with a new nonce when a resume is answered 200', async () => {
		await h.serve(source(), '"a"');
		await h.cutAt(40_000);
		await h.fetch('7');
		const old = (await decrypt(await h.raw('7'))).header.nonce;
		const [{ etag, total }] = await h.begun();
		const changed = source(30_000);
		await h.serve(changed, '"b"');
		await h.ignoreNextRange();
		expect(await h.fetch('7', { etag, total })).toEqual({
			size: 30_000,
			etag: '"b"'
		});
		expect(await h.size('7')).toBe(30_000);
		const { header, plain } = await decrypt(await h.raw('7'));
		expect(header.nonce).not.toEqual(old);
		expect(plain).toEqual(changed);
		expect((await h.begun()).length).toBe(2);
	});

	it('throws and writes nothing for a part of the file it did not ask for', async () => {
		await h.serve(source(), '"a"');
		await h.partialNext(16);
		expect(await h.fetch('7')).toEqual({ error: 'Error' });
		expect(await h.written()).toEqual([]);
	});

	it('asks with no Range when the caller recorded no ETag or total', async () => {
		await h.serve(source(), '"a"');
		await h.cutAt(40_000);
		await h.fetch('7');
		expect(await h.fetch('7', { total: LENGTH })).toEqual({
			size: LENGTH,
			etag: '"a"'
		});
		await h.cutAt(40_000);
		await h.fetch('8');
		expect(await h.fetch('8', { etag: '"a"' })).toEqual({
			size: LENGTH,
			etag: '"a"'
		});
		expect(await h.asked()).toEqual([null, null, null, null]);
	});

	it('throws and keeps the bytes held for a body that ends short', async () => {
		await h.serve(source(), '"a"');
		await h.cutAt(40_000, true);
		expect(await h.fetch('7')).toEqual({ error: 'Error' });
		expect(await h.size('7')).toBe(40_000);
	});

	it('starts afresh over bytes held under another key', async () => {
		const bytes = source();
		await h.serve(bytes, '"a"');
		await h.cutAt(40_000);
		await h.fetch('7');
		const [{ etag, total }] = await h.begun();
		const other = await newKey();
		await h.open(other);
		expect(await h.fetch('7', { etag, total })).toEqual({
			size: LENGTH,
			etag: '"a"'
		});
		expect(await h.asked()).toEqual([null, null]);
		const raw = await h.raw('7');
		const header = readHeader(raw.slice(0, HEADER_BYTES))!;
		expect(header.check).toEqual(other.check);
		expect(await crypt(other.key, header.nonce, 0, raw.slice(HEADER_BYTES))).toEqual(bytes);
	});

	describe('a 416', () => {
		/** Downloads track 7 whole and answers what its row would record. */
		async function whole(bytes = source()) {
			await h.serve(bytes, '"a"');
			await h.fetch('7');
			const [{ etag, total }] = await h.begun();
			return { etag, total };
		}

		it('is whole with the same ETag and total and every byte held', async () => {
			const recorded = await whole();
			const writes = (await h.written()).length;
			expect(await h.fetch('7', recorded)).toEqual({
				size: LENGTH,
				etag: '"a"'
			});
			expect((await h.asked()).at(-1)).toBe(`bytes=${LENGTH}-`);
			expect((await h.written()).length).toBe(writes);
			expect(await h.size('7')).toBe(LENGTH);
		});

		it('restarts with another ETag: a requeued revision whose file is no larger', async () => {
			const recorded = await whole();
			await h.serve(source(LENGTH), '"b"');
			expect(await h.fetch('7', recorded)).toBe('restarted');
			expect(await h.size('7')).toBe(0);
		});

		it('restarts with the same ETag and another total', async () => {
			const recorded = await whole();
			await h.serve(source(LENGTH - 1), '"a"');
			expect(await h.fetch('7', recorded)).toBe('restarted');
			expect(await h.size('7')).toBe(0);
		});

		it('restarts when fewer bytes are held than the total', async () => {
			await h.serve(source(), '"a"');
			await h.cutAt(40_000);
			await h.fetch('7');
			const [{ etag, total }] = await h.begun();
			await h.refuseNextRange();
			expect(await h.fetch('7', { etag, total })).toBe('restarted');
			expect(await h.size('7')).toBe(0);
		});
	});

	it('throws and writes nothing for an answer with no ETag', async () => {
		await h.serve(source(), null);
		expect(await h.fetch('7')).toEqual({ error: 'Unverifiable' });
		expect(await h.written()).toEqual([]);
		expect(await h.begun()).toEqual([]);
	});

	it('throws and keeps the bytes held for a resume answered 206 with no ETag', async () => {
		const bytes = source();
		await h.serve(bytes, '"a"');
		await h.cutAt(40_000);
		await h.fetch('7');
		const [{ etag, total }] = await h.begun();
		const writes = (await h.written()).length;
		await h.serve(bytes, null);
		expect(await h.fetch('7', { etag, total })).toEqual({
			error: 'Unverifiable'
		});
		expect((await h.written()).length).toBe(writes);
		expect(await h.size('7')).toBe(40_000);
	});

	it('throws and writes nothing for a weak ETag', async () => {
		await h.serve(source(), 'W/"a"');
		expect(await h.fetch('7')).toEqual({ error: 'Unverifiable' });
		expect(await h.written()).toEqual([]);
	});

	it('throws and writes nothing for a media type the header cannot hold', async () => {
		await h.serve(source(), '"a"', `audio/${'x'.repeat(60)}`);
		expect(await h.fetch('7')).toEqual({ error: 'Unverifiable' });
		expect(await h.written()).toEqual([]);
	});

	it('reports a quota error as full and keeps the partial file', async () => {
		const bytes = source();
		await h.serve(bytes, '"a"');
		await h.fullAt(HEADER_BYTES + 30_000);
		expect(await h.fetch('7')).toBe('full');
		const held = (await h.size('7'))!;
		expect(held).toBeGreaterThan(0);
		expect(held).toBeLessThan(30_000);
		expect((await decrypt(await h.raw('7'))).plain).toEqual(bytes.slice(0, held));
	});

	it('reports a short write as full, then resumes from what it kept', async () => {
		const bytes = source();
		await h.serve(bytes, '"a"');
		await h.fullAt(HEADER_BYTES + 30_000, true);
		expect(await h.fetch('7')).toBe('full');
		expect(await h.size('7')).toBe(30_000);
		const [{ etag, total }] = await h.begun();
		await h.fullAt(Infinity);
		expect(await h.fetch('7', { etag, total })).toEqual({
			size: LENGTH,
			etag: '"a"'
		});
		expect((await decrypt(await h.raw('7'))).plain).toEqual(bytes);
	});

	it('leaves no open handle and keeps the bytes held when aborted', async () => {
		await h.serve(source(), '"a"');
		expect(await h.fetch('7', {}, { abortAt: 20_000 })).toEqual({
			error: 'AbortError'
		});
		expect(await h.reopen('7')).toBe(true);
		expect(await h.size('7')).toBeGreaterThanOrEqual(20_000);
	});

	it('keeps the bytes held when aborted as a changed file is answered', async () => {
		await h.serve(source(), '"a"');
		await h.cutAt(40_000);
		await h.fetch('7');
		const [{ etag, total }] = await h.begun();
		await h.ignoreNextRange();
		expect(await h.fetch('7', { etag, total }, { abortAt: 0 })).toEqual({
			error: 'AbortError'
		});
		expect(await h.size('7')).toBe(40_000);
	});

	it('reports the InvalidStateError WebKit gives for a held file as busy, asking nothing', async () => {
		await h.serve(source(), '"a"');
		await h.failOpenOnce('InvalidStateError');
		expect(await h.fetch('7')).toBe('busy');
		expect(await h.asked()).toEqual([]);
	});

	it('reports a file another worker holds as busy, asking nothing', async () => {
		const other = spawn();
		try {
			const o = remote(other);
			await o.open(key);
			await o.hold('7');
			await h.serve(source(), '"a"');
			expect(await h.fetch('7')).toBe('busy');
			expect(await h.asked()).toEqual([]);
			await o.release();
			expect(await h.fetch('7')).toEqual({ size: LENGTH, etag: '"a"' });
		} finally {
			other.terminate();
		}
	});

	it('finishes a file whose worker was terminated after its header and onBegin', async () => {
		const bytes = source();
		const first = spawn();
		const f = remote(first);
		await f.open(key);
		await f.serve(bytes, '"a"');
		const begun = await f.begin('7');
		first.terminate();

		await h.serve(bytes, '"a"');
		// A terminated worker holds its handles for a while, which the engine waits out.
		const recorded = { etag: begun.etag, total: begun.total };
		let result = await h.fetch('7', recorded);
		for (const until = Date.now() + 5000; result === 'busy' && Date.now() < until;) {
			await new Promise((resolve) => setTimeout(resolve, 100));
			result = await h.fetch('7', recorded);
		}
		expect(result).toEqual({ size: LENGTH, etag: '"a"' });
		expect((await decrypt(await h.raw('7'))).plain).toEqual(bytes);
	});
});

describe('removing', () => {
	beforeEach(async () => {
		await h.serve(source(1000), '"a"');
		for (const [library, track] of [
			['1', '7'],
			['1', '8'],
			['2', '7']
		]) {
			await h.fetch(track, {}, { library });
		}
		for (const library of ['1', '2']) await h.writeArt(library, '40', 256, source(300));
	});

	it('deletes one file', async () => {
		await h.remove('7');
		expect(await h.size('7')).toBeNull();
		expect(await h.size('8')).toBe(1000);
	});

	it("deletes a library's audio and art in one recursive call each and leaves another library's", async () => {
		const before = await h.removed();
		await h.removeLibrary('1');
		expect((await h.removed()) - before).toBe(2);
		expect(await h.size('7')).toBeNull();
		expect(await h.size('8')).toBeNull();
		expect(await h.artRaw('1', '40', 256)).toBeNull();
		expect(await h.size('7', '2')).toBe(1000);
		expect(await h.artRaw('2', '40', 256)).not.toBeNull();
		expect(await h.listed()).toEqual({ users: ['1'], libraries: ['2'] });
	});

	it("deletes a user's audio and art in one recursive call each", async () => {
		const before = await h.removed();
		await h.removeUser();
		expect((await h.removed()) - before).toBe(2);
		expect(await h.listed()).toEqual({ users: [], libraries: [] });
		expect(await h.artRaw('2', '40', 256)).toBeNull();
	});
});

describe('art', () => {
	it('puts both renditions of a key in its shard, named by key and size', () => {
		const [art, user, library, shard, name] = artPath('1', '2', 'm1-2-3-4', 1024);
		expect([art, user, library, name]).toEqual(['art', '1', '2', 'm1-2-3-4-1024']);
		expect(shard).toBe(path('1', '2', 'm1-2-3-4')[3]);
		expect(artPath('1', '2', 'm1-2-3-4', 256)[3]).toBe(shard);
	});

	it('stores an image whole as ciphertext that decrypts to it, with its media type and check value', async () => {
		const bytes = source(5000);
		expect(await h.writeArt('1', '40', 256, bytes, 'image/webp')).toBe(HEADER_BYTES + 5000);
		const raw = (await h.artRaw('1', '40', 256))!;
		expect(raw.slice(HEADER_BYTES)).not.toEqual(bytes);
		const { header, plain } = await decrypt(raw);
		expect(plain).toEqual(bytes);
		expect(header).toMatchObject({ type: 'image/webp', check: key.check });
		// Written again, it takes a fresh nonce and holds the new image alone.
		const smaller = source(100);
		await h.writeArt('1', '40', 256, smaller);
		const again = await decrypt((await h.artRaw('1', '40', 256))!);
		expect(again.plain).toEqual(smaller);
		expect(again.header.nonce).not.toEqual(header.nonce);
	});

	it('answers the smallest rendition held at least the size asked, else the largest', async () => {
		const [small, large] = [source(300), source(900)];
		await h.writeArt('1', '40', 256, small);
		await h.writeArt('1', '40', 1024, large);
		for (const [size, bytes] of [
			[1, small],
			[256, small],
			[257, large],
			[1024, large],
			[3000, large]
		] as const) {
			expect(await h.heldArt('1', '40', size)).toEqual({
				bytes,
				type: 'image/jpeg'
			});
		}
		expect(await h.heldArt('1', '41', 256)).toBeNull();
		expect(await h.heldArt('1', '../40', 256)).toBeNull();
	});

	it('reports a quota error as full, and throws for a media type the header cannot hold', async () => {
		await h.fullAt(10);
		expect(await h.writeArt('1', '40', 256, source(300))).toBe('full');
		await h.fullAt(1_000_000, true);
		expect(await h.writeArt('1', '40', 256, source(300), 'x'.repeat(100))).toEqual({
			error: 'RangeError'
		});
	});
});
