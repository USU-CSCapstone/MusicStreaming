// The download engine (`design/web.md`, Downloads): the owner tab's catalog worker fetches the
// lyrics and waveforms of every wanted track, a hundred to a request, their artwork, a few images
// at a time, and their audio, one file at a time across all libraries, sealed under the account's
// key. `CatalogSync` runs it as one of its runs, so a close waits for it and a hand-over aborts
// it; it looks each library's file up again at every call, so a snapshot swapped in mid-file
// finishes the row on the new connection. Only a row's own failure backs that row off: anything a
// proxy, the network or the device can cause pauses the whole queue and leaves the row as it was.
// Its requests go at low priority, and none is made while a tab's player waits on a stream (A11):
// a download never costs a listener their stream.

import type { Catalog } from '$lib/catalog-wasm/jewelcase_catalog_wasm.js';
import type { Pause, PauseReason, Progress } from '$lib/catalog/protocol';
import { slice } from '$lib/catalog/slice';
import type { TrackExtrasList } from '$lib/api/types';
import { ART_SIZES, removeArt, writeArt } from './art';
import { room } from './budget';
import { same } from './cipher';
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
/** The images fetched between two audio files (Firefox takes about 100 ms to create a file). */
const ART_SLICE = 4;
/** The most art rows one read for art to fetch or to delete looks at. */
const ART_SCAN = 2000;
/**
 * The rows the art recompute's first gather slice reads, and the fewest and most any reads, each
 * slice sized from the last one's time; and the keys a slice of its settle reads.
 */
const ART_GATHER = 1000;
const ART_GATHER_MIN = 500;
const ART_GATHER_MAX = 20_000;
const ART_SETTLE = 2000;
/**
 * The pause before a library's art is asked for again after a fetch failed, and before an image
 * the server answered `404` for, or no file can hold, is asked for again.
 */
const ART_BACKOFF_MS = 30_000;
const ART_MISSING_MS = 60 * 60 * 1000;
/** The bytes an image's two renditions are taken to need before they are fetched. */
const ART_ROOM = 512 * 1024;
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

/**
 * The queue stops: why, if the page is to be told, with the room a pause for room found missing,
 * and in how many ms to go on unless asked first.
 */
type Stop = { reason?: PauseReason; need?: number; free?: number; after?: number };
/** What a deletion pass did: files went, it only has more art to look through, or neither. */
type Deleted = 'freed' | 'more' | false;
/** The bytes a count of rows holds. */
type Count = { items: number; bytes: number };
/** The counts of a library's downloads the progress and the room read. */
type Totals = {
	wanted: number;
	wantedDone: number;
	wantedUnplayable: number;
	queued: Count;
	downloading: Count;
	done: Count;
	failed: Count;
	unplayable: Count;
	art: Count;
};

/**
 * The bytes the browser still lets the origin write, its quota less its usage, or null where it
 * does not say.
 */
async function estimate() {
	if (!navigator.storage.estimate) return null;
	const { quota, usage } = await navigator.storage.estimate().catch(() => ({}) as StorageEstimate);
	return quota === undefined || usage === undefined ? null : quota - usage;
}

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
	/**
	 * Fetches an API path as the sync does, at low priority, refusing an answer that names another
	 * account; `signal` replaces the sync's own, so it must abort when the sync closes.
	 */
	get(
		path: string,
		headers: Record<string, string> | undefined,
		signal: AbortSignal
	): Promise<Response>;
	/** Whether `error` is the sync's finding that the server could not be reached. */
	unreachable(error: unknown): boolean;
	/** Aborted when the sync closes. */
	signal: AbortSignal;
	/** Whether the network may be there and the device is not working offline. */
	online(): boolean;
	/** Whether a tab's player waits on a stream, which the queue pauses for (A11). */
	waiting(): boolean;
	/** The user's budget for the downloads on this device, in bytes, or null for none. */
	budget(): number | null;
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
	/**
	 * Told of a library whose lyric text or key may have changed: a request's extras were stored, or
	 * its rows were queued again.
	 */
	lyricsChanged(library: string): void;
};

