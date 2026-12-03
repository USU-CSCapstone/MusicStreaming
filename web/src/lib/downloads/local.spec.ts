import { beforeAll, describe, expect, it } from 'vitest';
import { HEADER_BYTES, checkValue, crypt, freshNonce, writeHeader } from './cipher';
import type { KeyRecord } from './key';
import { MAX_ANSWER, REASON_HEADER, answerLocal, localUrl } from './local';

/** A fresh key record, as the device keeps one. */
async function record(): Promise<KeyRecord> {
	const key = await crypto.subtle.generateKey({ name: 'AES-CTR', length: 256 }, false, [
		'encrypt',
		'decrypt'
	]);
	return { key, check: await checkValue(key) };
}

/** More than two answers' worth of plaintext, not a whole number of blocks. */
const SIZE = 2 * MAX_ANSWER + 1_000_003;
const plain = new Uint8Array(SIZE);
for (let i = 0; i < SIZE; i++) plain[i] = (i * 7 + (i >> 9)) & 0xff;

/**
 * Whether `answer`'s body is the plaintext from `start` up to `end`: compared as buffers, since
 * comparing megabytes element by element is too slow.
 */
const holds = async (answer: Response, start = 0, end = SIZE) =>
	Buffer.from(await answer.arrayBuffer()).equals(plain.subarray(start, end));

/** `bytes` stored as a downloaded file under `key`. */
async function stored(key: KeyRecord, bytes = plain) {
	const nonce = freshNonce();
	const header = writeHeader({ nonce, type: 'audio/flac', check: key.check });
	return new File([header, await crypt(key.key, nonce, 0, bytes.slice())], 'track');
}

/** The answer to a request for a local track with `range`, if any. */
const ask = (file: File | null, key: KeyRecord | null, range?: string) =>
	answerLocal(new Request('https://app.test/local/1/2', range ? { headers: { range } } : {}), {
		file,
		key
	});

let key: KeyRecord;
let file: File;

beforeAll(async () => {
	key = await record();
	file = await stored(key);
});

describe('a local track’s answer', () => {
	it('is the plaintext of each form of range, at most 4 MiB, with its headers', async () => {
		for (const [range, start, end] of [
			['bytes=1000-200000', 1000, 200_001],
			['bytes=5-', 5, 5 + MAX_ANSWER],
			[`bytes=${SIZE - 10}-${SIZE + 50}`, SIZE - 10, SIZE],
			['bytes=-100', SIZE - 100, SIZE],
			[`bytes=-${SIZE + 9}`, 0, MAX_ANSWER]
		] as const) {
			const answer = await ask(file, key, range);
			expect(answer.status, range).toBe(206);
			expect(Object.fromEntries(answer.headers), range).toEqual({
				'accept-ranges': 'bytes',
				'cache-control': 'no-store',
				'content-type': 'audio/flac',
				'content-length': String(end - start),
				'content-range': `bytes ${start}-${end - 1}/${SIZE}`
			});
			expect(await holds(answer, start, end), range).toBe(true);
		}
	});

	it('is two bytes for Safari’s probe', async () => {
		const answer = await ask(file, key, 'bytes=0-1');
		expect(answer.headers.get('content-range')).toBe(`bytes 0-1/${SIZE}`);
		expect(await holds(answer, 0, 2)).toBe(true);
	});

	it('is the whole plaintext, streamed, for a request with no range or one it does not read', async () => {
		for (const range of [undefined, 'bytes=0-1,5-9', 'bytes=9-3', 'items=0-1']) {
			const answer = await ask(file, key, range);
			expect(answer.status).toBe(200);
			expect(answer.body).toBeInstanceOf(ReadableStream);
			expect(answer.headers.get('content-length')).toBe(String(SIZE));
			expect(answer.headers.get('accept-ranges')).toBe('bytes');
			expect(answer.headers.get('cache-control')).toBe('no-store');
			expect(answer.headers.get('content-range')).toBeNull();
			expect(await holds(answer)).toBe(true);
		}
		const reader = (await ask(file, key)).body!.getReader();
		const sizes = [];
		for (let read = await reader.read(); !read.done; read = await reader.read())
			sizes.push(read.value.length);
		expect(sizes).toEqual([MAX_ANSWER, MAX_ANSWER, 1_000_003]);
	});

	it('is 416 with the size for a range past the end', async () => {
		for (const range of [`bytes=${SIZE}-`, `bytes=${SIZE}-${SIZE + 5}`, 'bytes=-0']) {
			const answer = await ask(file, key, range);
			expect(answer.status, range).toBe(416);
			expect(answer.headers.get('content-range')).toBe(`bytes */${SIZE}`);
			expect(answer.headers.get('cache-control')).toBe('no-store');
		}
		expect((await ask(file, key, `bytes=${SIZE - 1}-`)).status).toBe(206);
	});

	it('streams an empty file as empty', async () => {
		const answer = await ask(await stored(key, new Uint8Array(0)), key);
		expect(answer.status).toBe(200);
		expect((await answer.arrayBuffer()).byteLength).toBe(0);
	});
});

describe('a local track refused', () => {
	/** The reason `answer` gives, with its status and caching checked. */
	const reason = (answer: Response) => {
		expect(answer.status).toBe(404);
		expect(answer.headers.get('cache-control')).toBe('no-store');
		return answer.headers.get(REASON_HEADER);
	};

	it('says another key’s file is the wrong key’s', async () => {
		expect(reason(await ask(await stored(await record()), key, 'bytes=0-1'))).toBe('wrong-key');
	});

	it('says a file with no header, or one it cannot read, is short', async () => {
		const raw = new Uint8Array(await file.arrayBuffer());
		expect(reason(await ask(new File([raw.slice(0, HEADER_BYTES - 1)], 't'), key))).toBe('short');
		const damaged = raw.slice(0, HEADER_BYTES + 10);
		damaged[0] = 99;
		expect(reason(await ask(new File([damaged], 't'), key))).toBe('short');
		// A whole header and nothing after it is an empty track, not a short file.
		expect((await ask(new File([raw.slice(0, HEADER_BYTES)], 't'), key)).status).toBe(200);
	});

	it('says what is missing: the file, then the key', async () => {
		expect(reason(await ask(null, key))).toBe('no-file');
		expect(reason(await ask(null, null))).toBe('no-file');
		expect(reason(await ask(file, null))).toBe('no-key');
	});
});

describe('localUrl', () => {
	it('is the track’s path under the app, its IDs encoded', () => {
		expect(localUrl('/app', '1', '22')).toBe('/app/local/1/22');
		expect(localUrl('', 'a/b', '..')).toBe('/local/a%2Fb/..');
	});
});
