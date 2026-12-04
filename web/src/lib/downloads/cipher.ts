// The one cipher for every byte the downloads feature keeps (`design/web.md`, Downloads,
// Encryption): AES-CTR under the account's key, with a counter block of an 8-byte nonce and a
// 64-bit big-endian block index, so any byte range of a file decrypts on its own. Pure WebCrypto,
// so the catalog worker and the service worker can import it.

/** The AES block size, in bytes. */
const BLOCK = 16;
/** The bytes of a nonce. */
const NONCE_BYTES = 8;
/** The nonce no file or body is given: the check value is keystream under it. */
export const RESERVED_NONCE = new Uint8Array(NONCE_BYTES);

/** The counter block of block `blockIndex` under `nonce`: nonce ‖ 64-bit big-endian index. */
export function counterBlock(nonce: Uint8Array, blockIndex: number | bigint) {
	const counter = new Uint8Array(BLOCK);
	counter.set(nonce);
	new DataView(counter.buffer).setBigUint64(NONCE_BYTES, BigInt(blockIndex));
	return counter;
}

/**
 * CTR over `bytes` from the block whose counter is `counter`. The counter wraps within its low 64
 * bits, the block index, and never into the nonce. Encrypts and decrypts alike.
 */
export async function cryptBlocks(
	key: CryptoKey,
	counter: Uint8Array<ArrayBuffer>,
	bytes: Uint8Array<ArrayBuffer>
) {
	const out = await crypto.subtle.encrypt({ name: 'AES-CTR', counter, length: 64 }, key, bytes);
	return new Uint8Array(out);
}

/**
 * CTR over `bytes` as if they sat at byte `offset` of a stream under `nonce` whose block 0 starts
 * at offset 0; `offset` need not be on a block boundary.
 */
export async function crypt(
	key: CryptoKey,
	nonce: Uint8Array,
	offset: number,
	bytes: Uint8Array<ArrayBuffer>
) {
	const skip = offset % BLOCK;
	const counter = counterBlock(nonce, Math.floor(offset / BLOCK));
	if (skip === 0) return cryptBlocks(key, counter, bytes);
	const padded = new Uint8Array(skip + bytes.length);
	padded.set(bytes, skip);
	return (await cryptBlocks(key, counter, padded)).subarray(skip);
}

/** A random nonce for a new file or body, never the reserved one. */
export function freshNonce() {
	const nonce = new Uint8Array(NONCE_BYTES);
	do crypto.getRandomValues(nonce);
	while (nonce.every((byte, i) => byte === RESERVED_NONCE[i]));
	return nonce;
}

/** Whether two check values are the same bytes. */
export const same = (a: Uint8Array, b: Uint8Array) =>
	a.length === b.length && a.every((byte, i) => byte === b[i]);

/** The key's check value: the first four bytes of keystream under the reserved nonce. */
export function checkValue(key: CryptoKey) {
	return cryptBlocks(key, counterBlock(RESERVED_NONCE, 0), new Uint8Array(4));
}

/** The bytes of a file's header, before its first byte of ciphertext. */
export const HEADER_BYTES = 64;
/** The format of the header and the file this build writes. */
const VERSION = 1;
/** Where each part of the header starts: version, nonce, check value, type length, type. */
const NONCE_AT = 1;
const CHECK_AT = NONCE_AT + NONCE_BYTES;
const TYPE_LENGTH_AT = CHECK_AT + 4;
const TYPE_AT = TYPE_LENGTH_AT + 1;
/** The longest media type a header holds. */
const TYPE_MAX = HEADER_BYTES - TYPE_AT;

/** What a header says of its file. */
export type Header = { nonce: Uint8Array; type: string; check: Uint8Array };

/** Whether `code` is printable ASCII, as a media type is. */
const printable = (code: number) => code >= 0x20 && code <= 0x7e;

/** The header of a new file; throws for a media type that is not printable ASCII or does not fit. */
export function writeHeader({ nonce, type, check }: Header) {
	const codes = [...type].map((char) => char.charCodeAt(0));
	if (codes.length > TYPE_MAX || !codes.every(printable))
		throw new RangeError(`A file header cannot hold the media type ${JSON.stringify(type)}.`);
	const header = new Uint8Array(HEADER_BYTES);
	header[0] = VERSION;
	header.set(nonce, NONCE_AT);
	header.set(check, CHECK_AT);
	header[TYPE_LENGTH_AT] = codes.length;
	header.set(codes, TYPE_AT);
	return header;
}

/** What the header `bytes` says, or null for anything that is not a header this build writes. */
export function readHeader(bytes: Uint8Array): Header | null {
	if (bytes.length !== HEADER_BYTES || bytes[0] !== VERSION) return null;
	const length = bytes[TYPE_LENGTH_AT];
	const codes = bytes.subarray(TYPE_AT, TYPE_AT + length);
	if (length > TYPE_MAX || !codes.every(printable)) return null;
	return {
		nonce: bytes.slice(NONCE_AT, CHECK_AT),
		type: String.fromCharCode(...codes),
		check: bytes.slice(CHECK_AT, TYPE_LENGTH_AT)
	};
}

/** A lyric or waveform body sealed: a fresh nonce, then its ciphertext; empty stays empty. */
export async function sealBody(key: CryptoKey, bytes: Uint8Array<ArrayBuffer>) {
	if (bytes.length === 0) return new Uint8Array(0);
	const nonce = freshNonce();
	const sealed = new Uint8Array(NONCE_BYTES + bytes.length);
	sealed.set(nonce);
	sealed.set(await crypt(key, nonce, 0, bytes), NONCE_BYTES);
	return sealed;
}

/** The body `sealBody` sealed; empty stays empty. */
export function openBody(key: CryptoKey, sealed: Uint8Array<ArrayBuffer>) {
	return crypt(key, sealed.subarray(0, NONCE_BYTES), 0, sealed.subarray(NONCE_BYTES));
}
