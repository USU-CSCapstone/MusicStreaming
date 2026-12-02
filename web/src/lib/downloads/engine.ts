// The download engine (`design/web.md`, Downloads): the owner tab's catalog worker fetches the
// audio of every wanted track, one file at a time across all libraries, sealed under the account's
// key. `CatalogSync` runs it as one of its runs, so a close waits for it and a hand-over aborts it;
// it looks each library's file up again at every call, so a snapshot swapped in mid-file finishes
// the row on the new connection. Only a row's own failure backs that row off: anything a proxy, the
// network or the device can cause pauses the whole queue and leaves the row as it was.

import type { Catalog } from '$lib/catalog-wasm/jewelcase_catalog_wasm.js';
import type { Progress } from '$lib/catalog/protocol';
import { AudioFiles, Unverifiable } from './files';
import { loadKey, type KeyRecord } from './key';

/** How long to wait for a file another worker still holds, a try at a time, before pausing. */
const BUSY_TRY_MS = 250;
const BUSY_MS = 3000;
/** The pause after a file stayed held that long. */
const BUSY_PAUSE_MS = 1000;
/** The pause after a `5xx` that says nothing of when to try again. */
const SERVER_PAUSE_MS = 30_000;
/**
 * The longest wait for a due row: `setTimeout` fires at once past 2^31 ms, and a clock set back
 * leaves rows due far ahead.
 */
const WAKE_CAP_MS = 300_000;
/** The least time between two progress messages while a file arrives. */
const PROGRESS_MS = 250;
/** The rows a re-key queues again in one transaction. */
const REKEY_SLICE = 500;
/** The header only the server's own answers carry. */
const USER = 'x-jewelcase-user';
/** The answers a download goes on from. */
const ANSWERED = [200, 206, 416];

/**
 * The milliseconds `response`'s `Retry-After` asks to wait, `0` included, or `fallback` when it has
 * none or says anything but a non-negative number of seconds (such as a date).
 */
export function retryAfterMs(response: Response, fallback: number) {
	const value = response.headers.get('retry-after')?.trim();
	const seconds = value ? Number(value) : NaN;
	return seconds >= 0 ? seconds * 1000 : fallback;
}

/** Why the queue is paused, as the page says it. */
type Reason = 'server' | 'offline' | 'device';
/** The queue stops: why, if the page is to be told, and in how many ms to go on unless asked first. */
type Stop = { reason?: Reason; after?: number };
/** The counts of a library's downloads the progress reads. */
type Totals = { wanted: number; wantedDone: number };

/** What the engine is given by the sync it runs in. */
export type Host = {
	/** The signed-in account. */
	user: string;
	/** The IDs of the libraries on the device. */
	libraries(): string[];
	/**
	 * Library `id`'s file with its sidecar attached, once no pool operation is under way; undefined
	 * where its downloads are unavailable or the sync is closed. Used in the turn it resolves.
	 */
	catalog(id: string): Promise<Catalog | undefined>;
	/** Fetches an API path as the sync does, refusing an answer that names another account. */
	get(path: string, headers?: Record<string, string>): Promise<Response>;
	/** Whether `error` is the sync's finding that the server could not be reached. */
	unreachable(error: unknown): boolean;
	/** Aborted when the sync closes. */
	signal: AbortSignal;
	/** Whether the network may be there and the device is not working offline. */
	online(): boolean;
	/** Waits `ms`, or less if closed. */
	sleep(ms: number): Promise<void>;
	/** Lets the worker answer what came meanwhile. */
	yield(): Promise<void>;
	/** The device's audio files. */
	audio(): Promise<AudioFiles>;
	/** Told how the downloads are going. */
	progress(progress: Progress): void;
	/** Told of a library whose files were written under another key and are fetched again. */
	rekeyed(library: string): void;
	/** Told of a library whose download rows changed. */
	changed(library: string): void;
};

/** The server would not give the key. */
class KeyRefused extends Error {}

/** Whether two check values are the same bytes. */
const same = (a: Uint8Array, b: Uint8Array) =>
	a.length === b.length && a.every((byte, i) => byte === b[i]);

/** The download engine of one worker. */
export class Engine {
	#host: Host;
	/** The libraries whose rows left downloading were queued again and whose key was checked. */
	#prepared = new Set<string>();
	/** Why the queue is paused, if it is. */
	#paused?: Reason;
	/** The file being fetched, and the plaintext bytes it holds. */
	#active = false;
	#bytes = 0;
	/** When progress was last told, in ms of `performance.now()`. */
	#told = -Infinity;

	/** An engine over what `host` gives it; it does nothing until [`run`](#run). */
	constructor(host: Host) {
		this.#host = host;
	}

