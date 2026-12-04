// The device's downloaded audio (`design/web.md`, Downloads): one encrypted OPFS file per track,
// at `audio/<user>/<library>/<shard>/<track>`, written through a sync access handle (never
// `createWritable()`, which is not safe on Safari) and resumed from the bytes held. The server's
// `getAudio` ignores `If-Range`, so a resumed answer is compared with the file's ETag and total
// here. `path` imports nothing of the app, so the service worker can compute where a file is.

import { HEADER_BYTES, crypt, freshNonce, readHeader, writeHeader } from './cipher';
import type { KeyRecord } from './key';

/** A file's synchronous handle, which only a worker has (the DOM typings leave it out). */
export type WorkerFile = FileSystemFileHandle & {
	createSyncAccessHandle(): Promise<{
		read(buffer: Uint8Array, options: { at: number }): number;
		write(buffer: Uint8Array, options: { at: number }): number;
		truncate(size: number): void;
		getSize(): number;
		flush(): void;
		close(): void;
	}>;
};

/** A track's file: whose account, which library, which track. */
export type TrackFile = { user: string; library: string; track: string };

/** What the answer that starts a file from byte 0 says of it, for the caller to record. */
export type Begun = { etag: string; total: number; type: string };

/** What `fetchInto` is given. */
export type FetchOptions = {
	url: string;
	/** The ETag and total the caller recorded for the file on disk; absent for a new file. */
	etag?: string;
	total?: number;
	key: KeyRecord;
	signal?: AbortSignal;
	/** The caller's fetch. */
	get: (url: string, headers: Record<string, string>, signal?: AbortSignal) => Promise<Response>;
	/** Awaited before the first audio byte of a file started from byte 0. */
	onBegin: (begun: Begun) => Promise<void>;
	/** The plaintext bytes held, as they land. */
	onProgress?: (held: number) => void;
};

/**
 * An answer no file can be kept from (no strong ETag, no length, a media type the header cannot
 * hold): the caller fails the row rather than keep a file the next try could not verify.
 */
export class Unverifiable extends Error {}

/** The first directory of every audio file, and of every file of art (`art.ts`). */
const AUDIO = 'audio';
export const ART = 'art';

/** The shard directory of the file named by `id`: two hex digits of a hash of it, 256 in all. */
export function shard(id: string) {
	let hash = 0;
	for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) & 0xff;
	return hash.toString(16).padStart(2, '0');
}

/** Where `track`'s file is under the OPFS root: the directory names, then the file name. */
export function path(user: string, library: string, track: string) {
	return [AUDIO, user, library, shard(track), track];
}

/** The directory `names` lead to from `root`, created if `create`; rejects `NotFoundError`. */
export async function directory(root: FileSystemDirectoryHandle, names: string[], create = false) {
	let dir = root;
	for (const name of names) dir = await dir.getDirectoryHandle(name, { create });
	return dir;
}

/** Whether `error` is a DOMException named one of `names`. */
export const named = (error: unknown, ...names: string[]) =>
	names.includes((error as { name?: string })?.name ?? '');

/** The ETag of `response` if it is strong, else null. */
function strongEtag(response: Response) {
	const etag = response.headers.get('etag');
	return etag && !etag.startsWith('W/') ? etag : null;
}

/** The start (absent for `*`) and total of a `Content-Range`, or null for none or another form. */
function contentRange(response: Response) {
	const match = /^bytes (?:(\d+)-\d+|\*)\/(\d+)$/.exec(response.headers.get('content-range') ?? '');
	return (
		match && { start: match[1] === undefined ? undefined : Number(match[1]), total: +match[2] }
	);
}

/** The audio files of every account on this device, under one OPFS directory. */
export class AudioFiles {
	/** The store over the directory `root`, where the art of the same accounts is kept too. */
	constructor(readonly root: FileSystemDirectoryHandle) {}

