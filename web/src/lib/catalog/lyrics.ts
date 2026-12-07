// The catalog worker's side of a library's lyric worker (`lyrics-worker.ts`, `design/web.md`,
// Downloads): starts it, feeds it, asks it and ends it. The lyric worker holds one library's
// lyric index in a WebAssembly instance of its own, so ending it gives all of the index's memory
// back, and a build that cannot grow takes down that instance alone. What the two say to each
// other is here too, which the lyric worker imports as types alone.

import type { Clock } from './router';

/** How long a lyric index stays once built and unused: then its worker is ended. */
export const LYRICS_IDLE_MS = 5 * 60 * 1000;

/** What a library's lyric index stands at on this device. */
export type LyricState = 'none' | 'building' | 'ready' | 'failed';

/**
 * A search of a lyric index, in the types `LyricSearch.search` takes, as `lyricPlan` gives them:
 * `exclude` and `include` are sorted ascending, and their buffers are handed over, not copied.
 */
export type LyricAsk = {
	q: string;
	exclude: BigInt64Array;
	include: BigInt64Array | undefined;
	phrase: boolean;
	after: string | undefined;
	limit: number;
};

/** What the catalog worker tells a lyric worker. */
export type ToLyrics =
	/** Loads the lyric module from `module`; sent first, and answered only by a failure. */
	| { type: 'init'; module: string }
	/** Adds each of `tracks` (decimal IDs) with its lyrics, the API's `Lyrics` JSON, one for one. */
	| { type: 'add'; id: number; tracks: string[]; lyrics: string[] }
	/** Builds the index of the tracks added. */
	| { type: 'finish'; id: number }
	/** Step one of a search: answered with the window's JSON. */
	| { type: 'search'; id: number; ask: LyricAsk };

/** What a lyric worker answers. */
export type FromLyrics =
	/** Request `id` is done, with the window's JSON for a search. */
	| { type: 'done'; id: number; result?: string }
	/** Something threw: the worker is of no more use. It never says what, which could quote a lyric. */
	| { type: 'failed' };

/** What a lyric worker is to the catalog worker: a `Worker`, or a test's fake of one. */
export type LyricPort = {
	postMessage(message: ToLyrics, transfer?: Transferable[]): void;
	addEventListener(
		type: 'message' | 'error' | 'messageerror',
		listener: (event: Event) => void
	): void;
	terminate(): void;
};

/** The worker failed or was ended before it answered. */
export class LyricsEnded extends Error {
	constructor() {
		super('the lyric index of this library is not on this device');
	}
}

/** What a lyric worker is started with. */
export type LyricStart = {
	/** Starts the worker. */
	start: () => LyricPort;
	/** Where the lyric module is. */
	module: string;
	/** The timers of its idle time. */
	clock: Clock;
	/** Told once if the worker fails, whatever it was doing; it is ended by then. */
	failed: () => void;
	/** Told once its idle time is out; it is ended by then. */
	idle: () => void;
};

/**
 * One library's lyric worker, from its start to its end. Each request is answered in turn, and
 * every request still waiting rejects once it fails or is ended. Once its index is built
 * ([`ready`](#ready)) it ends itself `LYRICS_IDLE_MS` after that or after its last search that
 * was not a slow one, whichever is later.
 */
export class LyricWorker {
	/** The worker. */
	#port: LyricPort;
	/** What it was started with. */
	#start: LyricStart;
	/** Cancels the idle timer, once it runs. */
	#cancel?: () => void;
	/** The requests waiting for their answers, by ID. */
	#waiting = new Map<
		number,
		{ resolve: (result?: string) => void; reject: (error: Error) => void }
	>();
	/** The last request's ID. */
	#next = 0;
	/** Whether it was ended. */
	#ended = false;

	/** Starts a lyric worker as `start` says and has it load the lyric module. */
	constructor(start: LyricStart) {
		this.#start = start;
		this.#port = start.start();
		this.#port.addEventListener('message', (event) => {
			const data = (event as MessageEvent<FromLyrics>).data;
			if (data.type === 'failed') return this.#fail();
			const waiting = this.#waiting.get(data.id);
			this.#waiting.delete(data.id);
			waiting?.resolve(data.result);
		});
		this.#port.addEventListener('error', (event) => {
			// Not passed on to the catalog worker's own global, where the page takes it for a failure of the catalog.
			event.preventDefault();
			this.#fail();
		});
		this.#port.addEventListener('messageerror', () => this.#fail());
		this.#port.postMessage({ type: 'init', module: start.module });
	}

	/** Adds `tracks` with their `lyrics`, the API's `Lyrics` JSON, one for one. */
	async add(tracks: string[], lyrics: string[]) {
		await this.#ask((id) => ({ type: 'add', id, tracks, lyrics }));
	}

	/** Builds the index of the tracks added. */
	async finish() {
		await this.#ask((id) => ({ type: 'finish', id }));
	}

	/** Starts the idle time, the index built. */
	ready() {
		this.#rest();
	}

	/**
	 * Step one of a search, as `LyricSearch.search` answers it: the window's JSON. Starts the idle
	 * time again, unless the search is `slow`, asked for a server that is only slow.
	 */
	async search(ask: LyricAsk, slow = false) {
		if (!slow) this.#rest();
		const transfer = [ask.exclude.buffer, ...(ask.include ? [ask.include.buffer] : [])];
		return (await this.#ask((id) => ({ type: 'search', id, ask }), transfer)) as string;
	}

	/** Ends the worker, giving its memory back; the requests waiting reject. */
	end() {
		if (this.#ended) return;
		this.#ended = true;
		this.#cancel?.();
		this.#port.terminate();
		for (const { reject } of this.#waiting.values()) reject(new LyricsEnded());
		this.#waiting.clear();
	}

	/** Sends the request `message` makes of a new ID, and resolves with its answer. */
	#ask(message: (id: number) => ToLyrics, transfer: Transferable[] = []) {
		if (this.#ended) return Promise.reject(new LyricsEnded());
		const id = ++this.#next;
		return new Promise<string | undefined>((resolve, reject) => {
			this.#waiting.set(id, { resolve, reject });
			this.#port.postMessage(message(id), transfer);
		});
	}

	/** Starts the idle time again from now. */
	#rest() {
		if (this.#ended) return;
		this.#cancel?.();
		this.#cancel = this.#start.clock.after(LYRICS_IDLE_MS, () => {
			this.end();
			this.#start.idle();
		});
	}

	/** Ends the worker for a failure, and says so once. */
	#fail() {
		if (this.#ended) return;
		this.end();
		this.#start.failed();
	}
}