	/**
	 * Fetches every wanted file it can, and answers in how many ms to run again unless asked
	 * first: when the soonest failed row is due, or when a pause ends; undefined to wait to be asked.
	 * Reads nothing beyond whether each sidecar is idle when none holds a row.
	 */
	async run(): Promise<number | undefined> {
		const host = this.#host;
		let held = false;
		for (const id of host.libraries()) held ||= (await host.catalog(id))?.idle() === false;
		if (!held) return undefined;
		let stop: Stop | undefined;
		try {
			stop = await this.#download();
		} catch (error) {
			if (host.signal.aborted) return undefined;
			// A row left `downloading` is queued again, and the key checked again, by the next run.
			this.#prepared.clear();
			throw error;
		}
		if (host.signal.aborted) return undefined;
		this.#paused = stop?.reason;
		this.#active = false;
		await this.#publish(true);
		if (stop) return stop.after;
		let due: number | undefined;
		for (const id of host.libraries()) {
			const at = (await host.catalog(id))?.nextDue();
			if (at !== undefined) due = Math.min(due ?? at, at);
		}
		return due === undefined ? undefined : Math.min(WAKE_CAP_MS, Math.max(0, due - Date.now()));
	}

	/**
	 * Loads the key, then fetches one due file after another, readying each library holding rows
	 * before its first, until none is due or the queue stops.
	 */
	async #download(): Promise<Stop | undefined> {
		const host = this.#host;
		if (!host.online()) return { reason: 'offline' };
		let key: KeyRecord;
		try {
			key = (await loadKey(host.user, () => this.#fetchKey()))!;
		} catch (error) {
			if (host.unreachable(error)) return { reason: 'offline' };
			if (error instanceof KeyRefused) return { reason: 'server' };
			throw error;
		}
		for (;;) {
			if (host.signal.aborted) return undefined;
			if (!host.online()) return { reason: 'offline' };
			const now = Date.now();
			let due: [string, string] | undefined;
			for (const id of host.libraries()) {
				if (!this.#prepared.has(id)) {
					if ((await host.catalog(id))?.idle() !== false || !(await this.#prepare(id, key)))
						continue;
					this.#prepared.add(id);
				}
				const track = (await host.catalog(id))?.next(now, 1)[0];
				if (track !== undefined) {
					due = [id, track];
					break;
				}
			}
			if (!due) return undefined;
			const stop = await this.#file(due[0], due[1], key);
			if (stop) return stop;
		}
	}

	/** The account's key from the server, base64; throws `KeyRefused` for any answer but `200`. */
	async #fetchKey() {
		const response = await this.#host.get('/me/download-key');
		if (response.status !== 200) {
			void response.body?.cancel();
			throw new KeyRefused(`the server answered ${response.status}`);
		}
		return ((await response.json()) as { key: string }).key;
	}

	/**
	 * Readies library `id` before its first file: the rows a closed worker left downloading are
	 * queued again, and where its files were written under another key than `key` it is re-keyed
	 * (D39). False where it was not finished, the library gone or the sync closed.
	 */
	async #prepare(id: string, key: KeyRecord) {
		const catalog = await this.#host.catalog(id);
		if (!catalog) return false;
		catalog.requeueOnStart();
		const check = catalog.keyCheck();
		return !check || same(check, key.check) || this.#rekey(id);
	}

	/**
	 * Deletes library `id`'s files in one call, then queues its rows again in slices, the worker
	 * answering between them, until the old check value is gone with the last; then the user is told.
	 * False where it was cut short, which the next start begins again, the old check value still there.
	 */
	async #rekey(id: string) {
		const host = this.#host;
		await (await host.audio()).removeLibrary(host.user, id);
		for (;;) {
			const catalog = await host.catalog(id);
			if (!catalog) return false;
			if (catalog.requeueAll(REKEY_SLICE) === 0) break;
			await host.yield();
		}
		host.changed(id);
		host.rekeyed(id);
		return true;
	}

	/**
	 * Fetches `track` of `library` into its file and marks its row: `done`, `failed` for its own
	 * failure, or queued again where the queue stops, which this answers.
	 */
	async #file(library: string, track: string, key: KeyRecord): Promise<Stop | undefined> {
		const host = this.#host;
		const catalog = await host.catalog(library);
		if (!catalog) return undefined;
		const recorded = JSON.parse(catalog.recorded(track)) as {
			etag: string | null;
			total: number | null;
			audioRev: number;
		} | null;
		if (!recorded) {
			catalog.fail(track, 'gone', Date.now());
			host.changed(library);
			return undefined;
		}
		// Before the first sealed write, so a later start can tell which key the files are under.
		if (!catalog.keyCheck()) catalog.setKeyCheck(key.check);
		catalog.begin(track);
		host.changed(library);
		this.#paused = undefined;
		this.#active = true;
		this.#bytes = 0;
		await this.#publish(true);

