// The artwork of the device's downloads (`design/web.md`, Downloads, Art): two renditions of each
// wanted image, each one encrypted OPFS file at `art/<user>/<library>/<shard>/<key>-<size>` in the
// audio's format (the header, then the ciphertext), written whole by the catalog worker and kept
// across a password change. `heldArt` is the one read both the service worker and the page use,
// through `heldImage`. Imports only `image-cache` and the downloads modules, none of Svelte, `$app`
// or the catalog worker, so the service worker can use it.

import { HEADER_BYTES, crypt, freshNonce, readHeader, same, writeHeader } from './cipher';
import { ART, directory, named, shard, type WorkerFile } from './files';
import { listedLibraries } from '../image-cache';
import { loadKey, type KeyRecord } from './key';

/** The renditions kept of each image, in pixels, smallest first. */
export const ART_SIZES = [256, 1024];

/** One rendition of an image: whose account, which library, which artwork key, at what size. */
export type ArtFile = { user: string; library: string; key: string; size: number };

/**
 * Where a rendition's file is under the OPFS root: the directory names, then the file name. Both
 * renditions of a key share its shard, which is the audio's hash of the key.
 */
export function artPath(user: string, library: string, key: string, size: number) {
	return [ART, user, library, shard(key), `${key}-${size}`];
}

/**
 * Writes `bytes`, of the media type `type`, as the rendition `file`, sealed under `key` with a fresh
 * nonce, whole through a sync access handle, so only a worker can call it. Answers the bytes the
 * file holds, header included, or `'full'` when the device ran out of room. Throws a `RangeError`
 * for a media type the header cannot hold, and whatever OPFS throws, such as for a file another
 * worker holds.
 */
export async function writeArt(
	root: FileSystemDirectoryHandle,
	file: ArtFile,
	bytes: Uint8Array<ArrayBuffer>,
	type: string,
	key: KeyRecord
): Promise<number | 'full'> {
	const nonce = freshNonce();
	const header = writeHeader({ nonce, type, check: key.check });
	const whole = new Uint8Array(HEADER_BYTES + bytes.length);
	whole.set(header);
	whole.set(await crypt(key.key, nonce, 0, bytes), HEADER_BYTES);
	const names = artPath(file.user, file.library, file.key, file.size);
	let access;
	try {
		const dir = await directory(root, names.slice(0, -1), true);
		const handle = (await dir.getFileHandle(names.at(-1)!, { create: true })) as WorkerFile;
		access = await handle.createSyncAccessHandle();
	} catch (error) {
		// Creating the directory, the file or its handle can meet a full device too.
		if (named(error, 'QuotaExceededError')) return 'full';
		throw error;
	}
	try {
		access.truncate(0);
		return access.write(whole, { at: 0 }) === whole.length ? whole.length : 'full';
	} catch (error) {
		if (named(error, 'QuotaExceededError')) return 'full';
		throw error;
	} finally {
		try {
			access.flush();
		} finally {
			access.close();
		}
	}
}

/** Deletes both renditions of `key` of `user`'s `library`, any that are there. */
export async function removeArt(
	root: FileSystemDirectoryHandle,
	user: string,
	library: string,
	key: string
) {
	let dir;
	try {
		dir = await directory(root, artPath(user, library, key, 0).slice(0, -1));
	} catch (error) {
		if (named(error, 'NotFoundError')) return;
		throw error;
	}
	for (const size of ART_SIZES) {
		try {
			await dir.removeEntry(artPath(user, library, key, size).at(-1)!);
		} catch (error) {
			if (!named(error, 'NotFoundError')) throw error;
		}
	}
}

/**
 * The image of `key` of `user`'s `library` held on the device for `size` pixels, decrypted whole
 * with its media type: the smallest rendition at least that size, else the largest. Null where none
 * is held, the key `loadKey` reads is absent, or the file's check value is not that key's. The key
 * is read only once a rendition's file is found.
 */
export async function heldArt(
	root: FileSystemDirectoryHandle,
	user: string,
	library: string,
	key: string,
	size: number,
	loadKey: (user: string) => Promise<KeyRecord | null>
): Promise<Response | null> {
	const fits = ART_SIZES.filter((held) => held >= size);
	const sizes = [...fits, ...ART_SIZES.filter((held) => held < size).reverse()];
	// A name OPFS refuses, as a request's library or key may be, is a `TypeError`: none is held.
	const absent = (error: unknown) => named(error, 'NotFoundError', 'TypeError');
	let dir;
	try {
		dir = await directory(root, artPath(user, library, key, 0).slice(0, -1));
	} catch (error) {
		if (absent(error)) return null;
		throw error;
	}
	for (const held of sizes) {
		let file: File;
		try {
			file = await (await dir.getFileHandle(artPath(user, library, key, held).at(-1)!)).getFile();
		} catch (error) {
			if (absent(error)) continue;
			throw error;
		}
		const header = readHeader(new Uint8Array(await file.slice(0, HEADER_BYTES).arrayBuffer()));
		if (!header) continue;
		const record = await loadKey(user);
		if (!record || !same(header.check, record.check)) return null;
		const sealed = new Uint8Array(await file.slice(HEADER_BYTES).arrayBuffer());
		return new Response(await crypt(record.key, header.nonce, 0, sealed), {
			headers: { 'content-type': header.type }
		});
	}
	return null;
}

/** The end of an image's path in the API, which names its library and its key. */
const IMAGE_PATH = /\/libraries\/([^/]+)\/images\/([^/]+)$/;

/**
 * The image at the API's `url` held on the device for `user`, as `heldArt` answers it for the size
 * the URL asks (the largest held where it asks none), or null: also for a library `user` was not
 * last listed, and where the store or the key cannot be read, so the caller goes to the network.
 */
export async function heldImage(user: string, url: URL): Promise<Response | null> {
	const [, library, key] = IMAGE_PATH.exec(url.pathname) ?? [];
	if (!key || !(await listedLibraries(user)).includes(library)) return null;
	const size = Number(url.searchParams.get('size')) || Infinity;
	try {
		const root = await navigator.storage.getDirectory();
		return await heldArt(root, user, library, key, size, (user) => loadKey(user).catch(() => null));
	} catch (error) {
		console.error(error);
		return null;
	}
}
