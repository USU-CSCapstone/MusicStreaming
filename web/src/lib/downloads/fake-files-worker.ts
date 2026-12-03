// A dedicated worker for the audio store's tests, since sync access handles exist only in one: it
// runs `AudioFiles` against a fake `getAudio` and does what a test asks, by name, with
// `{ id, path, args }` messages answered with `{ id, result }` or `{ id, error }`.

import { AudioFiles, Unverifiable, path, type Begun } from './files';
import { artPath, heldArt, writeArt } from './art';
import { HEADER_BYTES } from './cipher';
import type { KeyRecord } from './key';

/** The size of each piece of a fake answer's body, off the cipher's 16-byte blocks. */
const CHUNK = 7001;
/** The user every test's files belong to. */
const USER = '1';

/** A sync access handle's `write`, which the harness wraps (the DOM typings leave it out). */
type Write = (buffer: Uint8Array, options: { at: number }) => number;
/** The prototype of sync access handles, whose `write` the harness wraps. */
const handles = (
	globalThis as unknown as { FileSystemSyncAccessHandle: { prototype: { write: Write } } }
).FileSystemSyncAccessHandle.prototype;
/** The file handle's prototype, for opening a sync access handle as another worker would. */
const sync = FileSystemFileHandle.prototype as unknown as {
	createSyncAccessHandle(): Promise<{ close(): void }>;
};

/** What a test can ask of the worker. */
export class Harness {
	files!: AudioFiles;
	key!: KeyRecord;
	/** The file the fake server serves: its bytes, ETag (none if null) and media type. */
	private served = { bytes: new Uint8Array(), etag: null as string | null, type: 'audio/flac' };
	/** The `Range` of each request, null for none. */
	private requests: (string | null)[] = [];
	/** Each `onBegin`, with how many writes were made before it was called and once it returned. */
	private begins: (Begun & { writesBefore: number; writesAfter: number })[] = [];
	/** Each write through a sync access handle: where, and how many bytes. */
	writes: { at: number; length: number }[] = [];
	/** How many `removeEntry` calls were made. */
	removes = 0;
	/** The source byte the next body breaks off at, and whether it ends there as if whole. */
	private cut?: number;
	private cleanCut = false;
	/** Where the next answer is a `206` from, whatever was asked, as a broken proxy might answer. */
	private partial?: number;
	/** Whether the next ranged request is answered `416`, and whether `Range` is ignored. */
	private force416 = false;
	private ignoreRange = false;
	/** The file byte writes stop at, and whether a write past it throws or writes short. */
	full?: { at: number; short: boolean };
	private holding?: { close(): void };

	/** Opens the store over the tests' directory with `key`, leaving the files there. */
	async open(key: KeyRecord) {
		const opfs = await navigator.storage.getDirectory();
		this.files = new AudioFiles(await opfs.getDirectoryHandle('files-spec', { create: true }));
		this.key = key;
	}

	/** Deletes every file, opens the store with `key`, and forgets what was noted. */
	async reset(key: KeyRecord) {
		await this.open(key);
		for (const user of await this.files.users()) await this.files.removeUser(user);
		this.requests = [];
		this.begins = [];
		this.writes = [];
		this.removes = 0;
		this.cut = undefined;
		this.cleanCut = false;
		this.partial = undefined;
		this.force416 = false;
		this.ignoreRange = false;
		this.full = undefined;
	}

	/** Has the fake server serve `bytes` with `etag` (none if null) as `type`. */
	serve(bytes: Uint8Array<ArrayBuffer>, etag: string | null, type = 'audio/flac') {
		this.served = { bytes, etag, type };
	}

	/**
	 * Has the next body break off at source byte `at`, as a dropped connection does, or end there
	 * as if whole when `clean`, as a broken proxy might.
	 */
	cutAt(at: number, clean = false) {
		this.cut = at;
		this.cleanCut = clean;
	}

	/** Has the next answer be a `206` from source byte `from`, whatever was asked. */
	partialNext(from: number) {
		this.partial = from;
	}

	/** Has the next ranged request answered `416` whatever it asks. */
	refuseNextRange() {
		this.force416 = true;
	}

	/** Has the next ranged request answered `200` with the whole file. */
	ignoreNextRange() {
		this.ignoreRange = true;
	}

	/** Makes writes past file byte `at` fail: throwing a quota error, or written short. */
	fullAt(at: number, short = false) {
		this.full = { at, short };
	}

