// The download engine (`design/web.md`, Downloads): the owner tab's catalog worker fetches the
// lyrics and waveforms of every wanted track, a hundred to a request, and their audio, one file at
// a time across all libraries, sealed under the account's key. `CatalogSync` runs it as one of its
// runs, so a close waits for it and a hand-over aborts it; it looks each library's file up again at
// every call, so a snapshot swapped in mid-file finishes the row on the new connection. Only a
// row's own failure backs that row off: anything a proxy, the network or the device can cause
// pauses the whole queue and leaves the row as it was.

import type { Catalog } from '$lib/catalog-wasm/jewelcase_catalog_wasm.js';
import type { PauseReason, Progress } from '$lib/catalog/protocol';
import type { TrackExtrasPage } from '$lib/api/types';
import { storeExtras } from './extras';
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
/** The tracks one request for lyrics and waveforms names, as many as the API allows. */
const EXTRAS_SLICE = 100;
/** The pause before a library's extras are asked for again after a request failed. */
const EXTRAS_BACKOFF_MS = 30_000;
/** The least time between two progress messages while a file arrives. */
const PROGRESS_MS = 250;
/** The rows a re-key, or the loss of a directory, queues again in one transaction. */
const REKEY_SLICE = 500;
/** The files the deletion pass removes between two downloads (Firefox takes about 13 ms a file). */
const DELETE_SLICE = 10;
/** How long a row a library change un-wanted keeps its file, for one that wants it back (D51). */
const GRACE_MS = 24 * 60 * 60 * 1000;
/** The rows the start repair reads, and the files it looks up, at a time. */
const REPAIR_SLICE = 2000;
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

