// A dedicated worker for the catalog sync's tests, since OPFS file handles exist only in one:
// it runs `CatalogSync` against a `FakeApi` and does what a test asks of both, by name, with
// `{ id, path, args }` messages answered with `{ id, result }` or `{ id, error }`.

import init, {
	Catalog,
	Import,
	LyricPlan,
	storeNames,
	storeRemove
} from '$lib/catalog-wasm/jewelcase_catalog_wasm.js';
import type { Call } from '$lib/sync/mutation';
import { CatalogSync, type Report } from './sync';
import type { Kind } from './kinds';
import type { LibraryState, PinKind, Progress, Streaming } from './protocol';
import { FakeApi, imageOf } from './fake-api';
import { HEADER_BYTES, crypt, readHeader, sealBody } from '$lib/downloads/cipher';
import { AudioFiles, path } from '$lib/downloads/files';
import { ART_SIZES, artPath, heldArt } from '$lib/downloads/art';
import { forgetKeys, loadKey } from '$lib/downloads/key';
import { heldLyrics } from '$lib/downloads/extras';
import { FakeClock } from './fake-clock';
import {
	LYRICS_IDLE_MS,
	type FromLyrics,
	type LyricAsk,
	type LyricPort,
	type ToLyrics
} from './lyrics';

/** A sync access handle as the harness wraps it (the DOM typings leave it out). */
type AccessHandle = {
	write(buffer: Uint8Array, options: { at: number }): number;
	close(): void;
};

/** The window a fake lyric worker answers every search with, unless a test sets another. */
const WINDOW = '{"total":0,"at":0,"hits":[]}';

/** Hex of `bytes`. */
const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

/** What a test can ask of the worker. */
export class Harness {
	api = new FakeApi();
	private reports: Report[] = [];
	private changed: string[] = [];
	private kinds: (readonly Kind[])[] = [];
	private gone: string[] = [];
	private heldWhenLost: string[][] = [];
	private sidecarsLost: string[] = [];
	/** The `free`s and `attachDownloads` of every catalog, in order, since the last reset. */
	connections: ('free' | 'attach')[] = [];
	/** Whether the next sidecar attach finds every read refused (`refuseNextAttach`). */
	refusingAttach = false;
	private told: Record<string, LibraryState>[] = [];
	private heavies: boolean[] = [];
	/** The `limit` of each `commit` since the last reset, and of each `indexStep`. */
	private commitLimits: number[] = [];
	private indexLimits: number[] = [];
	/** The `indexBegin`s since the last reset. */
	indexBegins = 0;
	/**
	 * What a test asked the catalog's calls do: how long commits seem to take (each none, and the
	 * one after `slowAfter` more `slowCommit` ms, or their real time while unset), an index step's
	 * size, a hook before one.
	 */
	private slowCommit?: number;
	private slowAfter = 0;
	private indexSlice?: number;
	private beforeStep?: (step: number) => void;
	/** The writes of the mutations the fake log holds, by library, in order. */
	private log = new Map<string, Call[]>();
	/** How many calls each `applyCalls` since the last reset was given. */
	applyBatches: number[] = [];
	/**
	 * The calls to a sidecar's `sweep`, `reconcile`, `reconcileTracks`, `followPins` and `scope*`
	 * since the last reset.
	 */
	sidecarCalls: string[] = [];
	/** What the next `reconcileTracks` does once it is in, as a change between two of a write's. */
	betweenWants?: () => void;
	/** How many sweep slices since the last reset ran on a file part-way through a library apply. */
	sweptApplying = 0;
	/** The pins the sync found gone since the last reset, in order. */
	private pinsFoundGone: { library: string; kind: string; id: string }[] = [];
	/** A pin the next sweep slice makes once it is in, as a user's that lands while a sweep runs. */
	pinInSweep?: { library: string; kind: string; id: string };
	/**
	 * The library whose deletion gate `gates` notes after each commit and before each sweep slice
	 * (`watchGate`), and what it found.
	 */
	private gateOf?: string;
	private gates: boolean[] = [];
	/** Whether the next commit closes the sync once it is in, as a closed tab does. */
	private closing = false;
	/** What the engine has said of the downloads, and the libraries it said it re-keyed, in order. */
	private progresses: Progress[] = [];
	/** When the engine said each of `progresses`, by the worker's `performance.now()`. */
	private progressTimes: number[] = [];
	private rekeys: string[] = [];
	/**
	 * Whether the network may be there, and whether a player waits on a stream, as the sync is
	 * told.
	 */
	private onlineNow = true;
	private waitingNow = false;
	/**
	 * What opening an audio file's handle does: refused as held for `busyMs` from the first try, and
	 * whether writes through it find the device full. `refused` counts the refusals.
	 */
	audioHandles: { busyMs: number; since?: number; refused: number; full: boolean } = {
		busyMs: 0,
		refused: 0,
		full: false
	};
	/** How long each `requeueAll` seems to take, and whether the sync closes after the next. */
	requeueMs = 0;
	closeAfterRequeue = false;
	/** The engine's calls to `requeueOnStart` and `requeueAll`, in order. */
	requeueLog: string[] = [];
	/**
	 * When audio files' handles were closed, the rows the engine forgot and when `stop` resolved,
	 * in order.
	 */
	eventLog: string[] = [];
	/** When the sync said it started, and the audio directories listed, in order. */
	listings: string[] = [];
	/**
	 * How many rows the engine forgot, in how many calls (each one sidecar transaction), how many
	 * reads of unwanted rows it made, how many calls it made to forget art, and how many art
	 * recomputes it began.
	 */
	forgets = 0;
	forgetCalls = 0;
	deleteReads = 0;
	artForgets = 0;
	recomputes = 0;
	/** Whether the engine had last said it was checking what it holds, at each art recompute begun. */
	checkingAtRecompute: boolean[] = [];
	/** What the next removal of an audio file does once it is done, awaited before it resolves. */
	afterRemoval?: () => unknown;
	/** Whether the next `repair` of a row throws, as a tab closed just before it does. */
	stopBeforeRepair = false;
	/** What each listing of a shard directory waits for before its first name, if anything. */
	listingHeld?: Promise<void>;
	#releaseListings?: () => void;
	/** How far the worker's `Date.now` is set ahead of the real time, in ms. */
	skew = 0;
	/** The user's budget for the downloads, as the sync is told; none by default. */
	budget: number | null = null;
	/** What the next storage estimate does once it is in, before it answers. */
	onEstimate?: () => unknown;
	/**
	 * What creating an audio file, or with `art` an art file, finds the device full at: its shard
	 * directory, the file, or its access handle; and how many times it did.
	 */
	quota?: { at: 'directory' | 'file' | 'handle'; art: boolean };
	quotaRefusals = 0;
	/** The feed whose next commit finds the device full, once. */
	commitFull?: string;
	/** How many times the engine read a library's deletion gate. */
	gateReads = 0;
	/** How many times a library's downloads were summed, and asked whether it holds none. */
	summaryReads = 0;
	idleReads = 0;
	/** The timers of the sync's lyric indexes, which pass only as a test says. */
	clock = new FakeClock();
	/** The fake lyric workers the sync started, in order. */
	lyricWorkers: FakeLyrics[] = [];
	/**
	 * What the fake lyric workers do with a request: answer it, hold its answer until
	 * `answerLyrics`, fail at an add by saying so (`failed`) or with an `error` event, or fail at
	 * the `init` that loads the module, with nothing yet asked.
	 */
	lyricMode: 'answer' | 'hold' | 'failed' | 'error' | 'init' = 'answer';
	/** The real lyric worker's script and module, to start real ones in place of fakes. */
	realLyrics?: { worker: string; module: string };
	/** What the real lyric workers said, each message and error as JSON, in order. */
	lyricMessages: string[] = [];
	/** Whether the sync closes once a fake lyric worker has answered its first add. */
	closeAfterLyricSlice = false;
	/** Whether the sync has been closed by `closeAfterLyricSlice`. */
	closedInBuild = false;
	/** The library whose file the sync lets go of a task after a fake lyric worker has answered its first add. */
	discardAfterLyricSlice?: string;
	/** The errors that reached the catalog worker's own global, as the page would take them. */
	workerErrors: string[] = [];
	/**
	 * The calls to `lyrics`, `lyricPlan`, `lyricsByIds` and the lyric answers made after that close,
	 * and those on a freed file.
	 */
	readsAfterClose = 0;
	freedCalls = 0;
	/** How many lyric plans the files made. */
	plansMade = 0;
	/** How many lyric plans were freed. */
	plansFreed = 0;
	/** How many bodies were sealed or opened: each is one call to the browser's AES. */
	crypts = 0;
	/** How many pages of lyrics were read from a file's sidecar. */
	lyricPages = 0;
	/** The window the fake lyric workers answer every search with. */
	lyricWindow = WINDOW;
	/** The track IDs of each read of lyrics by ID, in order. */
	bodyReads: string[][] = [];
	/** The calls to the catalog's `query` and its lyric answers, by name, in order. */
	answerCalls: string[] = [];
	/** What the next read of lyrics by ID does to the sync once it is in, before they are opened. */
	inBodies?: 'close' | 'discard' | 'end' | 'idle';
	/** The device's own writes waiting to be read, held until `releasePending`. */
	#pendingHeld?: { promise: Promise<void>; release: () => void };
	#sync: CatalogSync | undefined;
	#removeEntry: FileSystemDirectoryHandle['removeEntry'] | undefined;