	/**
	 * Downloads `file` from `url` into its file, going on from the bytes held when the caller's
	 * `etag` and `total` say what they are. Answers the plaintext size and ETag once whole;
	 * `'restarted'` once the file was truncated because the server's changed (ask again);
	 * `'full'` when the device ran out of room, the partial file kept; `'busy'` when another
	 * worker holds the file. Throws `Unverifiable` for an answer no file can be kept from, and
	 * anything else the request or its body throws (an abort leaves the bytes held).
	 */
	async fetchInto(file: TrackFile, options: FetchOptions) {
		const { url, etag, total, key, signal, get, onBegin, onProgress } = options;
		const names = path(file.user, file.library, file.track);
		let access;
		try {
			const dir = await directory(this.root, names.slice(0, -1), true);
			const handle = (await dir.getFileHandle(names.at(-1)!, { create: true })) as WorkerFile;
			access = await handle.createSyncAccessHandle();
		} catch (error) {
			// A held handle is `NoModificationAllowedError`, or `InvalidStateError` in WebKit (spikes A4).
			if (named(error, 'NoModificationAllowedError', 'InvalidStateError')) return 'busy';
			// Creating the directory, the file or its handle can meet a full device too.
			if (named(error, 'QuotaExceededError')) return 'full';
			throw error;
		}
		let response: Response | undefined;
		let reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | undefined;
		try {
			// The bytes held go on only under the caller's ETag and total and this key.
			const head = new Uint8Array(HEADER_BYTES);
			const header = access.read(head, { at: 0 }) === HEADER_BYTES ? readHeader(head) : null;
			const held = access.getSize() - HEADER_BYTES;
			const resume =
				header &&
				held > 0 &&
				etag !== undefined &&
				total !== undefined &&
				header.check.every((byte, i) => byte === key.check[i])
					? { held, etag, total, nonce: header.nonce }
					: null;
			response = await get(url, resume ? { Range: `bytes=${held}-` } : {}, signal);
			signal?.throwIfAborted();
			const answered = strongEtag(response);
			const range = contentRange(response);

			if (resume && response.status === 416) {
				if (answered === resume.etag && range?.total === resume.total && held === resume.total) {
					return { size: held, etag: resume.etag };
				}
				access.truncate(0);
				return 'restarted';
			}
			const status = resume ? [200, 206] : [200];
			if (!status.includes(response.status) || !response.body) {
				throw new Error(`the server answered ${response.status}`);
			}
			if (!answered) throw new Unverifiable('the audio file has no ETag');

			let at = 0;
			let nonce: Uint8Array;
			let length: number;
			if (resume && response.status === 206) {
				if (answered !== resume.etag || range?.total !== resume.total || range.start !== held) {
					access.truncate(0);
					return 'restarted';
				}
				at = held;
				nonce = resume.nonce;
				length = resume.total;
			} else {
				length = Number(response.headers.get('content-length') ?? NaN);
				if (!Number.isSafeInteger(length)) throw new Unverifiable('the audio file has no length');
				const type = (response.headers.get('content-type') ?? '').split(';')[0].trim();
				nonce = freshNonce();
				let start;
				try {
					start = writeHeader({ nonce, type, check: key.check });
				} catch {
					throw new Unverifiable(`the audio file's type ${JSON.stringify(type)} cannot be kept`);
				}
				access.truncate(0);
				if (access.write(start, { at: 0 }) !== HEADER_BYTES) return 'full';
				await onBegin({ etag: answered, total: length, type });
			}

			reader = response.body.getReader();
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				const sealed = await crypt(key.key, nonce, at, value);
				const wrote = access.write(sealed, { at: HEADER_BYTES + at });
				at += wrote;
				if (wrote !== sealed.length) return 'full';
				onProgress?.(at);
			}
			if (at !== length) throw new Error(`the audio file ended at ${at} of ${length} bytes`);
			return { size: at, etag: answered };
		} catch (error) {
			if (named(error, 'QuotaExceededError')) return 'full';
			throw error;
		} finally {
			void (reader ?? response?.body)?.cancel().catch(() => {});
			try {
				access.flush();
			} finally {
				access.close();
			}
		}
	}

	/** The stored bytes of `file`, header included, or null with no file. */
	async file(file: TrackFile): Promise<File | null> {
		const names = path(file.user, file.library, file.track);
		try {
			const dir = await directory(this.root, names.slice(0, -1));
			return await (await dir.getFileHandle(names.at(-1)!)).getFile();
		} catch (error) {
			if (named(error, 'NotFoundError')) return null;
			throw error;
		}
	}

	/**
	 * The tracks `user`'s `library` has a file for, from their names alone, one shard directory at
	 * a time, so the caller can stop between them.
	 */
	async *held(user: string, library: string) {
		for (const shard of await this.#names([AUDIO, user, library])) {
			yield await this.#names([AUDIO, user, library, shard]);
		}
	}

	/** Deletes `file`, if there is one. */
	async remove(file: TrackFile) {
		const names = path(file.user, file.library, file.track);
		await this.#removeEntry(names.slice(0, -1), names.at(-1)!);
	}

	/** Deletes every file of `user`'s `library`, its audio and its art, a recursive call each. */
	async removeLibrary(user: string, library: string) {
		await this.#removeEntry([AUDIO, user], library);
		await this.#removeEntry([ART, user], library);
	}

	/** Deletes every file of `user`, audio and art, a recursive call each. */
	async removeUser(user: string) {
		await this.#removeEntry([AUDIO], user);
		await this.#removeEntry([ART], user);
	}

	/** The accounts with a directory of audio or of art. */
	async users() {
		return [...new Set([...(await this.#names([AUDIO])), ...(await this.#names([ART]))])];
	}

	/** The libraries `user` has a directory of audio or of art for. */
	async libraries(user: string) {
		return [
			...new Set([...(await this.#names([AUDIO, user])), ...(await this.#names([ART, user]))])
		];
	}

	/** Deletes the entry `name` of the directory `names` lead to, recursively; none is no error. */
	async #removeEntry(names: string[], name: string) {
		try {
			await (await directory(this.root, names)).removeEntry(name, { recursive: true });
		} catch (error) {
			if (!named(error, 'NotFoundError')) throw error;
		}
	}

	/** The names in the directory `names` lead to; none without one. */
	async #names(names: string[]) {
		const found: string[] = [];
		try {
			for await (const name of (await directory(this.root, names)).keys()) found.push(name);
		} catch (error) {
			if (!named(error, 'NotFoundError')) throw error;
		}
		return found;
	}
}