/** The queue stops: why, if the page is to be told, and in how many ms to go on unless asked first. */
type Stop = { reason?: PauseReason; after?: number };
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
	/**
	 * Whether library `id`'s deletion gate is open; with `unpinned`, a write the server has not
	 * answered does not close it (D52).
	 */
	deletable(id: string, unpinned: boolean): boolean;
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
	/** Told of a library whose downloads were deleted with the pins they were for (D22). */
	downloadsLost(library: string): void;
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
	/**
	 * The libraries whose rows left downloading were queued again, whose key was checked and whose
	 * rows and files were checked against each other.
	 */
	#prepared = new Set<string>();
	/** The libraries an unpin was asked of since a deletion pass last found none to delete (D52). */
	#unpinned = new Set<string>();
	/** Why the queue is paused, if it is. */
	#paused?: PauseReason;
	/** The file being fetched, and the plaintext bytes it holds. */
	#active = false;
	#bytes = 0;
	/** When each library whose extras request failed may be asked again, in ms of `Date.now()`. */
	#extrasAt = new Map<string, number>();
	/** When progress was last told, in ms of `performance.now()`. */
	#told = -Infinity;

	/** An engine over what `host` gives it; it does nothing until [`run`](#run). */
	constructor(host: Host) {
		this.#host = host;
	}

	/** Notes that an unpin was asked of library `id`, whose files then go with writes unanswered. */
	unpinned(id: string) {
		this.#unpinned.add(id);
	}

	/**
	 * Deletes the audio directory of each library whose sidecar is marked just created, then fetches
	 * every wanted file it can and deletes those no longer wanted, and answers in how many ms to run
	 * again unless asked first: when the soonest failed row is due, or when a pause ends; undefined
	 * to wait to be asked. Reads nothing beyond each sidecar's mark and whether it is idle when none
	 * holds a row and none is marked.
	 */
	async run(): Promise<number | undefined> {
		const host = this.#host;
		let held = false;
		for (const id of host.libraries()) {
			if ((await host.catalog(id))?.justCreated()) await this.#lost(id);
			held ||= (await host.catalog(id))?.idle() === false;
		}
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
		let wake = stop?.after;
		if (!stop) {
			for (const id of host.libraries()) {
				const at = (await host.catalog(id))?.nextDue();
				if (at !== undefined) wake = Math.min(wake ?? Infinity, at - Date.now());
			}
			// A library's extras still to fetch are asked for again when its backoff ends.
			for (const [id, at] of this.#extrasAt) {
				if ((await host.catalog(id))?.needsExtras(1).length) {
					wake = Math.min(wake ?? Infinity, at - Date.now());
				} else {
					this.#extrasAt.delete(id);
				}
			}
		}
		return wake === undefined ? undefined : Math.min(WAKE_CAP_MS, Math.max(0, wake));
	}

	/**
	 * Deletes library `id`'s audio directory in one call, if it has one, queues any rows again,
	 * since a run may have fetched files for the new sidecar's pins into the directory, and lifts
	 * the sidecar's just-created mark; then, if there was a directory, tells the user: the pins its
	 * files were for went with the old sidecar and cannot be rebuilt (D22). A worker closed part-way
	 * leaves the mark, so the next run does it again.
	 */
	async #lost(id: string) {
		const host = this.#host;
		const audio = await host.audio();
		const had = (await audio.libraries(host.user)).includes(id);
		if (had) await audio.removeLibrary(host.user, id);
		if ((await host.catalog(id))?.idle() === false) {
			if (!(await this.#requeueAll(id))) return;
			host.changed(id);
		}
		const catalog = await host.catalog(id);
		if (!catalog) return;
		catalog.setJustCreated(false);
		if (had) host.downloadsLost(id);
	}

	/**
	 * Fetches what it can, then deletes what is no longer wanted whatever stopped the queue, so an
	 * unpin frees its space offline too.
	 */
	async #download() {
		const host = this.#host;
		const stop = await this.#fetch();
		while (!host.signal.aborted && (await this.#delete())) await host.yield();
		return stop;
	}

	/**
	 * Loads the key, then fetches one due file after another, a slice of deletions before each,
	 * readying each library holding rows before its first, until none is due or the queue stops.
	 */
	async #fetch(): Promise<Stop | undefined> {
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
			await this.#delete();
			if (host.signal.aborted) return undefined;
			if (!host.online()) return { reason: 'offline' };
			const now = Date.now();
			let due: [string, string] | undefined;
			let fetched = false;
			for (const id of host.libraries()) {
				// A sidecar marked meanwhile has its directory deleted at the head of the next run.
				if ((await host.catalog(id))?.justCreated()) continue;
				if (!this.#prepared.has(id)) {
					if ((await host.catalog(id))?.idle() !== false || !(await this.#prepare(id, key)))
						continue;
					this.#prepared.add(id);
				}
				fetched = (await this.#extras(id, key)) || fetched;
				if (host.signal.aborted) return undefined;
				const track = (await host.catalog(id))?.next(now, 1)[0];
				if (track !== undefined) {
					due = [id, track];
					break;
				}
			}
			if (!due) {
				// Extras stored may leave more to ask for; the backoff stops a pass that gains nothing.
				if (fetched) continue;
				return undefined;
			}
			const stop = await this.#file(due[0], due[1], key);
			if (stop) return stop;
		}
	}

	/**
	 * Fetches the lyrics and waveform of up to `EXTRAS_SLICE` tracks library `id` has none of, seals
	 * each body under `key` and stores them with the answer's revisions, one transaction for the
	 * request. A track the answer leaves out is stored empty at the catalog's revision, so it is
	 * asked for again only when that moves. A request that fails leaves every row as it was and is
	 * not made again for `EXTRAS_BACKOFF_MS`, or the `Retry-After` of a `5xx`; the audio goes on, and
	 * meets what stops the whole queue by itself. Answers whether it stored a request.
	 */
	async #extras(id: string, key: KeyRecord) {
		const host = this.#host;
		if ((this.#extrasAt.get(id) ?? 0) > Date.now()) return false;
		const catalog = await host.catalog(id);
		const tracks = catalog?.needsExtras(EXTRAS_SLICE);
		if (!catalog || !tracks?.length) return false;
		// Before the first sealed body, so a later start can tell which key the bodies are under.
		if (!catalog.keyCheck()) catalog.setKeyCheck(key.check);
		let wait = EXTRAS_BACKOFF_MS;
		let items: TrackExtrasPage['items'];
		try {
			const response = await host.get(`/libraries/${id}/track-extras?ids=${tracks.join(',')}`);
			if (response.status !== 200) {
				void response.body?.cancel();
				if (response.status >= 500) wait = retryAfterMs(response, wait) || wait;
				throw new Error(`the server answered ${response.status}`);
			}
			({ items } = (await response.json()) as TrackExtrasPage);
			if (!Array.isArray(items)) throw new Error('the answer is not a page of extras');
		} catch {
			if (!host.signal.aborted) this.#extrasAt.set(id, Date.now() + wait);
			return false;
		}
		const answered = new Map(items.map((item) => [item.trackId, item]));
		await storeExtras(
			() => host.catalog(id),
			key.key,
			tracks.map((track) => {
				const item = answered.get(track);
				return item
					? { track, rev: item.extrasRev, lyrics: item.lyrics, waveform: item.waveform }
					: { track, rev: null, lyrics: null, waveform: null };
			})
		);
		this.#extrasAt.delete(id);
		// Rows the catalog moved ahead of meanwhile are asked for again, once their backoff is over.
		const left = new Set((await host.catalog(id))?.needsExtras(EXTRAS_SLICE));
		if (tracks.some((track) => left.has(track))) this.#extrasAt.set(id, Date.now() + wait);
		return true;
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
	 * queued again; where its files were written under another key than `key` it is re-keyed (D39),
	 * else its rows and files are checked against each other. False where it was not finished, the
	 * library gone or the sync closed.
	 */
	async #prepare(id: string, key: KeyRecord) {
		const catalog = await this.#host.catalog(id);
		if (!catalog) return false;
		catalog.requeueOnStart();
		const check = catalog.keyCheck();
		return check && !same(check, key.check) ? this.#rekey(id) : this.#repair(id);
	}

	/**
	 * Repairs what a closed worker left of library `id`, whose sidecar opened intact, from the files'
	 * names alone (D58): a row held whole whose file is gone is queued again, and a file with no row
	 * is deleted. The files are listed a shard directory at a time and the rows read in slices, the
	 * worker answering between them. False where it was cut short, which the next run begins again.
	 */
	async #repair(id: string) {
		const host = this.#host;
		const audio = await host.audio();
		const held = new Set<string>();
		// One shard's listing can take seconds at scale: a pause does not wait for it.
		const closed = new Promise<undefined>((resolve) =>
			host.signal.addEventListener('abort', () => resolve(undefined), { once: true })
		);
		const listing = audio.held(host.user, id);
		for (;;) {
			if (host.signal.aborted) return false;
			const next = await Promise.race([listing.next(), closed]);
			if (!next) return false;
			if (next.done) break;
			for (const track of next.value) held.add(track);
		}
		const gone: { track: string; etag: string }[] = [];
		for (let after = '0'; ;) {
			const catalog = await host.catalog(id);
			if (!catalog || host.signal.aborted) return false;
			const rows = JSON.parse(catalog.doneAfter(after, REPAIR_SLICE)) as {
				track: string;
				etag: string;
			}[];
			if (rows.length === 0) break;
			for (const row of rows) if (!held.delete(row.track)) gone.push(row);
			after = rows.at(-1)!.track;
			await host.yield();
		}
		// Each is a transaction of its own.
		for (const { track, etag } of gone) {
			const catalog = await host.catalog(id);
			if (!catalog || host.signal.aborted) return false;
			catalog.repair(track, etag);
			host.changed(id);
			await host.yield();
		}
		// What is left are the files of rows not held whole, and of none.
		const files = [...held];
		for (let i = 0; i < files.length; i += REPAIR_SLICE) {
			const catalog = await host.catalog(id);
			if (!catalog) return false;
			for (const track of catalog.untracked(files.slice(i, i + REPAIR_SLICE))) {
				if (host.signal.aborted) return false;
				await audio.remove({ user: host.user, library: id, track });
			}
		}
		return !host.signal.aborted;
	}

	/**
	 * Deletes library `id`'s files in one call, then queues its rows again in slices, the worker
	 * answering between them, until the old check value is gone with the last; then the user is told.
	 * False where it was cut short, which the next start begins again, the old check value still there.
	 */
	async #rekey(id: string) {
		const host = this.#host;
		await (await host.audio()).removeLibrary(host.user, id);
		if (!(await this.#requeueAll(id))) return false;
		host.changed(id);
		host.rekeyed(id);
		return true;
	}

	/**
	 * Queues every row of library `id` again in slices, the worker answering between them, until
	 * the key's check value is gone with the last. False where the library is gone or the sync
	 * closed first.
	 */
	async #requeueAll(id: string) {
		for (;;) {
			const catalog = await this.#host.catalog(id);
			if (!catalog) return false;
			if (catalog.requeueAll(REKEY_SLICE) === 0) return true;
			await this.#host.yield();
		}
	}

	/**
	 * Deletes a slice of the files of rows no longer wanted, each before its row, of the first
	 * library whose deletion gate is open and that has any, and answers whether it found one. Each
	 * row is read just before its file goes, so one wanted again meanwhile keeps its file. A row a
	 * library change un-wanted waits out `GRACE_MS` first. A library an unpin was asked of is noted
	 * no longer once none is left to delete.
	 */
	async #delete() {
		const host = this.#host;
		const audio = await host.audio();
		for (const id of host.libraries()) {
			let catalog = await host.catalog(id);
			let removed = 0;
			while (catalog && removed < DELETE_SLICE && host.deletable(id, this.#unpinned.has(id))) {
				const now = Date.now();
				const [track] = catalog.unwanted(1, now - GRACE_MS, now);
				if (track === undefined) {
					if (removed === 0) this.#unpinned.delete(id);
					break;
				}
				await audio.remove({ user: host.user, library: id, track });
				removed++;
				// The gate is read again: a change that may want the row back may have begun meanwhile.
				catalog = await host.catalog(id);
				if (!catalog || host.signal.aborted || !host.deletable(id, this.#unpinned.has(id))) break;
				catalog.forget(track);
			}
			if (removed === 0) continue;
			host.changed(id);
			return true;
		}
		return false;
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