	/**
	 * Closes any sync, deletes every file and download, and clears the fake server, with the
	 * database to serve as the snapshot.
	 */
	async reset(snapshot: Uint8Array) {
		await this.#sync?.close();
		for (const name of await storeNames()) await storeRemove(name);
		const root = await navigator.storage.getDirectory();
		for (const name of await this.downloads()) await root.removeEntry(name);
		await root.removeEntry('audio', { recursive: true }).catch(() => {});
		await root.removeEntry('art', { recursive: true }).catch(() => {});
		this.api = new FakeApi();
		delete (navigator.storage as { estimate?: unknown }).estimate;
		await this.api.setSnapshot(snapshot);
		this.reports = [];
		this.changed = [];
		this.kinds = [];
		this.gone = [];
		this.heldWhenLost = [];
		this.sidecarsLost = [];
		this.connections = [];
		this.refusingAttach = false;
		this.told = [];
		this.heavies = [];
		this.commitLimits = [];
		this.indexLimits = [];
		this.indexBegins = 0;
		this.slowCommit = undefined;
		this.slowAfter = 0;
		this.indexSlice = undefined;
		this.beforeStep = undefined;
		this.log = new Map();
		this.applyBatches = [];
		this.sidecarCalls = [];
		this.betweenWants = undefined;
		this.sweptApplying = 0;
		this.pinsFoundGone = [];
		this.pinInSweep = undefined;
		this.gateOf = undefined;
		this.gates = [];
		this.closing = false;
		this.progresses = [];
		this.progressTimes = [];
		this.rekeys = [];
		this.onlineNow = true;
		this.waitingNow = false;
		this.audioHandles = { busyMs: 0, refused: 0, full: false };
		this.requeueMs = 0;
		this.closeAfterRequeue = false;
		this.requeueLog = [];
		this.eventLog = [];
		this.listings = [];
		this.forgets = 0;
		this.forgetCalls = 0;
		this.deleteReads = 0;
		this.artForgets = 0;
		this.recomputes = 0;
		this.checkingAtRecompute = [];
		this.afterRemoval = undefined;
		this.stopBeforeRepair = false;
		this.listingHeld = undefined;
		this.skew = 0;
		this.budget = null;
		this.onEstimate = undefined;
		this.quota = undefined;
		this.quotaRefusals = 0;
		this.commitFull = undefined;
		this.gateReads = 0;
		this.summaryReads = 0;
		this.idleReads = 0;
		this.clock = new FakeClock();
		this.lyricWorkers = [];
		this.lyricMode = 'answer';
		this.realLyrics = undefined;
		this.lyricMessages = [];
		this.closeAfterLyricSlice = false;
		this.discardAfterLyricSlice = undefined;
		this.workerErrors = [];
		this.closedInBuild = false;
		this.readsAfterClose = 0;
		this.freedCalls = 0;
		this.plansMade = 0;
		this.plansFreed = 0;
		this.crypts = 0;
		this.lyricPages = 0;
		this.lyricWindow = WINDOW;
		this.bodyReads = [];
		this.answerCalls = [];
		this.inBodies = undefined;
		this.releasePending();
		await forgetKeys();
	}