/** The server would not give the key. */
class KeyRefused extends Error {}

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
	#paused?: Pause;
	/**
	 * Whether a library's start repair, and the art recompute it asks for, hold the queue up, which
	 * the page is told (D68).
	 */
	#checking = false;
	/**
	 * Whether the last check of the room, or a write, found none: the extras then wait with the
	 * queue, though they are not counted against the budget.
	 */
	#full = false;
	/** The file being fetched, and the plaintext bytes it holds. */
	#active = false;
	#bytes = 0;
	/** When each library whose extras request failed may be asked again, in ms of `Date.now()`. */
	#extrasAt = new Map<string, number>();
	/** The libraries whose wanted art is to be worked out again from all their rows. */
	#artStale = new Set<string>();
	/** The libraries whose audio files went since the deletion pass last found none to delete. */
	#audioGone = new Set<string>();
	/** Per library, the art keys known to be due: those a completed file, or a backoff over, made so. */
	#artPending = new Map<string, Set<string>>();
	/** Per library, the key the scan for art to fetch goes on after; none while no scan is due. */
	#artScan = new Map<string, string>();
	/** Per library, the key the deletion pass's scan for unwanted art goes on after. */
	#artGone = new Map<string, string>();
	/** Per library and art key, when an image the server does not have may be asked again. */
	#artRetry = new Map<string, Map<string, number>>();
	/** When each library whose image fetch failed may have its art asked for again. */
	#artAt = new Map<string, number>();
	/** When progress was last told, in ms of `performance.now()`. */
	#told = -Infinity;
	/**
	 * What every request goes out under: aborted when the sync closes and when a player starts to
	 * wait on a stream (A11), then made anew once none waits.
	 */
	#requests = new AbortController();

	/** An engine over what `host` gives it; it does nothing until [`run`](#run). */
	constructor(host: Host) {
		this.#host = host;
		host.signal.addEventListener('abort', () => this.#requests.abort(), { once: true });
	}

	/**
	 * Cuts the requests under way once a player waits on a stream, a file's bytes kept for later,
	 * and lets requests go again once none waits; the sync then runs the queue again (A11).
	 */
	streamingChanged() {
		const host = this.#host;
		if (host.waiting()) this.#requests.abort();
		else if (this.#requests.signal.aborted && !host.signal.aborted)
			this.#requests = new AbortController();
	}

	/**
	 * Whether the queue stops before its next request: the sync closed, or a player waits on a
	 * stream, which the next run after it plays goes on from (A11).
	 */
	#yielding() {
		return this.#host.signal.aborted || this.#host.waiting();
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
		if (!held) {
			// A check that found the device holding nothing, as after a damaged sidecar, is over.
			await this.#check(false);
			// Said once, reading no library, so a page asks the device for nothing.
			if (this.#told === -Infinity) {
				this.#told = performance.now();
				host.progress({ active: 0, done: 0, total: 0, bytes: 0, holdsFile: false });
			}
			return undefined;
		}
		let stop: Stop | undefined;
		try {
			stop = await this.#download();
		} catch (error) {
			if (host.signal.aborted) return undefined;
			// A row left `downloading` is queued again, and the key checked again, by the next run.
			this.#prepared.clear();
			await this.#check(false).catch(() => {});
			throw error;
		}
		if (host.signal.aborted) return undefined;
		const { after, ...pause } = stop ?? {};
		this.#paused = pause.reason && (pause as Pause);
		this.#checking = false;
		this.#active = false;
		await this.#publish(true);
		let wake = after;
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
			// Only the art of libraries still on the device is asked for again.
			const libraries = new Set(host.libraries());
			for (const id of this.#artRetry.keys()) if (!libraries.has(id)) this.#artRetry.delete(id);
			for (const [id, at] of this.#artAt) {
				if (libraries.has(id) && (this.#artPending.get(id)?.size || this.#artScan.has(id))) {
					wake = Math.min(wake ?? Infinity, at - Date.now());
				} else {
					this.#artAt.delete(id);
				}
			}
			// An image the server did not have wakes the queue only when a pass would ask for it
			// again: in a library the queue reaches, and not before a backoff of its art ends.
			for (const [id, retries] of this.#artRetry) {
				if (!this.#prepared.has(id)) continue;
				const backoff = this.#artAt.get(id) ?? 0;
				for (const at of retries.values())
					wake = Math.min(wake ?? Infinity, Math.max(at, backoff) - Date.now());
			}
		}
		return wake === undefined ? undefined : Math.min(WAKE_CAP_MS, Math.max(0, wake));
	}

	/**
	 * Deletes library `id`'s audio and art directories, a call each, queues any rows again, since a
	 * run may have fetched files for the new sidecar's pins into them, and lifts the sidecar's
	 * just-created mark; then, if there was a directory of audio or art, tells the user: the pins
	 * its files were for went with the old sidecar and cannot be rebuilt (D22). A worker closed
	 * part-way leaves the mark, so the next run does it again.
	 */
	async #lost(id: string) {
		const host = this.#host;
		const audio = await host.audio();
		const had = (await audio.libraries(host.user)).includes(id);
		await audio.removeLibrary(host.user, id);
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
	 * unpin frees its space offline too: the audio first, then the art that audio alone wanted, once
	 * the library's wanted art is worked out again ([`#delete`](#delete) says when). What that
	 * recompute wants anew is fetched unless the queue stopped. While the queue has no room, rows
	 * still in their grace go too (D51), a slice at a time, and each slice freed lets the queue try
	 * again.
	 */
	async #download() {
		const host = this.#host;
		let stop = await this.#fetch();
		for (;;) {
			let freed = false;
			// Rows in their grace go only for a stop for room; `#full` may be left from before another.
			const room = stop?.reason === 'budget' || stop?.reason === 'device';
			let found: Deleted;
			while (!host.signal.aborted && (found = await this.#delete(room))) {
				// A page of art looked through with none to delete frees nothing.
				freed ||= room && found === 'freed';
				// A slice at a time, so no more rows in their grace go than the queue needs.
				if (freed && stop) break;
				await host.yield();
			}
			if (freed && stop && !host.signal.aborted) {
				stop = await this.#fetch();
				continue;
			}
			const stale = [...this.#artStale].find((id) => this.#recomputable(id));
			if (host.signal.aborted || stale === undefined || !(await this.#recomputeArt(stale)))
				return stop;
			if (!stop) stop = await this.#fetch();
		}
	}

	/**
	 * Loads the key, then fetches one due file after another, a slice of deletions before each,
	 * readying each library holding rows before its first, until none is due or the queue stops.
	 */
	async #fetch(): Promise<Stop | undefined> {
		const host = this.#host;
		if (!host.online()) return { reason: 'offline' };
		// Nothing the page is told of: the wait for a stream is over in moments.
		if (this.#yielding()) return {};
		const signal = this.#requests.signal;
		let key: KeyRecord;
		try {
			key = (await loadKey(host.user, () => this.#fetchKey(signal)))!;
		} catch (error) {
			if (signal.aborted) return {};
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
					if ((await host.catalog(id))?.idle() !== false) continue;
					await this.#check(true);
					if (!(await this.#prepare(id, key))) continue;
					this.#prepared.add(id);
				}
				// The extras sit outside the budget but wait with the queue while it has no room.
				if (!this.#full) fetched = (await this.#extras(id, key)) || fetched;
				if (host.signal.aborted) return undefined;
				const art = await this.#art(id, key);
				if (typeof art === 'object') return art;
				if (host.signal.aborted) return undefined;
				// A stream's wait cut the art: give the worker back, or the pass spins until it ends.
				if (host.waiting()) return {};
				fetched = art || fetched;
				const track = (await host.catalog(id))?.next(now, 1)[0];
				if (track !== undefined) {
					due = [id, track];
					break;
				}
			}
			if (!due) {
				// Nothing waits for room, so the extras held back with the queue go on.
				if (this.#full) {
					this.#full = false;
					continue;
				}
				// Extras stored may leave more to ask for; the backoff stops a pass that gains nothing.
				if (fetched) continue;
				return undefined;
			}
			const [library, track] = due;
			const recorded = this.#recorded(await host.catalog(library), track);
			if (recorded) {
				const full = await this.#room(recorded.total ?? recorded.fileSize, async () => {
					const audio = await host.audio();
					// A file another worker still holds cannot be read, and then counts for nothing.
					const file = await audio.file({ user: host.user, library, track }).catch(() => null);
					return file?.size ?? 0;
				});
				if (full) return full;
				// The check waited: the row goes on only if it is still the one due.
				if ((await host.catalog(library))?.next(Date.now(), 1)[0] !== track) continue;
			}
			const stop = await this.#file(library, track, key);
			if (stop) return stop;
		}
	}

	/**
	 * Fetches the lyrics and waveform of up to `EXTRAS_SLICE` tracks library `id` has none of, seals
	 * each body under `key` and stores them with the answer's revisions, one transaction for the
	 * request. A track the answer leaves out is stored empty at the catalog's revision, so it is
	 * asked for again only when that moves. A request that fails leaves every row as it was and is
	 * not made again for `EXTRAS_BACKOFF_MS`, or the `Retry-After` of a `5xx`; the audio goes on, and
	 * meets what stops the whole queue by itself. The host is told once a request is stored. Answers
	 * whether it stored a request.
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
		let items: TrackExtrasList['items'];
		const signal = this.#requests.signal;
		try {
			const response = await host.get(
				`/libraries/${id}/track-extras?ids=${tracks.join(',')}`,
				undefined,
				signal
			);
			if (response.status !== 200) {
				void response.body?.cancel();
				if (response.status >= 500) wait = retryAfterMs(response, wait) || wait;
				throw new Error(`the server answered ${response.status}`);
			}
			({ items } = (await response.json()) as TrackExtrasList);
			if (!Array.isArray(items)) throw new Error('the answer is not a page of extras');
		} catch {
			// One cut short by a close or a stream waiting is asked for again at once after it.
			if (!signal.aborted) this.#extrasAt.set(id, Date.now() + wait);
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
		host.lyricsChanged(id);
		this.#extrasAt.delete(id);
		// Rows the catalog moved ahead of meanwhile are asked for again, once their backoff is over.
		const left = new Set((await host.catalog(id))?.needsExtras(EXTRAS_SLICE));
		if (tracks.some((track) => left.has(track))) this.#extrasAt.set(id, Date.now() + wait);
		return true;
	}

	/**
	 * Fetches up to `ART_SLICE` images of library `id` that are wanted and not held, the keys a
	 * completed file made due first, then those a scan after a recompute finds, each at both sizes
	 * ([`#image`](#image)). First works out the library's wanted art again where it is stale and
	 * the deletion pass has no audio file to remove first, and wants the pinned playlists' art, so
	 * a playlist pin or mosaic change needs no file. Nothing is fetched while the library's art is
	 * backed off. Answers whether there may be more art to fetch or a scan to go on with, or why the
	 * queue stops.
	 */
	async #art(id: string, key: KeyRecord): Promise<boolean | Stop> {
		const host = this.#host;
		const recomputed = !this.#recomputable(id) || (await this.#recomputeArt(id));
		// A start repair holds the queue up no longer, its recompute over or cut short.
		await this.#check(false);
		if (!recomputed) return false;
		const catalog = await host.catalog(id);
		if (!catalog) return false;
		const pending = this.#pending(id);
		for (const image of catalog.wantArt()) pending.add(image);
		/** Whether a failed fetch has backed off the library's art. */
		const backedOff = () => (this.#artAt.get(id) ?? 0) > Date.now();
		if (backedOff()) return false;
		const retries = this.#artRetry.get(id);
		for (const [image, at] of retries ?? []) {
			if (at > Date.now()) continue;
			retries!.delete(image);
			pending.add(image);
		}
		const after = this.#artScan.get(id);
		if (pending.size < ART_SLICE && after !== undefined) {
			const page = catalog.artDue(after, ART_SLICE - pending.size, ART_SCAN);
			const [keys, next] = [page.keys, page.next];
			page.free();
			if (next === undefined) this.#artScan.delete(id);
			else this.#artScan.set(id, next);
			for (const image of keys) if (!retries?.has(image)) pending.add(image);
		}
		const due = [...pending].slice(0, ART_SLICE);
		// Before the first sealed write, so a later start can tell which key the files are under.
		if (due.length && !catalog.keyCheck()) catalog.setKeyCheck(key.check);
		let stored = false;
		for (const image of due) {
			if (backedOff() || this.#yielding()) break;
			const full = await this.#room(ART_ROOM);
			if (full) return full;
			pending.delete(image);
			const result = await this.#image(id, image, key);
			if (typeof result === 'object') {
				pending.add(image);
				return result;
			}
			if (host.signal.aborted) {
				if (!result) pending.add(image);
				return false;
			}
			stored ||= result;
		}
		if (stored) host.changed(id);
		return stored || (!backedOff() && (pending.size > 0 || this.#artScan.has(id)));
	}

	/**
	 * Fetches the image `image` of library `library` at each of `ART_SIZES`, seals each under `key`
	 * and writes it whole, then marks it held with the bytes of both files; where it is no longer
	 * wanted by then, the files go again. A fetch that fails writes nothing. An image the server's
	 * own `404` answered, or of a media type no file can hold, is not asked again for
	 * `ART_MISSING_MS`; after any other failure the image is due again, and none of the library's
	 * art is asked for during `ART_BACKOFF_MS`, or a `5xx`'s `Retry-After`. Answers whether it was
	 * held, or why the queue stops: no network, or no room.
	 */
	async #image(library: string, image: string, key: KeyRecord): Promise<boolean | Stop> {
		const host = this.#host;
		const root = (await host.audio()).root;
		const signal = this.#requests.signal;
		/** Backs off the image alone where `missing`, else the library's art for `wait` ms. */
		const failed = async (missing: boolean, wait = ART_BACKOFF_MS) => {
			await removeArt(root, host.user, library, image).catch(() => {});
			if (missing) {
				let retries = this.#artRetry.get(library);
				if (!retries) this.#artRetry.set(library, (retries = new Map()));
				retries.set(image, Date.now() + ART_MISSING_MS);
			} else {
				this.#artPending.get(library)?.add(image);
				this.#artAt.set(library, Date.now() + wait);
			}
			return false;
		};
		let bytes = 0;
		for (const size of ART_SIZES) {
			let response: Response;
			try {
				response = await host.get(
					`/libraries/${library}/images/${encodeURIComponent(image)}?size=${size}`,
					undefined,
					signal
				);
			} catch (error) {
				// Cut short: the image is due again, and nothing backs off.
				if (signal.aborted) return {};
				if (host.unreachable(error)) return { reason: 'offline' };
				throw error;
			}
			if (response.status !== 200) {
				void response.body?.cancel();
				const missing = response.status === 404 && response.headers.has(USER);
				const wait = response.status >= 500 ? retryAfterMs(response, ART_BACKOFF_MS) : 0;
				return failed(missing, wait || ART_BACKOFF_MS);
			}
			let wrote: number | 'full';
			try {
				const type = (response.headers.get('content-type') ?? '').split(';')[0].trim();
				const body = new Uint8Array(await response.arrayBuffer());
				wrote = await writeArt(
					root,
					{ user: host.user, library, key: image, size },
					body,
					type,
					key
				);
			} catch (error) {
				if (signal.aborted) return {};
				return failed(error instanceof RangeError);
			}
			if (wrote === 'full') {
				await removeArt(root, host.user, library, image);
				this.#full = true;
				return { reason: 'device' };
			}
			bytes += wrote;
		}
		if ((await host.catalog(library))?.artDone(image, bytes)) return true;
		await removeArt(root, host.user, library, image);
		return false;
	}

	/**
	 * Whether library `id`'s wanted art is to be worked out again and may be now: no audio file of
	 * its is left for the deletion pass to remove first, and its deletion gate is open.
	 */
	#recomputable(id: string) {
		return this.#artStale.has(id) && !this.#audioGone.has(id) && this.#host.deletable(id, false);
	}

	/** Library `id`'s art keys known to be due, kept from now on if it had none. */
	#pending(id: string) {
		let pending = this.#artPending.get(id);
		if (!pending) this.#artPending.set(id, (pending = new Set()));
		return pending;
	}

	/**
	 * Works out library `id`'s wanted art again from all its rows, the worker answering between
	 * slices: the art of every row gathered, then each key's want settled, after which the art due
	 * is scanned for and the unwanted art deleted from the first key. False where it was cut short,
	 * the library's file swapped or the sync closed, which leaves it to do again.
	 */
	async #recomputeArt(id: string) {
		const host = this.#host;
		const first = await host.catalog(id);
		/** Whether the recompute may go on: the sync open, and the library's file the one it began on. */
		const same = async () => !host.signal.aborted && (await host.catalog(id)) === first;
		if (!first) return false;
		let limit = ART_GATHER;
		for (let from: bigint | undefined = 0n; from !== undefined;) {
			if (!(await same())) return false;
			const started = performance.now();
			from = first.gatherArt(from, limit);
			limit = Math.max(ART_GATHER_MIN, slice(limit, performance.now() - started, ART_GATHER_MAX));
			await host.yield();
		}
		for (let after: string | undefined = ''; after !== undefined;) {
			if (!(await same())) return false;
			after = first.settleArt(after, ART_SETTLE);
			await host.yield();
		}
		this.#artStale.delete(id);
		this.#artScan.set(id, '');
		this.#artGone.set(id, '');
		return true;
	}

	/**
	 * The account's key from the server, base64, fetched under `signal`; throws `KeyRefused` for any
	 * answer but `200`.
	 */
	async #fetchKey(signal: AbortSignal) {
		const response = await this.#host.get('/me/download-key', undefined, signal);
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
		const ready = check && !same(check, key.check) ? this.#rekey(id) : this.#repair(id);
		if (await ready) this.#artStale.add(id);
		return ready;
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
	 * the key's check value is gone with the last, and tells the host after each slice, which drops
	 * lyrics. False where the library is gone or the sync closed first.
	 */
	async #requeueAll(id: string) {
		for (;;) {
			const catalog = await this.#host.catalog(id);
			if (!catalog) return false;
			const left = catalog.requeueAll(REKEY_SLICE);
			this.#host.lyricsChanged(id);
			if (left === 0) {
				// The art is marked not held with the rest, to be found again by a recompute's scan.
				this.#artStale.add(id);
				return true;
			}
			await this.#host.yield();
		}
	}

	/**
	 * Deletes a slice of the files of rows no longer wanted, each before its row, of the first
	 * library whose deletion gate is open and that has any, else a slice of its art no longer
	 * wanted, and answers `'freed'` where files went, `'more'` where it only has more art to look
	 * through, and false with nothing left. Each row is read just before its file goes, so one
	 * wanted again meanwhile keeps its file, and the rows whose files went are forgotten together,
	 * one transaction a slice (D60). A row a library change un-wanted waits out `GRACE_MS` first,
	 * unless `grace`, as while the queue has no room (D51). A library an unpin was asked of is noted
	 * no longer once none is left to delete, and one whose audio files went for an unpin, or while
	 * the queue waits for room (`grace`), has its wanted art worked out again then.
	 */
	async #delete(grace = false): Promise<Deleted> {
		const host = this.#host;
		const audio = await host.audio();
		for (const id of host.libraries()) {
			let catalog = await host.catalog(id);
			const removed: string[] = [];
			const forgotten: string[] = [];
			while (
				catalog &&
				removed.length < DELETE_SLICE &&
				host.deletable(id, this.#unpinned.has(id))
			) {
				const now = Date.now();
				// The slice's rows stay until its end, so the first not yet removed is the next.
				const track = catalog
					.unwanted(DELETE_SLICE, grace ? now : now - GRACE_MS, now)
					.find((track) => !removed.includes(track));
				if (track === undefined) {
					if (removed.length === 0) {
						// A hide, an unlike, a playlist removal or a grace expiry leaves its few images to
						// the recompute every start runs.
						if (this.#audioGone.delete(id) && (grace || this.#unpinned.has(id)))
							this.#artStale.add(id);
						this.#unpinned.delete(id);
					}
					break;
				}
				await audio.remove({ user: host.user, library: id, track });
				removed.push(track);
				// The gate is read again: a change that may want the row back may have begun meanwhile.
				catalog = await host.catalog(id);
				if (!catalog || host.signal.aborted || !host.deletable(id, this.#unpinned.has(id))) break;
				forgotten.push(track);
			}
			if (removed.length === 0) {
				const art = await this.#deleteArt(id);
				if (art) return art;
				continue;
			}
			if (forgotten.length) {
				(await host.catalog(id))?.forget(forgotten);
				this.#audioGone.add(id);
			}
			host.changed(id);
			return 'freed';
		}
		return false;
	}

	/**
	 * Whether `next` more bytes fit under the user's budget and the device's room, or the pause for
	 * whichever they would pass. The pause lets the deletion pass take rows still in their grace
	 * ([`#download`](#download)), and the queue goes on if that frees enough. `partial` reads the
	 * bytes of `next` already on the device, a file cut short: the browser counts them as used and
	 * the budget does not, so where the device has no room they are room the file already has.
	 */
	async #room(next: number, partial?: () => Promise<number>): Promise<Stop | undefined> {
		const budget = this.#host.budget();
		const held = await this.#held();
		const left = await estimate();
		const whole = room({ budget, held, next, estimate: left });
		const fits =
			whole !== 'ok' && whole.over === 'device' && left !== null && partial
				? room({ budget, held, next, estimate: left + (await partial()) })
				: whole;
		this.#full = fits !== 'ok';
		if (fits === 'ok') return undefined;
		return { reason: fits.over, need: fits.need, free: Math.max(0, next - fits.need) };
	}

	/** The bytes the downloads of every library hold, audio and art, from the counted totals. */
	async #held() {
		const host = this.#host;
		let held = 0;
		for (const id of host.libraries()) {
			const summary = (await host.catalog(id))?.summary();
			if (!summary) continue;
			const totals = JSON.parse(summary) as Totals;
			const { queued, downloading, done, failed, unplayable, art } = totals;
			for (const count of [queued, downloading, done, failed, unplayable, art]) held += count.bytes;
		}
		return held;
	}

	/** What a fetch of `track`'s file goes on from, as `catalog` records it; null where gone. */
	#recorded(catalog: Catalog | undefined, track: string) {
		return catalog
			? (JSON.parse(catalog.recorded(track)) as {
					etag: string | null;
					total: number | null;
					audioRev: number;
					fileSize: number;
				} | null)
			: null;
	}

	/**
	 * Deletes the files of a slice of library `id`'s art no longer wanted, both renditions of each,
	 * then their rows in one transaction, while its deletion gate is open, going on after a
	 * recompute from where the last slice stopped. Answers `'freed'` where it deleted any, `'more'`
	 * where it only has more to look through, and false otherwise.
	 */
	async #deleteArt(id: string): Promise<Deleted> {
		const host = this.#host;
		const after = this.#artGone.get(id);
		const catalog = await host.catalog(id);
		if (after === undefined || !catalog || !host.deletable(id, this.#unpinned.has(id)))
			return false;
		const page = catalog.artUnwanted(after, DELETE_SLICE, ART_SCAN);
		const [keys, next] = [page.keys, page.next];
		page.free();
		const root = (await host.audio()).root;
		const removed: string[] = [];
		for (const image of keys) {
			if (host.signal.aborted || !host.deletable(id, this.#unpinned.has(id))) break;
			await removeArt(root, host.user, id, image);
			removed.push(image);
		}
		if (removed.length) {
			// The files are gone whatever the gate says now: the rows say so.
			(await host.catalog(id))?.forgetArt(removed);
			host.changed(id);
		}
		// A slice cut short is read again from the same key: the rows it forgot are gone from it.
		if (removed.length === keys.length) {
			if (next === undefined) this.#artGone.delete(id);
			else this.#artGone.set(id, next);
		}
		if (removed.length) return 'freed';
		return keys.length > 0 || next !== undefined ? 'more' : false;
	}

	/**
	 * Fetches `track` of `library` into its file and marks its row: `done`, `failed` for its own
	 * failure, or queued again where the queue stops, which this answers.
	 */
	async #file(library: string, track: string, key: KeyRecord): Promise<Stop | undefined> {
		const host = this.#host;
		// A player began to wait while the room was checked.
		if (this.#yielding()) return {};
		const signal = this.#requests.signal;
		const catalog = await host.catalog(library);
		if (!catalog) return undefined;
		const recorded = this.#recorded(catalog, track);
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
						signal,
						get: async (url, headers) => (answered = await host.get(url, headers, signal)),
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
				// Cut short for a stream that waits: the bytes held go on at the next run.
				if (signal.aborted) return this.#requeue(library, {});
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
			if (result === 'full') {
				this.#full = true;
				return this.#requeue(library, { reason: 'device' });
			}
			const done = await host.catalog(library);
			done?.complete(track, result.size, result.etag, recorded.audioRev);
			const pending = this.#pending(library);
			for (const image of done?.wantArt(track) ?? []) pending.add(image);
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
	 * Tells the page at once whether a start repair holds the queue up, when that changes; a pause
	 * said before is over while it does. A change the page could not be told of is not kept, so the
	 * next call tells it again.
	 */
	async #check(checking: boolean) {
		if (this.#checking === checking) return;
		this.#checking = checking;
		if (checking) this.#paused = undefined;
		try {
			await this.#publish(true);
		} catch (error) {
			this.#checking = !checking;
			throw error;
		}
	}

	/**
	 * Tells the page how the downloads are going, at most every `PROGRESS_MS` unless `now`: the
	 * wanted rows done of all wanted that this browser can play, the bytes of the file being fetched,
	 * and why the queue is paused or that a start repair holds it up.
	 */
	async #publish(now = false) {
		const at = performance.now();
		if (!now && at - this.#told < PROGRESS_MS) return;
		this.#told = at;
		const host = this.#host;
		let done = 0;
		let total = 0;
		let holdsFile = false;
		for (const id of host.libraries()) {
			const catalog = await host.catalog(id);
			if (!catalog) continue;
			const totals = JSON.parse(catalog.summary()) as Totals;
			done += totals.wantedDone;
			if (totals.done.items > 0) holdsFile = true;
			total += totals.wanted - totals.wantedUnplayable;
		}
		host.progress({
			active: this.#active ? 1 : 0,
			done,
			total,
			bytes: this.#active ? this.#bytes : 0,
			holdsFile,
			...(this.#paused && { paused: this.#paused }),
			...(this.#checking && { checking: true })
		});
	}
}