		const audio = await host.audio();
		let { etag, total } = recorded;
		const busySince = Date.now();
		for (;;) {
			let answered: Response | undefined;
			let result: Awaited<ReturnType<AudioFiles['fetchInto']>>;
			try {
				result = await audio.fetchInto(
					{ user: host.user, library, track },
					{
						url: `/libraries/${library}/tracks/${track}/audio?variant=original`,
						etag: etag ?? undefined,
						total: total ?? undefined,
						key,
						signal: host.signal,
						get: async (url, headers) => (answered = await host.get(url, headers)),
						onBegin: async (begun) =>
							(await host.catalog(library))?.began(track, begun.etag, begun.total),
						onProgress: (held) => {
							this.#bytes = held;
							void this.#publish();
						}
					}
				);
			} catch (error) {
				if (host.signal.aborted) return undefined;
				return this.#failed(library, track, error, answered);
			}
			if (result === 'restarted') {
				etag = total = null;
				continue;
			}
			if (result === 'busy') {
				// A worker terminated holding the file lets it go within about 2 s.
				if (Date.now() - busySince < BUSY_MS) {
					await host.sleep(BUSY_TRY_MS);
					if (host.signal.aborted) return undefined;
					continue;
				}
				return this.#requeue(library, { after: BUSY_PAUSE_MS });
			}
			if (result === 'full') return this.#requeue(library, { reason: 'device' });
			(await host.catalog(library))?.complete(track, result.size, result.etag, recorded.audioRev);
			host.changed(library);
			this.#active = false;
			this.#bytes = 0;
			await this.#publish(true);
			return undefined;
		}
	}

	/**
	 * What a fetch that threw means, from the answer it had, if any: a row's own failure (no file
	 * it could verify, or the server's own `404` or other refusal) fails the row; anything a proxy,
	 * the network or a sign-in can cause stops the queue. Anything else is thrown, the row queued.
	 */
	async #failed(library: string, track: string, error: unknown, answered?: Response) {
		const fail = async (reason: string) => {
			(await this.#host.catalog(library))?.fail(track, reason, Date.now());
			this.#host.changed(library);
			this.#active = false;
			await this.#publish(true);
			return undefined;
		};
		if (error instanceof Unverifiable) return fail('unverifiable');
		if (this.#host.unreachable(error)) return this.#requeue(library, { reason: 'offline' });
		if (answered && !ANSWERED.includes(answered.status)) {
			const status = answered.status;
			// A proxy's sign-in or a session ended: the page's sign-out paths own sessions.
			if (status === 401) return this.#requeue(library, { reason: 'server' });
			if (status >= 500) {
				return this.#requeue(library, {
					reason: 'server',
					// A `0` would ask again at once, against a server that is failing.
					after: retryAfterMs(answered, SERVER_PAUSE_MS) || SERVER_PAUSE_MS
				});
			}
			// Only the server's own answer is about the row: a proxy's `404` is not.
			if (answered.headers.has(USER)) return fail(`http ${status}`);
			return this.#requeue(library, { reason: 'server' });
		}
		// A body cut short: its bytes are kept for the next try.
		if (answered) return this.#requeue(library, { reason: 'offline' });
		await this.#requeue(library, {});
		throw error;
	}

	/** Queues the row being fetched again, its bytes and attempts as they were, and answers `stop`. */
	async #requeue(library: string, stop: Stop) {
		(await this.#host.catalog(library))?.requeueOnStart();
		this.#host.changed(library);
		return stop;
	}

	/**
	 * Tells the page how the downloads are going, at most every `PROGRESS_MS` unless `now`: the
	 * wanted rows done of all wanted, the bytes of the file being fetched, and why the queue is
	 * paused.
	 */
	async #publish(now = false) {
		const at = performance.now();
		if (!now && at - this.#told < PROGRESS_MS) return;
		this.#told = at;
		const host = this.#host;
		let done = 0;
		let total = 0;
		for (const id of host.libraries()) {
			const catalog = await host.catalog(id);
			if (!catalog) continue;
			const totals = JSON.parse(catalog.summary()) as Totals;
			done += totals.wantedDone;
			total += totals.wanted;
		}
		host.progress({
			active: this.#active ? 1 : 0,
			done,
			total,
			bytes: this.#active ? this.#bytes : 0,
			...(this.#paused && { paused: this.#paused })
		});
	}
}