	/**
	 * Starts a new sync for `user` as a restarted worker does, closing the old one, and has it sweep
	 * as the worker does once it has said it started, unless not to `sweep`. Resolves with the
	 * libraries the sync says had a database file at its start.
	 */
	async start(user = '1', sweep = true) {
		await this.#sync?.close();
		this.#sync = new CatalogSync({
			api: '/api/v1',
			user,
			fetch: this.api.fetch,
			report: (report) => this.reports.push(report),
			changed: (library, kinds) => {
				this.changed.push(library);
				this.kinds.push(kinds);
			},
			state: (libraries) => this.told.push(libraries),
			heavy: (heavy) => this.heavies.push(heavy),
			lost: async (library) => {
				this.gone.push(library);
				this.heldWhenLost.push(await storeNames());
			},
			downloadsLost: (library) => void this.sidecarsLost.push(library),
			pinsGone: (library, pins) =>
				this.pinsFoundGone.push(...pins.map((pin) => ({ library, ...pin }))),
			progress: (progress) => {
				this.progresses.push(progress);
				this.progressTimes.push(performance.now());
			},
			rekeyed: (library) => void this.rekeys.push(library),
			online: () => this.onlineNow,
			waiting: () => this.waitingNow,
			budget: () => this.budget,
			pending: async (library) => {
				await this.#pendingHeld?.promise;
				return this.log.get(library) ?? [];
			},
			lyricWorker: () => this.#startLyrics(),
			lyricModule: this.realLyrics?.module ?? '',
			clock: this.clock
		});
		// The engine reads the gate through the sync's own method.
		const sync = this.#sync;
		const deletable = sync.deletable.bind(sync);
		sync.deletable = (id, unpinned) => {
			this.gateReads++;
			return deletable(id, unpinned);
		};
		const found = await this.#sync.start();
		this.listings.push('started');
		if (sweep) void this.#sync.sweep();
		return found;
	}

	/**
	 * Starts a lyric worker for the sync: a real one, as the catalog worker starts it, where
	 * `useRealLyrics` said so, its messages noted; else a fake.
	 */
	#startLyrics(): LyricPort {
		if (!this.realLyrics) {
			const fake = new FakeLyrics(this);
			this.lyricWorkers.push(fake);
			return fake;
		}
		const worker = new Worker(this.realLyrics.worker, { type: 'module' });
		worker.addEventListener('message', ({ data }) => this.lyricMessages.push(JSON.stringify(data)));
		worker.addEventListener('error', (event) =>
			this.lyricMessages.push(JSON.stringify(event.message))
		);
		return worker;
	}

	/** Has the next sync start real lyric workers from `worker`, the module at `module`. */
	useRealLyrics(worker: string, module: string) {
		this.realLyrics = { worker, module };
	}

	/** What the sync says of the library's lyric index. */
	lyricState(library: string) {
		return this.#sync!.lyricState(library);
	}

	/** Asks the sync's lyric index of `library` step one of a search, as the window's JSON parsed. */
	async matchLyrics(library: string, ask: LyricAsk) {
		return JSON.parse(await this.#sync!.matchLyrics(library, ask));
	}

	/** What each fake lyric worker was given and whether it was ended, in the order they started. */
	lyrics() {
		return this.lyricWorkers.map(({ tracks, slices, finished, asks, terminated }) => ({
			tracks,
			slices,
			finished,
			asks: asks.length,
			terminated
		}));
	}

	/** Gives the answers the fake lyric workers hold, in order. */
	answerLyrics() {
		for (const fake of this.lyricWorkers) fake.release();
	}

	/** Passes `ms` of the lyric indexes' time. */
	passLyricTime(ms: number) {
		return this.clock.advance(ms);
	}

	/**
	 * Holds `lyrics` for the library's tracks, by track ID, sealed under the account's key in its
	 * sidecar as the engine stores them, each track's download row saying its extras are held.
	 */
	async holdLyrics(library: string, lyrics: Record<string, object>) {
		const key = (await loadKey('1'))!;
		const values = [];
		for (const [track, body] of Object.entries(lyrics)) {
			const sealed = await sealBody(key.key, new TextEncoder().encode(JSON.stringify(body)));
			values.push(`(${Number(track)}, X'${hex(sealed)}')`);
		}
		const rows = Object.keys(lyrics).map((track) => `(${Number(track)}, 1, 'done', 0)`);
		this.sql(
			library,
			`INSERT OR REPLACE INTO dl.downloads (track_id, wanted, state, extras_rev) VALUES ${rows.join(', ')};
			INSERT INTO dl.lyrics (track_id, body) VALUES ${values.join(', ')}`
		);
	}

	/**
	 * The reads of lyrics and lyric plans, those after a close in a build and those on a freed file,
	 * the lyric plans made and freed, the uses of the browser's AES, and what real lyric workers
	 * said.
	 */
	lyricCounts() {
		return {
			readsAfterClose: this.readsAfterClose,
			freedCalls: this.freedCalls,
			plansMade: this.plansMade,
			plansFreed: this.plansFreed,
			crypts: this.crypts,
			reads: this.lyricPages,
			closedInBuild: this.closedInBuild,
			messages: this.lyricMessages
		};
	}

	/** Has the fake lyric workers answer, hold their answers or fail from now on. */
	setLyricMode(mode: Harness['lyricMode']) {
		this.lyricMode = mode;
	}

	/** Has the next sync close once a fake lyric worker has answered its first add. */
	closeInFirstLyricSlice() {
		this.closeAfterLyricSlice = true;
	}

	/** Has the sync let go of `library`'s file, as a swap does, a task after a fake lyric worker has answered its first add. */
	discardInFirstLyricSlice(library: string) {
		this.discardAfterLyricSlice = library;
	}

	/** Has every fake lyric worker say it failed, as one that threw would. */
	failLyricWorkers() {
		for (const fake of this.lyricWorkers) fake.fail();
	}

	/** Has the fake lyric workers answer every search with `window`, the window's JSON. */
	setLyricWindow(window: string) {
		this.lyricWindow = window;
	}

	/**
	 * The track IDs of each read of lyrics by ID and the calls to the catalog's `query` and lyric
	 * answers since the last `clearLyricReads`, and the uses of the browser's AES since the reset.
	 */
	lyricReads() {
		return { bodies: this.bodyReads, answers: this.answerCalls, crypts: this.crypts };
	}

	/** Forgets the reads that `lyricReads` gives. */
	clearLyricReads() {
		this.bodyReads = [];
		this.answerCalls = [];
	}

	/**
	 * Has the next read of lyrics by ID close the sync, let go of library 1's file as a swap does,
	 * have the fake lyric workers fail, or pass the lyric indexes' idle time, once it is in and before
	 * the bodies are opened.
	 */
	actInBodies(act: Harness['inBodies']) {
		this.inBodies = act;
	}

	/** Does what `actInBodies` asked, once. */
	bodiesRead() {
		const act = this.inBodies;
		this.inBodies = undefined;
		if (act === 'close') void this.#sync!.close();
		else if (act === 'discard') this.discardInBuild('1');
		else if (act === 'end') this.failLyricWorkers();
		// The first timer due fires before the advance first yields.
		else if (act === 'idle') void this.clock.advance(LYRICS_IDLE_MS);
	}

	/**
	 * Forgets `track` of `library`, held and no longer wanted, as the engine's deletion pass does,
	 * which deletes its lyrics with it.
	 */
	forgetTrack(library: string, track: string) {
		const catalog = this.#sync!.catalogs.get(library)!;
		catalog.sql(
			`INSERT OR REPLACE INTO dl.downloads (track_id, wanted, state, size, bytes, etag, unwanted_at) VALUES (${Number(track)}, 0, 'done', 36, 36, 'e', 0)`
		);
		catalog.forget([track]);
	}

	/**
	 * Has the sync take back its writes to `library` and make the log's again, holding it part-way,
	 * the file kept from readers as during an apply, until `releasePending`; resolves once it is.
	 */
	async holdRebase(library: string) {
		let release = () => {};
		const promise = new Promise<void>((resolve) => (release = resolve));
		this.#pendingHeld = { promise, release };
		void this.#sync!.rebase(library);
		while (!this.#sync!.state()[library]?.applying)
			await new Promise((resolve) => setTimeout(resolve));
	}

	/** Lets a rebase that `holdRebase` held go on. */
	releasePending() {
		this.#pendingHeld?.release();
		this.#pendingHeld = undefined;
	}

	/** Has the next sync start lyric workers from a script that throws at its first message. */
	useThrowingLyrics() {
		const script = 'onmessage = () => { throw new Error("thrown"); };';
		this.realLyrics = {
			worker: URL.createObjectURL(new Blob([script], { type: 'text/javascript' })),
			module: ''
		};
	}

	/** The errors that reached the catalog worker's own global. */
	pageErrors() {
		return this.workerErrors;
	}

	/** Asks the sync `query`, and closes it in the same turn, before a build it began has read the key. */
	async queryAndClose(library: string, name: string, params: object) {
		await this.#sync!.query(library, name, params);
		void this.#sync!.close();
	}

	/** Overwrites every page of `library`'s sidecar with random bytes, under the sync that has it attached. */
	garbleLiveSidecar(library: string) {
		this.#sync!.catalogs
			.get(library)!
			.sql("UPDATE sqlite_dbpage SET data = randomblob(length(data)) WHERE schema = 'dl'");
	}

	/** Lets go of `library`'s file as a swap does. */
	discardInBuild(library: string) {
		const catalog = this.#sync!.catalogs.get(library)!;
		this.#sync!.catalogs.delete(library);
		catalog.free();
	}

	/** Marks the library's sidecar just created, as one replaced is, for the engine's next run. */
	markJustCreated(library: string) {
		this.#sync!.catalogs.get(library)!.setJustCreated(true);
	}

	/** Closes the sync from inside a lyric build, as a tab closed then does. */
	closeInBuild() {
		this.closedInBuild = true;
		void this.#sync!.close();
	}

	/** Asks the sync for the sweep a start asks for once it has said it started. */
	sweep() {
		void this.#sync!.sweep();
	}

	/** Sets the worker's `Date.now` `ms` ahead of the real time, or behind it if negative. */
	setClock(ms: number) {
		this.skew = ms;
	}

	/**
	 * Gives the library `n` more rows held whole and no longer wanted, as an unpin leaves them
	 * (stamped 0), each with a file, from track 100001 on.
	 */
	async unwantedFiles(library: string, n: number) {
		this.sql(
			library,
			`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${n})
			 INSERT INTO dl.downloads (track_id, wanted, state, size, bytes, etag, unwanted_at)
			 SELECT 100000 + i, 0, 'done', 36, 36, 'e', 0 FROM n`
		);
		for (let i = 1; i <= n; i++) await this.putAudio(library, String(100000 + i));
	}

	/**
	 * Gives the library `n` more art rows held and no longer wanted, each with both files, keys
	 * 200001 on.
	 */
	async unwantedArt(library: string, n: number) {
		this.sql(
			library,
			`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${n})
			 INSERT INTO dl.art (image_key, wanted, done, bytes) SELECT 200000 + i, 0, 1, 20 FROM n`
		);
		const root = await navigator.storage.getDirectory();
		for (let i = 1; i <= n; i++) {
			for (const size of ART_SIZES) {
				const names = artPath('1', library, String(200000 + i), size);
				let dir = root;
				for (const name of names.slice(0, -1))
					dir = await dir.getDirectoryHandle(name, { create: true });
				await dir.getFileHandle(names.at(-1)!, { create: true });
			}
		}
	}

	/** How many of `tracks` of the library have a file. */
	async audioCount(library: string, tracks: string[]) {
		let held = 0;
		for (const track of tracks) if (await this.hasAudio(library, track)) held++;
		return held;
	}

	/** Cuts the file of `track` of the library to its header and `bytes` bytes, or deletes it. */
	async cutAudioFile(library: string, track: string, bytes?: number) {
		const names = path('1', library, track);
		let dir = await navigator.storage.getDirectory();
		for (const name of names.slice(0, -1)) dir = await dir.getDirectoryHandle(name);
		if (bytes === undefined) return dir.removeEntry(names.at(-1)!);
		const writable = await (
			await dir.getFileHandle(names.at(-1)!)
		).createWritable({
			keepExistingData: true
		});
		await writable.truncate(HEADER_BYTES + bytes);
		await writable.close();
	}

	/**
	 * Pauses the sync, as a hand-over does, once the engine has forgotten `rows` rows, and answers
	 * how long that took, in ms.
	 */
	async pauseAfterForgets(rows: number) {
		while (this.forgets < rows) await new Promise((resolve) => setTimeout(resolve));
		return this.timedPause();
	}

	/** Closes the sync once the next file removal is done, as a closed tab does. */
	closeAfterNextRemoval() {
		this.afterRemoval = () => void this.#sync!.close();
	}

	/**
	 * Has the device make `calls`, writes to `library`, once the next file removal is done, or the
	 * `nth` from now.
	 */
	writeAfterNextRemoval(library: string, calls: Call[], nth = 1) {
		this.afterRemoval = () =>
			nth > 1
				? this.writeAfterNextRemoval(library, calls, nth - 1)
				: void this.#sync!.mutate(library, calls);
	}

	/**
	 * Pins the entity `id` of `kind` once the next file removal is done, and holds the removal until
	 * the sweep that pin asks for is over, the library's deletion gate open again.
	 */
	pinAfterNextRemoval(library: string, kind: string, id: string) {
		this.afterRemoval = async () => {
			await this.#sync!.pin(library, kind, id);
			const swept = () =>
				this.#sync!.deletable(library) &&
				this.#sync!.catalogs
					.get(library)!
					.value('SELECT count(*) FROM dl.downloads WHERE wanted = 0') === '0';
			while (!swept()) await new Promise((resolve) => setTimeout(resolve, 10));
		};
	}

	/**
	 * Has the server list `libraries` once the next file removal is done, and the account's devices
	 * told so, as an admin's grant that lands while a lost library is deleted.
	 */
	listAfterNextRemoval(libraries: string[]) {
		this.afterRemoval = () => {
			this.api.setLibraries(libraries);
			this.#sync!.message({ type: 'accessChanged' } as never);
		};
	}

	/** Has the next `repair` of a row throw, as a tab closed after its file went does. */
	stopBeforeNextRepair() {
		this.stopBeforeRepair = true;
	}

	/** Holds every listing of a shard directory from now until [`releaseListings`](#releaseListings). */
	holdListings() {
		this.listingHeld = new Promise((resolve) => (this.#releaseListings = resolve));
	}

	/** Lets the held listings of shard directories go on. */
	releaseListings() {
		this.#releaseListings?.();
		this.listingHeld = undefined;
	}

	/** Called once an audio file or directory is removed: does what a test asked. */
	async removed() {
		const after = this.afterRemoval;
		this.afterRemoval = undefined;
		await after?.();
	}

	/**
	 * How many rows the engine forgot, in how many sidecar transactions, how many reads of
	 * unwanted rows it made, and how many calls it made to forget art.
	 */
	deletions() {
		return {
			forgets: this.forgets,
			commits: this.forgetCalls,
			reads: this.deleteReads,
			artForgets: this.artForgets
		};
	}

	/** How many times a library's downloads were summed, and asked whether it holds none. */
	reads() {
		return { summaries: this.summaryReads, idles: this.idleReads };
	}

	/** How many art recomputes the engine began. */
	artRecomputes() {
		return this.recomputes;
	}

	/** Whether the engine had last said it was checking what it holds, at each art recompute begun. */
	checkingAtRecomputes() {
		return this.checkingAtRecompute;
	}

	/** When the sync said it started, and the audio directories listed, in order. */
	listed() {
		return this.listings;
	}

	/** Notes `library`'s deletion gate after each commit and before each sweep slice from now on. */
	watchGate(library: string) {
		this.gateOf = library;
		this.gates = [];
	}

	/** What `watchGate` found, in order. */
	gate() {
		return this.gates;
	}

	/** Called by the catalog's `commit` and `sweep`: notes the watched gate. */
	noteGate() {
		if (this.gateOf !== undefined) this.gates.push(this.#sync!.deletable(this.gateOf));
	}

	/** Whether `library`'s deletion gate is open now. */
	deletable(library: string) {
		return this.#sync!.deletable(library);
	}

	/** Closes the sync as soon as the next commit is in, before anything follows it. */
	closeAfterCommit() {
		this.closing = true;
	}

	/** Called by the catalog's `commit` once it is in: closes the sync if a test asked. */
	committed() {
		if (!this.closing) return;
		this.closing = false;
		void this.#sync!.close();
	}

	/** The calls to a sidecar's `sweep`, `reconcile`, `followPins` and `scope*`, in order. */
	sidecarWork() {
		return this.sidecarCalls;
	}

	/** How many sweep slices ran on a file part-way through a library apply. */
	sweptMidApply() {
		return this.sweptApplying;
	}

	/** The pins the sync found gone, in order. */
	gonePins() {
		return this.pinsFoundGone;
	}

	/** Each download row of the library's sidecar, by track ID: whether it is wanted, its state, its bytes. */
	async downloadRows(library: string) {
		const rows = this.#sync!.catalogs
			.get(library)!
			.value(
				"SELECT json_group_object(track_id, json_object('wanted', wanted, 'state', state, 'bytes', bytes)) FROM dl.downloads"
			);
		return JSON.parse(rows) as Record<string, { wanted: number; state: string; bytes: number }>;
	}

	/** When each download row of the library's sidecar was un-wanted, by track ID; null while wanted. */
	unwantedAt(library: string) {
		const rows = this.#sync!.catalogs
			.get(library)!
			.value('SELECT json_group_object(track_id, unwanted_at) FROM dl.downloads');
		return JSON.parse(rows) as Record<string, number | null>;
	}

	/** The pins of the library's sidecar, as `kind:id`, each with whether it is gone. */
	pins(library: string) {
		const pins = this.#sync!.catalogs
			.get(library)!
			.value("SELECT json_group_object(kind || ':' || entity_id, gone) FROM dl.pins");
		return JSON.parse(pins) as Record<string, number>;
	}

	/** The bytes of every page of the library's sidecar, as hex. */
	sidecarPages(library: string) {
		return this.#sync!.catalogs
			.get(library)!
			.value(
				"SELECT group_concat(hex(data), '') FROM (SELECT data FROM sqlite_dbpage('dl') ORDER BY pgno)"
			);
	}

	/** Runs `statements` on the library's open file, its sidecar attached as `dl`. */
	sql(library: string, statements: string) {
		this.#sync!.catalogs.get(library)!.sql(statements);
	}

	/**
	 * Zeroes the pages of the pins of the library's sidecar, as a failing disk would, and has the
	 * connection read them again, so the next statement that reads them finds them malformed.
	 */
	damagePins(library: string) {
		const catalog = this.#sync!.catalogs.get(library)!;
		catalog.sql(
			"UPDATE sqlite_dbpage SET data = zeroblob(length(data)) WHERE schema = 'dl' AND pgno IN (SELECT rootpage FROM dl.sqlite_schema WHERE tbl_name = 'pins')"
		);
		catalog.detachDownloads();
		catalog.attachDownloads(`dl-1-${library}.db`);
	}

	/** Sets the writes of the mutations the log holds for `library`, as the sender keeps them. */
	setLog(library: string, calls: Call[]) {
		this.log.set(library, calls);
	}

	/** Has the sync make `calls`, a mutation's writes to `library`, as the page asks it to. */
	mutate(library: string, calls: Call[]) {
		return this.#sync!.mutate(library, calls);
	}

	/** Tells the sync the server answered the mutation that made `calls`, writes to `library`. */
	answered(library: string, calls: Call[]) {
		return this.#sync!.mutate(library, calls, true);
	}

	/** How many calls each `applyCalls` was given, in order. */
	batches() {
		return this.applyBatches;
	}

	/** Has the sync take back its writes to `library` and make those of the log again. */
	rebase(library: string) {
		return this.#sync!.rebase(library);
	}

	/** Tells the sync the server answered a write to the playlist with it at `version`. */
	confirmed(library: string, playlistId: string, version: number) {
		return this.#sync!.confirmed(library, playlistId, version);
	}

	/**
	 * Has the sync make `calls` once the library's file is part-way through an apply, and says
	 * whether the file was still part-way through it once they were made.
	 */
	async mutateMidApply(library: string, calls: Call[]) {
		await this.untilMidApply(library);
		await this.#sync!.mutate(library, calls);
		return this.#sync!.catalogs.get(library)!.applying('library') !== undefined;
	}

	/**
	 * Tells the sync of an answer once the library's file is part-way through an apply, and says
	 * whether the file was still part-way through it once the sync had dealt with the answer.
	 */
	async confirmedMidApply(library: string, playlistId: string, version: number) {
		await this.untilMidApply(library);
		await this.#sync!.confirmed(library, playlistId, version);
		return this.#sync!.catalogs.get(library)!.applying('library') !== undefined;
	}

	/** How many writes the library's file holds that it can take back. */
	applied(library: string) {
		return this.#sync!.catalogs.get(library)!.applied();
	}

	/**
	 * Makes the browser's storage estimate say the origin has `quota` bytes and uses `usage` of
	 * them besides the downloads kept, which it counts as the browser does.
	 */
	storage(quota: number, usage: number) {
		(navigator.storage as { estimate: unknown }).estimate = async () => {
			const root = await navigator.storage.getDirectory();
			let kept = 0;
			for (const name of await this.downloads()) {
				kept += (await (await root.getFileHandle(name)).getFile()).size;
			}
			return { quota, usage: usage + kept };
		};
	}

	/**
	 * Sets the user's budget for the downloads to `bytes`, or none, and tells the sync, as the
	 * worker does.
	 */
	setBudget(bytes: number | null) {
		this.budget = bytes;
		this.#sync?.budgetChanged();
	}

	/** Says what the tabs' players come to, and tells the sync of a change, as the worker does. */
	setStreaming(value: Streaming) {
		const was = this.waitingNow;
		this.waitingNow = value === 'waiting';
		if (this.waitingNow !== was) this.#sync?.streamingChanged();
	}

	/**
	 * Makes the browser's storage estimate say the origin has `quota` bytes and uses those of the
	 * downloaded audio and art files.
	 */
	deviceRoom(quota: number) {
		(navigator.storage as { estimate: unknown }).estimate = async () => {
			let usage = 0;
			/** Adds the sizes of the files under `dir`. */
			const count = async (dir: FileSystemDirectoryHandle) => {
				for await (const entry of dir.values()) {
					if (entry instanceof FileSystemDirectoryHandle) await count(entry);
					else usage += (await (entry as FileSystemFileHandle).getFile()).size;
				}
			};
			const root = await navigator.storage.getDirectory();
			for (const name of ['audio', 'art'])
				await root.getDirectoryHandle(name).then(count, () => {});
			const then = this.onEstimate;
			this.onEstimate = undefined;
			await then?.();
			return { quota, usage };
		};
	}

	/**
	 * Has the next storage estimate of `deviceRoom` un-want `track` of `library` once it is in, as
	 * an unpin landing while the engine checks the room does.
	 */
	unwantDuringNextEstimate(library: string, track: string) {
		this.onEstimate = () =>
			this.sql(
				library,
				`UPDATE dl.downloads SET wanted = 0, unwanted_at = 0 WHERE track_id = ${track}`
			);
	}

	/** Has the next file removal want `track` of `library` again once it is done. */
	wantAfterNextRemoval(library: string, track: string) {
		this.afterRemoval = () =>
			this.sql(
				library,
				`UPDATE dl.downloads SET wanted = 1, unwanted_at = NULL WHERE track_id = ${track}`
			);
	}

	/**
	 * Has creating an audio file, or with `art` an art file, find the device full at `at` from now
	 * on, or no longer.
	 */
	failCreate(at?: 'directory' | 'file' | 'handle', art = false) {
		this.quota = at && { at, art };
	}

	/** Has the next commit of `feed`'s staged changes find the device full, part-way, once. */
	failCommit(feed: string) {
		this.commitFull = feed;
	}

	/** How many times creating a file or its directory found the device full. */
	createRefusals() {
		return this.quotaRefusals;
	}

	/** How many times the engine read a library's deletion gate. */
	gateCount() {
		return this.gateReads;
	}

	/** Makes the browser give no storage estimate at all. */
	noEstimate() {
		(navigator.storage as { estimate: unknown }).estimate = undefined;
	}

	/** The paths of the `HEAD`s the fake server was asked. */
	heads() {
		return this.api.heads;
	}

	/** What the sync has reported. */
	reported() {
		return this.reports;
	}

	/** The libraries the sync has announced as changed, in order. */
	changes() {
		return this.changed;
	}

	/** The kinds of each announcement, in the order of `changes`. */
	changedKinds() {
		return this.kinds;
	}

	/** What the sync has told the page each library stands at, each time it changed. */
	states() {
		return this.told;
	}

	/** The times the sync said it entered (true) and left (false) a call that holds the worker. */
	heavy() {
		return this.heavies;
	}

	/** The libraries the sync has said the account no longer reaches, in order. */
	lost() {
		return this.gone;
	}

	/** The pool's files as each of those libraries was said lost, in the same order. */
	heldAtLoss() {
		return this.heldWhenLost;
	}

	/** The `free`s of catalogs and the attaches of sidecars, in order. */
	connected() {
		return this.connections;
	}

	/**
	 * Runs `statements` on the sidecar `name` from under a stopped sync, with the sidecar attached
	 * as `s`, and answers its version afterwards.
	 */
	onSidecar(name: string, statements: string[]) {
		const catalog = Catalog.openInMemory();
		try {
			catalog.sql(`ATTACH 'file:${name}?vfs=opfs-sahpool' AS s`);
			for (const sql of statements) catalog.sql(sql);
			return catalog.pragma('s.user_version');
		} finally {
			catalog.free();
		}
	}

	/** Overwrites every page of the sidecar `name` with random bytes, from under a stopped sync. */
	garbleSidecar(name: string) {
		const catalog = Catalog.openInMemory();
		try {
			catalog.sql(
				`ATTACH 'file:${name}?vfs=opfs-sahpool' AS s; UPDATE sqlite_dbpage SET data = randomblob(length(data)) WHERE schema = 's'`
			);
		} finally {
			catalog.free();
		}
	}

	/** Makes OPFS refuse every read during the next sidecar attach, as a failing store would. */
	refuseNextAttach() {
		this.refusingAttach = true;
	}

	/** The libraries whose damaged sidecar the sync has said it replaced, in order. */
	downloadsLost() {
		return this.sidecarsLost;
	}

	/** What attaching each library's sidecar answered. */
	sidecars() {
		return Object.fromEntries(this.#sync!.sidecars);
	}

	/**
	 * Pins the entity `id` of `kind` in the library's sidecar, as the user asks to download it, and
	 * resolves once the sweep that works out its tracks is over.
	 */
	async pin(library: string, kind: string, id: string) {
		this.#sync!.catalogs.get(library)!.pin(kind, id, Date.now());
		await this.#sync!.sweep([library]);
	}

	/** Unpins the entity `id` of `kind`, and resolves once the sweep that lets its tracks go is over. */
	async unpin(library: string, kind: string, id: string) {
		this.#sync!.catalogs.get(library)!.unpin(kind, id);
		await this.#sync!.sweep([library], true);
	}

	/**
	 * Asks the sync to pin the entity `id` of `kind`, and says how many download rows there are once
	 * the ask is answered, which is before the sweep it asks for has run.
	 */
	async pinAsk(library: string, kind: string, id: string) {
		await this.#sync!.pin(library, kind, id);
		return Object.keys(await this.downloadRows(library)).length;
	}

	/** Asks the sync to remove the pin on the entity `id` of `kind`; resolves once it is removed. */
	unpinAsk(library: string, kind: string, id: string) {
		return this.#sync!.pin(library, kind, id, true);
	}

	/**
	 * Asks the sync to pin once the library's file is part-way through an apply, and says whether the
	 * file was still part-way through it once the pin was written.
	 */
	async pinMidApply(library: string, kind: string, id: string) {
		await this.untilMidApply(library);
		await this.#sync!.pin(library, kind, id);
		return this.#sync!.catalogs.get(library)!.applying('library') !== undefined;
	}

	/** What the sync answers to the downloads asks. */
	summary(library: string) {
		return this.#sync!.downloadsSummary(library).then(JSON.parse);
	}
	/** The download states of `ids`, as the sync answers the ask. */
	status(library: string, kind: PinKind, ids: string[]) {
		return this.#sync!.downloadStatus(library, kind, ids).then(JSON.parse);
	}
	/** What the device holds for each of the library's pins, as the sync answers the ask. */
	usage(library: string) {
		return this.#sync!.downloadsUsage(library).then(JSON.parse);
	}

	/** Marks the row of `track` of the library's sidecar done with a whole file, as the engine does. */
	complete(library: string, track: string) {
		this.#sync!.catalogs.get(library)!.complete(track, 10, 'e', 0);
	}
	local(library: string, track: string) {
		return this.#sync!.local(library, track);
	}
	extras(library: string, track: string) {
		return this.#sync!.extras(library, track);
	}

	repair(library: string, track: string, etag: string, decode: boolean) {
		return this.#sync!.repair(library, track, etag, decode);
	}

	/** Writes a file of `bytes` of audio for `track` of the signed-in account's `library`. */
	putAudio(library: string, track: string, bytes = 100) {
		return this.putFile(path('1', library, track), bytes);
	}

	/** Writes a file of `bytes` at `names`, its directories then its name, under the OPFS root. */
	async putFile(names: string[], bytes = 100) {
		let dir = await navigator.storage.getDirectory();
		for (const name of names.slice(0, -1))
			dir = await dir.getDirectoryHandle(name, { create: true });
		const file = await dir.getFileHandle(names.at(-1)!, { create: true });
		const writable = await file.createWritable();
		await writable.write(new Uint8Array(bytes));
		await writable.close();
	}

	/** The path of every file of audio and art on the device, sorted. */
	async opfs() {
		const found: string[] = [];
		const walk = async (dir: FileSystemDirectoryHandle, at: string) => {
			for await (const [name, handle] of (
				dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }
			).entries()) {
				if (handle.kind === 'file') found.push(`${at}/${name}`);
				else await walk(handle as FileSystemDirectoryHandle, `${at}/${name}`);
			}
		};
		const root = await navigator.storage.getDirectory();
		for (const top of ['audio', 'art'])
			await root
				.getDirectoryHandle(top)
				.then((dir) => walk(dir, top))
				.catch(() => {});
		return found.sort();
	}

	/** Has every removal of a file fail, or not any more. */
	failRemovals(on: boolean) {
		const proto = FileSystemDirectoryHandle.prototype;
		this.#removeEntry ??= proto.removeEntry;
		proto.removeEntry = on ? () => Promise.reject(new Error('stopped')) : this.#removeEntry;
	}

	/** Whether the account's `library` has a file of audio for `track`. */
	async hasAudio(library: string, track: string) {
		return (
			(await new AudioFiles(await navigator.storage.getDirectory()).file({
				user: '1',
				library,
				track
			})) !== null
		);
	}

	/**
	 * Has the next `reconcileTracks` of a write's tracks, once it is in, ask the sync to remove the
	 * pin on the entity `id` of `kind`, or, with no pin named, to pull library `library`'s feed up to
	 * `position`.
	 */
	betweenWrittenWants(library: string, pin?: { kind: string; id: string }, position = 0) {
		this.betweenWants = pin
			? () => void this.#sync!.pin(library, pin.kind, pin.id, true)
			: () => this.message({ type: 'libraryChanged', libraryId: library, position });
	}

	/** Has the next sweep slice pin the entity `id` of `kind` once it is in ([`pin`](#pin)). */
	pinDuringSweep(library: string, kind: string, id: string) {
		this.pinInSweep = { library, kind, id };
	}

	/** Whether the library's sidecar holds no pin, no download and no art. */
	pinless(library: string) {
		return this.#sync!.catalogs.get(library)!.idle();
	}

	/**
	 * Breaks the schema of the library's sidecar, as a failing disk would, and has the connection
	 * read its schemas again, so the next statement finds it malformed.
	 */
	damageSidecar(library: string) {
		this.#sync!.catalogs
			.get(library)!
			.sql(
				"PRAGMA writable_schema = ON; UPDATE dl.sqlite_schema SET sql = 'CREATE TABLE pins (' WHERE name = 'pins'; PRAGMA writable_schema = RESET"
			);
	}

	/**
	 * Makes OPFS refuse every file's handle for the next `ms`, as it does for a while to the worker
	 * after one that was terminated holding the pool.
	 */
	refuseHandles(ms: number) {
		const file = FileSystemFileHandle.prototype as unknown as {
			createSyncAccessHandle(): Promise<unknown>;
		};
		const create = file.createSyncAccessHandle;
		const until = Date.now() + ms;
		file.createSyncAccessHandle = function () {
			if (Date.now() >= until) return create.call(this);
			return Promise.reject(new DOMException('the file is held', 'NoModificationAllowedError'));
		};
	}

	/** How many files the pool has room for: its slots, used or not. */
	async capacity() {
		const root = await navigator.storage.getDirectory();
		const pool = await root.getDirectoryHandle('.opfs-sahpool');
		const slots: string[] = [];
		for await (const slot of (await pool.getDirectoryHandle('.opaque')).keys()) slots.push(slot);
		return slots.length;
	}

	/** What the engine has said of the downloads, in order. */
	progress() {
		return this.progresses;
	}

	/** When the engine said each of [`progress`](#progress), by the clock it spaces them by. */
	progressAt() {
		return this.progressTimes;
	}

	/** The libraries the engine said it re-keyed, in order. */
	rekeyed() {
		return this.rekeys;
	}

	/** Says the network is there or not from now on. */
	setOnline(on: boolean) {
		this.onlineNow = on;
	}

	/** Each download row of the library's sidecar, by track ID, whole. */
	fullRows(library: string) {
		const rows = this.#sync!.catalogs
			.get(library)!
			.value(
				"SELECT json_group_object(track_id, json_object('wanted', wanted, 'state', state, 'size', size, 'bytes', bytes, 'etag', etag, 'attempts', attempts, 'retry_at', retry_at, 'error', error, 'audio_rev', audio_rev)) FROM dl.downloads"
			);
		return JSON.parse(rows) as Record<string, Record<string, string | number | null>>;
	}

	/** The `extras_rev` of every row of the library's downloads, by track, null for none. */
	extrasRevs(library: string) {
		const rows = this.#sync!.catalogs
			.get(library)!
			.value('SELECT json_group_object(track_id, extras_rev) FROM dl.downloads');
		return JSON.parse(rows) as Record<string, number | null>;
	}

	/** The lyrics and waveform bodies stored for `track` as hex, or null for none of either. */
	storedExtras(library: string, track: string) {
		const catalog = this.#sync!.catalogs.get(library)!;
		const body = (table: string) =>
			catalog.value(
				`SELECT coalesce((SELECT hex(body) FROM dl.${table} WHERE track_id = ${Number(track)}), 'null')`
			);
		const [lyrics, waveform] = [body('lyrics'), body('waveforms')];
		return lyrics === 'null' ? null : { lyrics, waveform };
	}

	/**
	 * Has the server serve, as every library's snapshot, the library's open file as it would be with
	 * `statements` applied to it, which are then rolled back.
	 */
	async snapshotWith(library: string, statements: string) {
		const catalog = this.#sync!.catalogs.get(library)!;
		catalog.sql(`BEGIN; ${statements}`);
		try {
			const hex = catalog.value(
				"SELECT group_concat(hex(data), '') FROM (SELECT data FROM sqlite_dbpage('main') ORDER BY pgno)"
			);
			await this.api.setSnapshot(Uint8Array.from(hex.match(/../g)!, (byte) => parseInt(byte, 16)));
		} finally {
			catalog.sql('ROLLBACK');
		}
	}

	/** Deletes the account's key from the device, as a sign-out does. */
	async forgetKey() {
		await forgetKeys();
	}

	/** Replaces the account's key on the device with `key`, base64 of 32 bytes. */
	async keepKey(key: string) {
		await forgetKeys();
		await loadKey('1', async () => key);
	}

	/** The library's sidecar's key check value as hex, or null with none. */
	keyCheck(library: string) {
		return this.#sync!.catalogs
			.get(library)!
			.value("SELECT coalesce((SELECT hex(value) FROM dl.state WHERE name = 'key_check'), 'null')");
	}

	/** The lyrics `heldLyrics` reads from the library's sidecar after `after`, up to `n` tracks. */
	async heldLyrics(library: string, after: string, n: number) {
		const key = (await loadKey('1'))!;
		return heldLyrics(this.#sync!.catalogs.get(library)!, key.key, after, n);
	}

	/** The check value of the account's key on the device as hex, or null with none. */
	async deviceCheck() {
		const key = await loadKey('1');
		return key && hex(key.check).toUpperCase();
	}

	/**
	 * What the file of `track` of `library` holds: its plaintext bytes, its nonce and check value as
	 * hex, and whether it decrypts under the device's key to the server's audio; null with no file or
	 * no header.
	 */
	async audioFile(library: string, track: string) {
		const names = path('1', library, track);
		let dir = await navigator.storage.getDirectory();
		try {
			for (const name of names.slice(0, -1)) dir = await dir.getDirectoryHandle(name);
			const file = await (await dir.getFileHandle(names.at(-1)!)).getFile();
			const bytes = new Uint8Array(await file.arrayBuffer());
			const header = readHeader(bytes.subarray(0, HEADER_BYTES));
			if (!header) return null;
			const key = (await loadKey('1'))!;
			const plain = await crypt(key.key, header.nonce, 0, bytes.slice(HEADER_BYTES));
			const served = this.api.audio(track);
			return {
				held: plain.length,
				nonce: hex(header.nonce),
				check: hex(header.check).toUpperCase(),
				whole: plain.length === served.length && plain.every((byte, i) => byte === served[i])
			};
		} catch (error) {
			if ((error as Error).name === 'NotFoundError') return null;
			throw error;
		}
	}

	/** Each art row of the library's sidecar, by key: whether wanted and held, and its bytes. */
	artRows(library: string) {
		const rows = this.#sync!.catalogs
			.get(library)!
			.value(
				"SELECT json_group_object(image_key, json_object('wanted', wanted, 'done', done, 'bytes', bytes)) FROM dl.art"
			);
		return JSON.parse(rows) as Record<string, { wanted: number; done: number; bytes: number }>;
	}

	/**
	 * What the file of the rendition of `key` at `size` of `library` holds: its length, its check
	 * value and media type, whether its ciphertext holds the served image's first 64 bytes, and
	 * whether it decrypts under the device's key to the served image; null with no file.
	 */
	async artFile(library: string, key: string, size: number) {
		const names = artPath('1', library, key, size);
		let dir = await navigator.storage.getDirectory();
		try {
			for (const name of names.slice(0, -1)) dir = await dir.getDirectoryHandle(name);
			const file = await (await dir.getFileHandle(names.at(-1)!)).getFile();
			const bytes = new Uint8Array(await file.arrayBuffer());
			const header = readHeader(bytes.subarray(0, HEADER_BYTES))!;
			const sealed = bytes.slice(HEADER_BYTES);
			const served = imageOf(key, size);
			const plain = await crypt((await loadKey('1'))!.key, header.nonce, 0, sealed);
			const run = hex(served.subarray(0, 64));
			return {
				length: bytes.length,
				check: hex(header.check).toUpperCase(),
				type: header.type,
				holdsPlain: hex(sealed).includes(run),
				whole: plain.length === served.length && plain.every((byte, i) => byte === served[i])
			};
		} catch (error) {
			if ((error as Error).name === 'NotFoundError') return null;
			throw error;
		}
	}

	/**
	 * What `heldArt` answers for `key` of `library` at `size`: the served rendition it decrypts to,
	 * and its media type, or null; with how many times it read the key.
	 */
	async heldArt(library: string, key: string, size: number) {
		let reads = 0;
		const answer = await heldArt(
			await navigator.storage.getDirectory(),
			'1',
			library,
			key,
			size,
			(user) => {
				reads++;
				return loadKey(user);
			}
		);
		if (!answer) return { answer: null, reads };
		const bytes = hex(new Uint8Array(await answer.arrayBuffer()));
		const rendition = [256, 1024].find((held) => hex(imageOf(key, held)) === bytes);
		return { answer: { rendition, type: answer.headers.get('content-type') }, reads };
	}

	/** Refuses every audio file's handle as held for `ms` from the first try at one. */
	holdAudioHandles(ms: number) {
		this.audioHandles.busyMs = ms;
		this.audioHandles.since = undefined;
	}

	/** Has every write to an audio file find the device full, or not any more. */
	fillAudio(full: boolean) {
		this.audioHandles.full = full;
	}

	/** Has each `requeueAll` seem to take `ms`, as on a slow device. */
	slowRequeue(ms: number) {
		this.requeueMs = ms;
	}

	/** Closes the sync after the next `requeueAll`, as a closed tab does. */
	closeAfterNextRequeue() {
		this.closeAfterRequeue = true;
	}

	/** Called by the catalog's `requeueAll` once it is made. */
	requeued() {
		if (!this.closeAfterRequeue) return;
		this.closeAfterRequeue = false;
		void this.#sync!.close();
	}

	/**
	 * Pauses the sync, as a hand-over does, once the engine has made `requeues` calls to
	 * `requeueAll`, and answers how long the pause took, in ms.
	 */
	async pauseAfterRequeues(requeues: number) {
		while (this.requeueLog.filter((call) => call === 'requeueAll').length < requeues)
			await new Promise((resolve) => setTimeout(resolve));
		return this.timedPause();
	}

	/** Pauses the sync, as a hand-over does, and answers how long that took, in ms. */
	async timedPause() {
		const started = Date.now();
		await this.#sync?.pause();
		return Date.now() - started;
	}

	/** Closes the sync, leaving the files. */
	async stop() {
		await this.#sync?.close();
		this.eventLog.push('stopped');
	}

	/** The engine's calls to `requeueOnStart` and `requeueAll`, in order. */
	requeues() {
		return this.requeueLog;
	}

	/** When audio files' handles were closed, the rows forgotten and `stop` resolved, in order. */
	events() {
		return this.eventLog;
	}

	/** How many times an audio file's handle was refused as held. */
	audioRefusals() {
		return this.audioHandles.refused;
	}

	/** Resolves once the sync has no pull under way. */
	idle() {
		return this.#sync?.idle();
	}

	/** Gives the sync a realtime message. */
	message(message: object) {
		this.#sync?.message(message as never);
	}

	/** Closes the sync and releases the pool to the next worker, which this one must not outlive. */
	async pause() {
		await this.#sync?.pause();
	}

	/** The connection settings the library's open file runs with, as the catalog reads them back. */
	pragmas(library: string) {
		return settings(this.#sync!.catalogs.get(library)!);
	}

	/**
	 * Opens `file` as another owner of the pool would, and says what it finds: its version and feed
	 * position.
	 */
	async inspect(file: string) {
		const catalog = await Catalog.open(file);
		const found = { version: catalog.schemaVersion(), position: Number(catalog.cursor('library')) };
		catalog.free();
		return found;
	}

	/** Signs the sync out, deleting every file, or every file but the downloads with `keep`. */
	async signOut(keep = false) {
		await this.#sync?.signOut(keep);
	}

	/** Whether a snapshot is being downloaded or installed. */
	busy() {
		return this.#sync!.busy();
	}

	/**
	 * Whether the library's file answers reads now, as the page's reads ask, rather than the server.
	 */
	onDevice(library: string) {
		return this.#sync!.onDevice(library);
	}

	/** Whether the library's file answers reads with its search index built. */
	indexed(library: string) {
		return this.#sync!.indexed(library);
	}

	/** Has the sync build the library's search index in the background. */
	prepareIndex(library: string) {
		this.#sync!.prepareIndex(library);
	}

	/**
	 * Searches each of `libraries` at once, as tabs on different libraries do, and lets the rebuilds
	 * they schedule run.
	 */
	async searchTogether(libraries: string[]) {
		const params = { q: 'a', sectionLimit: 5 };
		await Promise.all(libraries.map((library) => this.#sync!.query(library, 'search', params)));
		await new Promise((resolve) => setTimeout(resolve, 100));
	}

	/** The IDs of the libraries on the device. */
	libraries() {
		return [...(this.#sync?.catalogs.keys() ?? [])].sort();
	}

	/**
	 * The answer to a query of the library's file, as a person's page would ask it: `offline`, or
	 * `slow` for a server that is only slow.
	 */
	async query(library: string, name: string, params: object, offline = false, slow = false) {
		return JSON.parse(await this.#sync!.query(library, name, params, offline, slow));
	}

	/** The `limit` each `commit` was given, in order. */
	commits() {
		return this.commitLimits;
	}

	/** How many `indexStep`s were made, and how many builds were begun. */
	builds() {
		return { steps: this.indexLimits.length, begins: this.indexBegins };
	}

	/**
	 * Called by the catalog's `commit`: notes `limit`, and gives the ms the commit should seem to
	 * take, or undefined for its real time.
	 */
	beforeCommit(limit: number) {
		this.commitLimits.push(limit);
		if (this.slowCommit === undefined) return undefined;
		return this.slowAfter-- === 0 ? this.slowCommit : 0;
	}

	/**
	 * Called by the catalog's `indexStep`: notes the step and runs the test's hook, and gives the
	 * `limit` to use.
	 */
	beforeIndexStep(limit: number) {
		this.indexLimits.push(limit);
		this.beforeStep?.(this.indexLimits.length);
		return this.indexSlice ?? limit;
	}

	/**
	 * Makes the `commit` after `calls` more seem to take `ms`, as on a slow device, and every other
	 * none, whatever the machine running the test takes; and forgets the limits so far.
	 */
	slowCommitAfter(calls: number, ms: number) {
		this.slowAfter = calls;
		this.slowCommit = ms;
		this.commitLimits = [];
	}

	/**
	 * Makes every `indexStep` do `limit` documents' worth, so a build of a small library takes many
	 * slices.
	 */
	sliceIndexBy(limit: number) {
		this.indexSlice = limit;
	}

	/**
	 * Reads `library` just before the third slice of the build of `building`'s index, which a
	 * search of it starts, and says what stood when the read was answered: the slices done, whether
	 * the index was built, and whether the worker said it was busy.
	 */
	async readDuringBuild(building: string, library: string, name: string, params: object) {
		const sync = this.#sync!;
		let answered:
			| Promise<{ steps: number; indexed: boolean; heavy: boolean | undefined }>
			| undefined;
		this.beforeStep = (step) => {
			if (step !== 3) return;
			answered = sync.query(library, name, params).then(() => ({
				steps: this.indexLimits.length,
				indexed: sync.indexed(building),
				heavy: this.heavies.at(-1)
			}));
		};
		try {
			await sync.query(building, 'search', { q: 'a', sectionLimit: 5 });
		} finally {
			this.beforeStep = undefined;
		}
		return await answered;
	}

	/**
	 * Makes the next commit of any file fail with `message`, as a full device does, or the one
	 * after `after` more succeed, as one that fills up part-way through an apply does.
	 */
	failNextCommit(message: string, after = 0) {
		const commit = Catalog.prototype.commit;
		let left = after;
		Catalog.prototype.commit = function (...args: Parameters<typeof commit>) {
			if (left-- > 0) return commit.apply(this, args);
			Catalog.prototype.commit = commit;
			throw new Error(message);
		};
	}

	/** Makes the next `reconcile` of any file fail with `message`. */
	failNextReconcile(message: string) {
		const reconcile = Catalog.prototype.reconcile;
		Catalog.prototype.reconcile = function () {
			Catalog.prototype.reconcile = reconcile;
			throw new Error(message);
		};
	}

	/**
	 * Makes the next write into a snapshot import fail with `message`, as a device that fills up
	 * part-way does.
	 */
	failNextImportWrite(message: string) {
		const write = Import.prototype.write;
		Import.prototype.write = function () {
			Import.prototype.write = write;
			throw new Error(message);
		};
	}

	/** Resolves once the library's file is part-way through an apply: its mark is set. */
	async untilMidApply(library: string) {
		const applying = () => this.#sync!.catalogs.get(library)?.applying('library') !== undefined;
		while (!applying()) await new Promise((resolve) => setTimeout(resolve));
	}

	/** Closes the sync once the library's file is part-way through an apply, as a closed tab does. */
	async stopMidApply(library: string) {
		await this.untilMidApply(library);
		await this.#sync!.close();
	}

	/**
	 * Waits, in the worker, until the library's file is part-way through an apply, and says what
	 * a read of the file itself finds then, where the file's mark says the apply goes, and what a
	 * person's read made then answers (or its error), online and offline.
	 */
	async midApply(library: string, name: string, params: object) {
		const sync = this.#sync!;
		await this.untilMidApply(library);
		const catalog = sync.catalogs.get(library)!;
		const settle = (read: Promise<string>) =>
			read.then(JSON.parse, (error: Error) => ({ error: error.message }));
		const online = settle(sync.query(library, name, params));
		const offline = settle(sync.query(library, name, params, true));
		return {
			partial: JSON.parse(catalog.query('1', library, name, JSON.stringify(params))),
			through: Number(catalog.applying('library')),
			online: await online,
			offline: await offline
		};
	}

	/**
	 * Waits until `applying` is part-way through an apply, then reads `library`, and says how many
	 * commits the apply made before the read was answered, and whether it was still part-way.
	 */
	async readDuringApply(applying: string, library: string, name: string, params: object) {
		const sync = this.#sync!;
		await this.untilMidApply(applying);
		const before = this.commitLimits.length;
		await sync.query(library, name, params);
		return {
			commits: this.commitLimits.length - before,
			applying: sync.catalogs.get(applying)!.applying('library') !== undefined
		};
	}

	/** A query of `library`'s file for the library `as`, whose rows the file should not hold. */
	queryAs(library: string, as: string, name: string, params: object) {
		return JSON.parse(
			this.#sync!.catalogs.get(library)!.query('1', as, name, JSON.stringify(params))
		);
	}

	/** A feed position the library's file holds. */
	cursor(library: string, feed: string) {
		return Number(this.#sync!.catalogs.get(library)!.cursor(feed));
	}

	/** The epoch the library's file holds for `feed`. */
	epoch(library: string, feed: string) {
		return this.#sync!.catalogs.get(library)!.epoch(feed);
	}

	/** The position the library's next pull of `feed` resumes after. */
	pulled(library: string, feed: string) {
		return Number(this.#sync!.catalogs.get(library)!.pulled(feed));
	}

	/** The names of the files on the device. */
	files() {
		return storeNames();
	}

	/** Deletes a file from under a stopped sync. */
	async remove(file: string) {
		await storeRemove(file);
	}

	/** Runs `sql` on a file from under a stopped sync. */
	async run(file: string, statements: string[]) {
		const catalog = await Catalog.open(file);
		for (const sql of statements) catalog.sql(sql);
		catalog.free();
	}

	/**
	 * Leaves a download file holding `bytes` at the OPFS root, as a worker closed mid-download does.
	 */
	async leaveDownload(name: string, bytes: Uint8Array = new Uint8Array(0)) {
		const root = await navigator.storage.getDirectory();
		const writable = await (await root.getFileHandle(name, { create: true })).createWritable();
		await writable.write(bytes as BlobPart);
		await writable.close();
	}

	/** The names of the download files at the OPFS root. */
	async downloads() {
		const root = await navigator.storage.getDirectory();
		const names: string[] = [];
		for await (const name of root.keys()) if (name.startsWith('download-')) names.push(name);
		return names;
	}

	/** Breaks the schema of the library's open file, so its next query finds it malformed. */
	damage(library: string) {
		const catalog = this.#sync!.catalogs.get(library)!;
		catalog.sql(
			"PRAGMA writable_schema = ON; UPDATE sqlite_schema SET sql = 'CREATE TABLE tracks (' WHERE name = 'tracks'; PRAGMA schema_version = 4242; PRAGMA writable_schema = OFF"
		);
	}
}

/** The connection settings a catalog's `ready` sets, as the file runs with them. */
const settings = (catalog: Catalog) =>
	Object.fromEntries(
		[
			'journal_mode',
			'locking_mode',
			'journal_size_limit',
			'cache_size',
			'temp_store',
			'synchronous'
		].map((name) => [name, catalog.pragma(name)])
	);

const harness = new Harness();
// What reaches the worker's own global is what the page would take for the catalog failing.
addEventListener('error', (event) => harness.workerErrors.push(event.message));

// The worker's clock, set back by what each commit a test timed took beyond the time it was to
// seem to take, so the sizes of slices do not hang on the machine running the test.
const now = performance.now.bind(performance);
let behind = 0;
performance.now = () => now() - behind;

// The harness records the catalog's long calls, and a test can time or slice them.
const { commit, indexBegin, indexStep } = Catalog.prototype;
Catalog.prototype.commit = function (feed, through, limit) {
	if (harness.commitFull === feed) {
		harness.commitFull = undefined;
		throw new DOMException('the device is full', 'QuotaExceededError');
	}
	const seems = harness.beforeCommit(limit);
	const started = now();
	let done: boolean;
	try {
		done = commit.call(this, feed, through, limit);
	} finally {
		if (seems !== undefined) behind += now() - started - seems;
	}
	harness.noteGate();
	harness.committed();
	return done;
};
Catalog.prototype.indexBegin = function (library) {
	harness.indexBegins++;
	return indexBegin.call(this, library);
};
Catalog.prototype.indexStep = function (limit) {
	return indexStep.call(this, harness.beforeIndexStep(limit));
};
const ready = init();

/** Calls the harness method named by `path` with `args`, and answers with its result or error. */
onmessage = async ({ data: { id, path, args } }) => {
	try {
		await ready;
		let target: unknown = harness;
		let owner: unknown = harness;
		for (const key of path.split('.')) {
			owner = target;
			target = (target as Record<string, unknown>)[key];
		}
		const result = await (target as (...a: unknown[]) => unknown).apply(owner, args);
		postMessage({ id, result });
	} catch (error) {
		postMessage({ id, error: error instanceof Error ? error.message : String(error) });
	}
};

// The harness notes the order connections are let go of and sidecars attached in.
const { free, attachDownloads } = Catalog.prototype;
Catalog.prototype.free = function () {
	harness.connections.push('free');
	free.call(this);
};
Catalog.prototype.attachDownloads = function (name) {
	harness.connections.push('attach');
	if (!harness.refusingAttach) return attachDownloads.call(this, name);
	harness.refusingAttach = false;
	const handle = (
		globalThis as unknown as { FileSystemSyncAccessHandle: { prototype: { read(): number } } }
	).FileSystemSyncAccessHandle.prototype;
	const read = handle.read;
	handle.read = () => {
		throw new DOMException('the store refuses', 'InvalidStateError');
	};
	try {
		return attachDownloads.call(this, name);
	} finally {
		handle.read = read;
	}
};

// The harness notes the calls that recompute a sidecar's downloads or mark their scope, and the gate
// at each sweep.
const { sweep, reconcile, reconcileTracks, followPins, scopeMark, scopeReconcile } =
	Catalog.prototype;
Catalog.prototype.sweep = function (library, from, limit, unwantedAt) {
	harness.sidecarCalls.push('sweep');
	harness.noteGate();
	if (this.applying('library') !== undefined) harness.sweptApplying++;
	const next = sweep.call(this, library, from, limit, unwantedAt);
	const pin = harness.pinInSweep;
	harness.pinInSweep = undefined;
	if (pin) void harness.pin(pin.library, pin.kind, pin.id);
	return next;
};
Catalog.prototype.reconcile = function (limit, now) {
	harness.sidecarCalls.push('reconcile');
	return reconcile.call(this, limit, now);
};
Catalog.prototype.reconcileTracks = function (tracks) {
	harness.sidecarCalls.push('reconcileTracks');
	reconcileTracks.call(this, tracks);
	const between = harness.betweenWants;
	harness.betweenWants = undefined;
	between?.();
};
Catalog.prototype.followPins = function (settled, now) {
	harness.sidecarCalls.push('followPins');
	return followPins.call(this, settled, now);
};
Catalog.prototype.scopeMark = function () {
	harness.sidecarCalls.push('scopeMark');
	return scopeMark.call(this);
};
Catalog.prototype.scopeReconcile = function (limit) {
	harness.sidecarCalls.push('scopeReconcile');
	return scopeReconcile.call(this, limit);
};

// The harness notes how many of the device's own writes each transaction makes.
const { applyCalls } = Catalog.prototype;
Catalog.prototype.applyCalls = function (user, library, calls, answered) {
	harness.applyBatches.push((JSON.parse(calls) as unknown[]).length);
	return applyCalls.call(this, user, library, calls, answered);
};

// The harness can hold an audio file's handle as another worker would, and fill the device under
// its writes: audio files alone are named by a track's ID, all digits.
const access = FileSystemFileHandle.prototype as unknown as {
	createSyncAccessHandle(): Promise<AccessHandle>;
};
const createAccess = access.createSyncAccessHandle;
access.createSyncAccessHandle = async function (this: FileSystemFileHandle) {
	full('handle', this.name);
	if (!/^\d+$/.test(this.name)) return createAccess.call(this);
	const handles = harness.audioHandles;
	handles.since ??= Date.now();
	if (Date.now() - handles.since < handles.busyMs) {
		handles.refused++;
		throw new DOMException('the file is held', 'NoModificationAllowedError');
	}
	const handle = await createAccess.call(this);
	const { write: written, close } = handle;
	const write = written.bind(handle);
	handle.close = () => {
		close.call(handle);
		harness.eventLog.push('audio closed');
	};
	handle.write = (buffer, options) => {
		if (harness.audioHandles.full)
			throw new DOMException('the device is full', 'QuotaExceededError');
		return write(buffer, options);
	};
	return handle;
};

/**
 * Throws a quota error where the harness has creating the file `name`, an audio file's (all digits)
 * or an art file's (`<key>-<size>`), or a shard directory, find the device full `at` that step.
 */
function full(at: 'directory' | 'file' | 'handle', name: string) {
	const quota = harness.quota;
	if (quota?.at !== at) return;
	const file = quota.art ? /-\d+$/ : /^\d+$/;
	if (!(at === 'directory' ? /^[\da-f]{2}$/ : file).test(name)) return;
	harness.quotaRefusals++;
	throw new DOMException('the device is full', 'QuotaExceededError');
}
const { getDirectoryHandle, getFileHandle } = FileSystemDirectoryHandle.prototype;
FileSystemDirectoryHandle.prototype.getDirectoryHandle = async function (name, options) {
	// A directory already there takes no room.
	if (options?.create && harness.quota?.at === 'directory') {
		const there = await getDirectoryHandle.call(this, name).catch(() => undefined);
		if (there) return there;
		full('directory', name);
	}
	return getDirectoryHandle.call(this, name, options);
};
FileSystemDirectoryHandle.prototype.getFileHandle = function (name, options) {
	if (options?.create) full('file', name);
	return getFileHandle.call(this, name, options);
};

// The harness notes the engine's re-key calls in order, and can slow them or close after one.
const { requeueAll, requeueOnStart } = Catalog.prototype;
Catalog.prototype.requeueAll = function (limit) {
	harness.requeueLog.push('requeueAll');
	const started = Date.now();
	while (Date.now() - started < harness.requeueMs);
	const left = requeueAll.call(this, limit);
	harness.requeued();
	return left;
};
Catalog.prototype.requeueOnStart = function () {
	harness.requeueLog.push('requeueOnStart');
	return requeueOnStart.call(this);
};

// The harness counts the sums of a library's downloads and the asks whether it holds none.
const { summary, idle } = Catalog.prototype;
Catalog.prototype.summary = function () {
	harness.summaryReads++;
	return summary.call(this);
};
Catalog.prototype.idle = function () {
	harness.idleReads++;
	return idle.call(this);
};

// The harness counts the deletion pass's reads, notes the rows it forgets, counts its calls to
// forget art and the art recomputes begun, and can stop a repair.
const { unwanted, forget, repair, forgetArt, gatherArt } = Catalog.prototype;
Catalog.prototype.unwanted = function (n, before, now) {
	harness.deleteReads++;
	return unwanted.call(this, n, before, now);
};
Catalog.prototype.forget = function (tracks) {
	harness.forgets += tracks.length;
	harness.forgetCalls++;
	for (const track of tracks) harness.eventLog.push(`forgot ${track}`);
	return forget.call(this, tracks);
};
Catalog.prototype.forgetArt = function (keys) {
	harness.artForgets++;
	return forgetArt.call(this, keys);
};
Catalog.prototype.gatherArt = function (from, limit) {
	if (from === 0n) {
		harness.recomputes++;
		harness.checkingAtRecompute.push(!!harness.progress().at(-1)?.checking);
	}
	return gatherArt.call(this, from, limit);
};
Catalog.prototype.repair = function (track, etag) {
	if (harness.stopBeforeRepair) {
		harness.stopBeforeRepair = false;
		throw new Error('stopped');
	}
	return repair.call(this, track, etag);
};

// The harness can set the worker's clock, and notes each listing of an audio directory (named by an
// ID or a shard, unlike the OPFS root and the pool's) and each removal of an audio file.
const realNow = Date.now.bind(Date);
Date.now = () => realNow() + harness.skew;
const directory = FileSystemDirectoryHandle.prototype;
const { keys, values, removeEntry } = directory;
directory.keys = function () {
	if (/^[\da-f]+$/.test(this.name)) harness.listings.push(`listed ${this.name}`);
	const names = keys.call(this);
	const held = harness.listingHeld;
	if (!held || !/^[\da-f]{2}$/.test(this.name)) return names;
	const next = names.next.bind(names);
	names.next = async () => {
		await held;
		return next();
	};
	return names;
};
directory.values = function () {
	if (/^[\da-f]+$/.test(this.name)) harness.listings.push(`listed ${this.name}`);
	return values.call(this);
};
directory.removeEntry = async function (name, options) {
	await removeEntry.call(this, name, options);
	if (/^\d+$/.test(name)) await harness.removed();
};

/**
 * A lyric worker's fake, in the catalog worker's own thread: notes what it is given and whether it
 * was ended, and answers as the harness's `lyricMode` says, a task later as a worker would.
 */
class FakeLyrics implements LyricPort {
	/** The tracks added, the slices they came in, whether it was told to finish, the searches. */
	tracks: string[] = [];
	slices = 0;
	finished = false;
	asks: LyricAsk[] = [];
	/** Whether it was ended. */
	terminated = false;
	/** The harness whose `lyricMode` it follows. */
	#harness: Harness;
	/** The listeners added, with the type of event each is for. */
	#listeners: { type: string; listener: (event: Event) => void }[] = [];
	/** The answers held back, in order. */
	#held: (() => void)[] = [];

	/** A fake for `harness`'s sync. */
	constructor(harness: Harness) {
		this.#harness = harness;
	}

	/** Listens as a worker's `addEventListener` does. */
	addEventListener(type: string, listener: (event: Event) => void) {
		this.#listeners.push({ type, listener });
	}

	/** Takes a request and answers it, holds its answer or fails, as the harness says. */
	postMessage(message: ToLyrics) {
		if (this.terminated) return;
		const mode = this.#harness.lyricMode;
		if (message.type === 'init') {
			// Before the build's first request, which waits on the file: nothing is asked yet.
			if (mode === 'init') queueMicrotask(() => this.fail());
			return;
		}
		if (message.type === 'add') {
			this.slices++;
			this.tracks.push(...message.tracks);
			if (mode === 'failed') return this.#later(() => this.#say({ type: 'failed' }));
			if (mode === 'error') return this.#later(() => this.#emit('error', new Event('error')));
		} else if (message.type === 'finish') this.finished = true;
		else this.asks.push(message.ask);
		const answer = () => {
			if (this.terminated) return;
			const result = message.type === 'search' ? this.#harness.lyricWindow : undefined;
			this.#say({ type: 'done', id: message.id, result });
			if (message.type === 'add' && this.#harness.closeAfterLyricSlice) {
				this.#harness.closeAfterLyricSlice = false;
				this.#harness.closeInBuild();
			}
			const discard = this.#harness.discardAfterLyricSlice;
			if (message.type === 'add' && discard) {
				this.#harness.discardAfterLyricSlice = undefined;
				// A task later, while the build yields to the event loop between its slices.
				setTimeout(() => this.#harness.discardInBuild(discard));
			}
		};
		if (mode === 'hold') this.#held.push(answer);
		else this.#later(answer);
	}

	/** Says it failed, as a worker that threw does, unless it is ended. */
	fail() {
		if (!this.terminated) this.#say({ type: 'failed' });
	}

	/** Gives the answers held back. */
	release() {
		const held = this.#held;
		this.#held = [];
		for (const answer of held) answer();
	}

	/** Ends it: it says nothing more. */
	terminate() {
		this.terminated = true;
	}

	/** Runs `fn` a task later, unless ended by then. */
	#later(fn: () => void) {
		setTimeout(() => {
			if (!this.terminated) fn();
		});
	}

	/** Sends `message` to the listeners, as a worker's message. */
	#say(message: FromLyrics) {
		this.#emit('message', new MessageEvent('message', { data: message }));
	}

	/** Gives `event` to the listeners of `type`. */
	#emit(type: string, event: Event) {
		for (const each of this.#listeners) if (each.type === type) each.listener(event);
	}
}

// The harness counts the reads of lyrics, lyric plans and lyric answers, those on a freed file and
// those after a close in a build, the lyric plans made and freed, notes the lyrics read by ID and the
// answers made, and counts every use of the browser's AES, which each sealed or opened body makes.
/** The files let go of. */
const freed = new WeakSet<Catalog>();
const { lyrics, lyricPlan, lyricsByIds, lyricAnswer, lyricUnsearched, query } = Catalog.prototype;
/** Notes a read of `catalog`'s lyrics. */
function lyricRead(catalog: Catalog) {
	if (freed.has(catalog)) harness.freedCalls++;
	if (harness.closedInBuild) harness.readsAfterClose++;
}
Catalog.prototype.lyrics = function (after, n) {
	harness.lyricPages++;
	lyricRead(this);
	return lyrics.call(this, after, n);
};
Catalog.prototype.lyricPlan = function (user, library, name, params) {
	lyricRead(this);
	const plan = lyricPlan.call(this, user, library, name, params);
	harness.plansMade++;
	return plan;
};
const freePlan = LyricPlan.prototype.free;
LyricPlan.prototype.free = function () {
	harness.plansFreed++;
	freePlan.call(this);
};
Catalog.prototype.lyricsByIds = function (ids) {
	lyricRead(this);
	harness.bodyReads.push(ids);
	const page = lyricsByIds.call(this, ids);
	harness.bodiesRead();
	return page;
};
Catalog.prototype.lyricAnswer = function (plan, window, tracks, texts) {
	lyricRead(this);
	harness.answerCalls.push('lyricAnswer');
	return lyricAnswer.call(this, plan, window, tracks, texts);
};
Catalog.prototype.lyricUnsearched = function (plan, indexing) {
	lyricRead(this);
	harness.answerCalls.push('lyricUnsearched');
	return lyricUnsearched.call(this, plan, indexing);
};
Catalog.prototype.query = function (user, library, name, params) {
	harness.answerCalls.push('query');
	return query.call(this, user, library, name, params);
};
const noteFree = Catalog.prototype.free;
Catalog.prototype.free = function () {
	freed.add(this);
	noteFree.call(this);
};
const { encrypt } = SubtleCrypto.prototype;
SubtleCrypto.prototype.encrypt = function (...args: Parameters<typeof encrypt>) {
	harness.crypts++;
	return encrypt.apply(this, args);
};