	/** The fake `getAudio`: honours `Range` and ignores `If-Range`, as `ServeFile` does. */
	get = async (_url: string, headers: Record<string, string>, signal?: AbortSignal) => {
		const range = headers.Range ?? null;
		this.requests.push(range);
		const { bytes, etag, type } = this.served;
		const answer = new Headers({ 'content-type': type });
		if (etag) answer.set('etag', etag);
		let start = range && !this.ignoreRange ? Number(/^bytes=(\d+)-$/.exec(range)?.[1]) : 0;
		this.ignoreRange = false;
		if (this.partial !== undefined) {
			start = this.partial;
			this.partial = undefined;
		} else if (range && (this.force416 || start >= bytes.length)) {
			this.force416 = false;
			answer.set('content-range', `bytes */${bytes.length}`);
			return new Response(null, { status: 416, headers: answer });
		}
		if (start > 0) {
			answer.set('content-range', `bytes ${start}-${bytes.length - 1}/${bytes.length}`);
		}
		answer.set('content-length', String(bytes.length - start));
		const end = this.cut ?? bytes.length;
		const broken = end < bytes.length && !this.cleanCut;
		this.cut = undefined;
		this.cleanCut = false;
		let at = start;
		const body = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (signal?.aborted) return controller.error(signal.reason);
				if (at < end) {
					const next = Math.min(at + CHUNK, end);
					controller.enqueue(bytes.slice(at, next));
					at = next;
				} else if (broken) controller.error(new TypeError('network error'));
				else controller.close();
			}
		});
		return new Response(body, { status: start > 0 ? 206 : 200, headers: answer });
	};

	/**
	 * Downloads `track` of `library` with what the caller's row recorded, aborting once
	 * `abortAt` bytes are held (0: as the answer arrives); answers the result, or the error's
	 * class or name.
	 */
	async fetch(
		track: string,
		recorded: { etag?: string; total?: number } = {},
		{ library = '1', abortAt }: { library?: string; abortAt?: number } = {}
	) {
		const controller = new AbortController();
		try {
			return await this.files.fetchInto(
				{ user: USER, library, track },
				{
					url: `/api/v1/libraries/${library}/tracks/${track}/audio`,
					...recorded,
					key: this.key,
					signal: controller.signal,
					get: async (...args) => {
						const answer = await this.get(...args);
						if (abortAt === 0) controller.abort();
						return answer;
					},
					onBegin: async (begun) => {
						const writesBefore = this.writes.length;
						await new Promise((resolve) => setTimeout(resolve, 20));
						this.begins.push({ ...begun, writesBefore, writesAfter: this.writes.length });
					},
					onProgress: (held) => {
						if (abortAt !== undefined && held >= abortAt) controller.abort();
					}
				}
			);
		} catch (error) {
			return { error: error instanceof Unverifiable ? 'Unverifiable' : (error as Error).name };
		}
	}

	/**
	 * Starts downloading `track` and answers what its `onBegin` was given, leaving it waiting there
	 * for good with the file's handle open, as a worker terminated at that moment does.
	 */
	begin(track: string) {
		return new Promise<Begun>((resolve) => {
			void this.files.fetchInto(
				{ user: USER, library: '1', track },
				{
					url: '/audio',
					key: this.key,
					get: this.get,
					onBegin: (begun) => {
						resolve(begun);
						return new Promise(() => {});
					}
				}
			);
		});
	}

	/** The plaintext bytes held of `track` of `library`, or null. */
	async size(track: string, library = '1') {
		const file = await this.files.file({ user: USER, library, track });
		return file && Math.max(0, file.size - HEADER_BYTES);
	}

	/** The bytes of `track`'s file as stored. */
	async raw(track: string, library = '1') {
		const file = await (await this.#handle(track, library)).getFile();
		return new Uint8Array(await file.arrayBuffer());
	}

	/** Opens and closes `track`'s sync access handle, which fails while another holds it. */
	async reopen(track: string) {
		(await sync.createSyncAccessHandle.call(await this.#handle(track, '1'))).close();
		return true;
	}

	/** Opens `track`'s sync access handle and keeps it, as another worker downloading it would. */
	async hold(track: string) {
		this.holding = await sync.createSyncAccessHandle.call(await this.#handle(track, '1', true));
	}

	/** Has the next opening of a sync access handle fail with a DOMException named `name`. */
	failOpenOnce(name: string) {
		const real = sync.createSyncAccessHandle;
		sync.createSyncAccessHandle = function () {
			sync.createSyncAccessHandle = real;
			return Promise.reject(new DOMException('held', name));
		};
	}

	/** Closes the handle `hold` kept. */
	release() {
		this.holding?.close();
		this.holding = undefined;
	}

	/** Deletes `track` of `library`. */
	remove(track: string, library = '1') {
		return this.files.remove({ user: USER, library, track });
	}

	/** Deletes `library`'s files. */
	removeLibrary(library: string) {
		return this.files.removeLibrary(USER, library);
	}

	/** Deletes the user's files. */
	removeUser() {
		return this.files.removeUser(USER);
	}

	/** The `Range` of each request, null for none. */
	asked() {
		return this.requests;
	}

	/** What each `onBegin` was given, with the writes made before it was called and once it returned. */
	begun() {
		return this.begins;
	}

	/** Each write through a sync access handle. */
	written() {
		return this.writes;
	}

	/** How many `removeEntry` calls were made. */
	removed() {
		return this.removes;
	}

	/**
	 * Writes `bytes` of `type` as the rendition of `key` at `size` of `library` with `writeArt`, and
	 * answers what it did, or the error's class or name.
	 */
	async writeArt(
		library: string,
		key: string,
		size: number,
		bytes: Uint8Array<ArrayBuffer>,
		type = 'image/jpeg'
	) {
		try {
			return await writeArt(
				this.files.root,
				{ user: USER, library, key, size },
				bytes,
				type,
				this.key
			);
		} catch (error) {
			return {
				error: error instanceof RangeError ? 'RangeError' : (error as Error).name
			};
		}
	}

	/** The bytes of the rendition of `key` at `size` of `library` as stored, or null. */
	async artRaw(library: string, key: string, size: number) {
		const names = artPath(USER, library, key, size);
		try {
			let dir = this.files.root;
			for (const name of names.slice(0, -1)) dir = await dir.getDirectoryHandle(name);
			const file = await (await dir.getFileHandle(names.at(-1)!)).getFile();
			return new Uint8Array(await file.arrayBuffer());
		} catch (error) {
			if ((error as Error).name === 'NotFoundError') return null;
			throw error;
		}
	}

	/** What `heldArt` answers for `key` of `library` at `size` under the store's key: its bytes and type. */
	async heldArt(library: string, key: string, size: number) {
		const answer = await heldArt(this.files.root, USER, library, key, size, async () => this.key);
		return (
			answer && {
				bytes: new Uint8Array(await answer.arrayBuffer()),
				type: answer.headers.get('content-type')
			}
		);
	}

	/** The users with files, and the user's libraries. */
	async listed() {
		return { users: await this.files.users(), libraries: await this.files.libraries(USER) };
	}

	/** `track`'s file handle, created with its directories if `create`. */
	async #handle(track: string, library: string, create = false) {
		const opfs = await navigator.storage.getDirectory();
		let dir = await opfs.getDirectoryHandle('files-spec');
		const names = path(USER, library, track);
		for (const name of names.slice(0, -1)) dir = await dir.getDirectoryHandle(name, { create });
		return dir.getFileHandle(names.at(-1)!, { create });
	}
}

const harness = new Harness();

// The harness notes every write through a sync access handle, and fails those past `full`.
const write = handles.write;
handles.write = function (buffer, options) {
	harness.writes.push({ at: options.at, length: buffer.length });
	const full = harness.full;
	if (!full || options.at + buffer.length <= full.at) return write.call(this, buffer, options);
	if (!full.short) throw new DOMException('the device is full', 'QuotaExceededError');
	return write.call(this, buffer.subarray(0, Math.max(0, full.at - options.at)), options);
};

// The harness counts the store's deletions.
const { removeEntry } = FileSystemDirectoryHandle.prototype;
FileSystemDirectoryHandle.prototype.removeEntry = function (...args) {
	harness.removes++;
	return removeEntry.apply(this, args);
};

/** Calls the harness method named by `path` with `args`, and answers with its result or error. */
onmessage = async ({ data: { id, path, args } }) => {
	try {
		const method = (harness as unknown as Record<string, (...a: unknown[]) => unknown>)[path];
		postMessage({ id, result: await method.apply(harness, args) });
	} catch (error) {
		postMessage({ id, error: error instanceof Error ? error.message : String(error) });
	}
};
