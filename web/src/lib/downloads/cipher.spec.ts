import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	HEADER_BYTES,
	RESERVED_NONCE,
	checkValue,
	counterBlock,
	crypt,
	cryptBlocks,
	freshNonce,
	openBody,
	readHeader,
	sealBody,
	writeHeader
} from './cipher';

/** The bytes a hex string spells. */
const hex = (text: string) =>
	Uint8Array.from(text.match(/../g) ?? [], (byte) => parseInt(byte, 16));

/** `raw` as an AES-CTR key. */
const importKey = (raw: Uint8Array<ArrayBuffer>) =>
	crypto.subtle.importKey('raw', raw, 'AES-CTR', false, ['encrypt', 'decrypt']);

/** A new random AES-256-CTR key. */
const randomKey = () => importKey(crypto.getRandomValues(new Uint8Array(32)));

/** A random whole number in `[0, n)`. */
const below = (n: number) => Math.floor(Math.random() * n);

afterEach(() => vi.restoreAllMocks());

describe('the counter', () => {
	// NIST SP 800-38A, F.5.5 (CTR-AES256.Encrypt) and F.5.6 (CTR-AES256.Decrypt).
	const key = hex('603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4');
	const counter = hex('f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff');
	const plaintext = hex(
		'6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e51' +
			'30c81c46a35ce411e5fbc1191a0a52eff69f2445df4f9b17ad2b417be66c3710'
	);
	const ciphertext = hex(
		'601ec313775789a5b7a7f504bbf3d228f443e3ca4d62b59aca84e990cacaf5c5' +
			'2b0930daa23de94ce87017ba2d84988ddfc9c58db67aada613c2dd08457941a6'
	);

	it('encrypts the NIST AES-256-CTR vectors', async () => {
		expect(await cryptBlocks(await importKey(key), counter, plaintext)).toEqual(ciphertext);
	});

	it('decrypts the NIST AES-256-CTR vectors', async () => {
		expect(await cryptBlocks(await importKey(key), counter, ciphertext)).toEqual(plaintext);
	});

	it('is the nonce then the block index, big-endian', () => {
		const nonce = hex('0102030405060708');
		expect(counterBlock(nonce, 2 ** 32 + 0x0a0b)).toEqual(hex('01020304050607080000000100000a0b'));
		expect(counterBlock(nonce, 0x0102030405060708n)).toEqual(
			hex('01020304050607080102030405060708')
		);
	});

	it('wraps within the block index, never into the nonce', async () => {
		const key = await randomKey();
		const nonce = freshNonce();
		const across = await cryptBlocks(key, counterBlock(nonce, 2n ** 64n - 1n), new Uint8Array(32));
		const first = await cryptBlocks(key, counterBlock(nonce, 0), new Uint8Array(16));
		expect(across.subarray(16)).toEqual(first);
	});
});

describe('crypt', () => {
	it('decrypts any slice of a stream to the plaintext slice', async () => {
		const key = await randomKey();
		const nonce = freshNonce();
		const plain = crypto.getRandomValues(new Uint8Array(1000));
		const sealed = await cryptBlocks(key, counterBlock(nonce, 0), plain);
		for (let i = 0; i < 100; i++) {
			const start = below(plain.length);
			const end = start + below(plain.length - start + 1);
			expect(await crypt(key, nonce, start, sealed.slice(start, end))).toEqual(
				plain.slice(start, end)
			);
			expect(await crypt(key, nonce, start, plain.slice(start, end))).toEqual(
				sealed.slice(start, end)
			);
		}
	});

	it('reaches block indexes past 2^32', async () => {
		const key = await randomKey();
		const nonce = freshNonce();
		const block = 2 ** 32 + 3;
		const plain = crypto.getRandomValues(new Uint8Array(64));
		const sealed = await cryptBlocks(key, counterBlock(nonce, block), plain);
		for (const skip of [0, 5, 16, 37]) {
			const offset = block * 16 + skip;
			expect(offset).toBeGreaterThan(2 ** 32 * 16);
			expect(await crypt(key, nonce, offset, sealed.slice(skip))).toEqual(plain.slice(skip));
		}
	});
});

describe('the check value', () => {
	it('differs between keys and is the same for one key', async () => {
		const [a, b] = [await randomKey(), await randomKey()];
		const check = await checkValue(a);
		expect(check).toHaveLength(4);
		expect(await checkValue(a)).toEqual(check);
		expect(await checkValue(b)).not.toEqual(check);
	});

	it('is the keystream of block 0 under the all-zero reserved nonce', async () => {
		const key = await randomKey();
		const keystream = await cryptBlocks(key, new Uint8Array(16), new Uint8Array(16));
		expect(await checkValue(key)).toEqual(keystream.subarray(0, 4));
	});

	it('is never the start of a file’s keystream', () => {
		const draw = vi.spyOn(crypto, 'getRandomValues');
		draw.mockImplementationOnce((array) => array);
		const nonce = freshNonce();
		expect(nonce).toHaveLength(8);
		expect(nonce).not.toEqual(RESERVED_NONCE);
		expect(draw).toHaveBeenCalledTimes(2);
	});
});

describe('a sealed body', () => {
	it('opens to what was sealed, under a fresh nonce each time', async () => {
		const key = await randomKey();
		const body = new TextEncoder().encode('{"lines":[{"text":"la la la"}]}');
		const once = await sealBody(key, body);
		const twice = await sealBody(key, body);
		expect(await openBody(key, once)).toEqual(body);
		expect(twice).not.toEqual(once);
		expect(once).toHaveLength(8 + body.length);
	});

	it('stays empty when empty', async () => {
		const key = await randomKey();
		expect(await sealBody(key, new Uint8Array(0))).toHaveLength(0);
		expect(await openBody(key, new Uint8Array(0))).toHaveLength(0);
	});
});

describe('a file header', () => {
	const header = {
		nonce: hex('0102030405060708'),
		type: 'audio/flac',
		check: hex('0a0b0c0d')
	};

	it('reads back what was written', () => {
		const bytes = writeHeader(header);
		expect(bytes).toHaveLength(HEADER_BYTES);
		expect(readHeader(bytes)).toEqual({ version: 1, ...header });
	});

	it('holds the longest type that fits, and refuses a longer one', () => {
		const longest = 'audio/' + 'x'.repeat(HEADER_BYTES - 14 - 6);
		expect(readHeader(writeHeader({ ...header, type: longest }))?.type).toBe(longest);
		expect(() => writeHeader({ ...header, type: longest + 'x' })).toThrow(/cannot hold/);
		expect(() => writeHeader({ ...header, type: 'audio/flác' })).toThrow(/cannot hold/);
	});

	it('is refused when short, of another version or with a malformed type', () => {
		const bytes = writeHeader(header);
		expect(readHeader(bytes.subarray(0, HEADER_BYTES - 1))).toBeNull();
		expect(readHeader(new Uint8Array([...bytes, 0]))).toBeNull();
		expect(readHeader(Uint8Array.from(bytes, (byte, i) => (i === 0 ? 2 : byte)))).toBeNull();
		const long = writeHeader({ ...header, type: 'x'.repeat(HEADER_BYTES - 14) });
		long[13] += 1;
		expect(readHeader(long)).toBeNull();
		const unprintable = bytes.slice();
		unprintable[14] = 0;
		expect(readHeader(unprintable)).toBeNull();
	});
});
