// What the catalog worker and the page say to each other, and what tabs say to each other.
// The worker keeps the device's copy of the libraries current and answers queries of it; the
// page tells it what the realtime connection heard. Only the tab that owns the catalog has a
// worker (`client.svelte.ts`); the others reach it through `router.ts`.

import type { RealtimeServerMessage } from '$lib/api/types';
import type { Call } from '$lib/sync/mutation';
import type { Kind } from './kinds';

/**
 * The version of what tabs say to each other. Every message carries it, and a tab ignores a
 * message of another version, which an older or newer build of the app left open sends: its
 * owner is then no owner to this tab, and the other way round. The lock's name stays the same
 * across versions, so two builds never open the pool together. Raised by one whenever an ask
 * or a message between tabs is added or changes shape.
 */
export const PROTOCOL = 12;

/**
 * What a tab's player is doing with a stream from the server: `waiting` for it to load or buffer,
 * which the owner's downloads pause for (A11), `playing` it, or `none` (paused, stopped, or playing
 * the device's own copy).
 */
export type Streaming = 'waiting' | 'playing' | 'none';

/** What a pin can be on; a library's pin has the library's own ID. */
export type PinKind = 'track' | 'album' | 'artist' | 'playlist' | 'library';

/** The most IDs one `downloadStatus` ask may name; a page asks for more in several. */
export const STATUS_IDS = 200;

/**
 * An entity's download state: whether its own pin is there and not gone, the tracks its own view
 * counts (`total`), and of those how many the device should hold (`wanted`) and, of those, holds
 * whole (`done`), is fetching (`active`) or cannot play in this browser (`unplayable`). An ID the
 * library does not hold is all zeros.
 */
export type DownloadStatus = {
	id: string;
	pinned: boolean;
	total: number;
	wanted: number;
	done: number;
	active: number;
	unplayable: number;
};

/** A count of downloads and the bytes they hold. */
export type DownloadCount = { items: number; bytes: number };

/** A library's downloads in numbers, as the catalog's `summary` and the `downloadsSummary` ask give them. */
export type DownloadsSummary = {
	queued: DownloadCount;
	downloading: DownloadCount;
	done: DownloadCount;
	failed: DownloadCount;
	unplayable: DownloadCount;
	/** The tracks in any state that are wanted. */
	wanted: number;
	/** The wanted tracks that are done. */
	wantedDone: number;
	/** The wanted tracks this browser cannot play, which never become done. */
	wantedUnplayable: number;
	/** The art held. */
	art: DownloadCount;
};

/**
 * What the device holds for one pin: of the tracks it reaches that the device should hold, those
 * held whole or being fetched, and the bytes held of their files, a file paused part-way included.
 * A track under two pins counts in both; a `gone` pin holds nothing.
 */
export type PinUsage = { kind: PinKind; id: string; tracks: number; bytes: number; gone: boolean };

/** A pin whose entity is gone: its kind and the entity's ID. */
export type GonePin = { kind: PinKind; id: string };

/** What the owner's worker says of one library on the device. */
export type LibraryState = {
	/** The library has a file that can answer. */
	onDevice: boolean;
	/** The file is part-way through applying a catch-up, so online reads go to the server. */
	applying: boolean;
	/** The file's search index is built, so a search can be handed to it at once. */
	indexed: boolean;
	/**
	 * Its snapshot was not downloaded because the device has less room than it needs, both in bytes.
	 */
	noRoom?: { need: number; free: number };
	/** The library's downloads can be kept: its sidecar attached. */
	downloads: 'ok' | 'unavailable';
};

/**
 * Why the download queue is paused: the server refused or failed, the server cannot be reached,
 * the device has no room to write, or the next file would pass the user's budget for this device.
 */
export type PauseReason = 'server' | 'offline' | 'device' | 'budget';

/**
 * Why the download queue is paused, and for a pause for room found before a write (`budget` or
 * `device`), the bytes still to free for the next file or image, and those left under the limit
 * that stops it.
 */
export type Pause = { reason: PauseReason; need?: number; free?: number };

/**
 * How the downloads are going, as the engine last said: the files being fetched now, the wanted
 * ones done of the wanted in all, those this browser cannot play left out, and `bytes`, the
 * plaintext held so far of the file being fetched (not the bytes the downloads hold). `paused`
 * says why nothing is fetched, if that is so. `checking` says the owner is checking what it holds
 * at a start before the queue goes on (D68); no pause is said meanwhile. `holdsFile` says whether
 * the device holds at least one complete file, one kept for the grace after a library change and
 * one whose audio the server has replaced since included, which `done` does not count; absent, it
 * is not known.
 */
export type Progress = {
	active: number;
	done: number;
	total: number;
	bytes: number;
	paused?: Pause;
	checking?: boolean;
	holdsFile?: boolean;
};

/** What the owner tells every tab of the catalog, and every tab holds. */
export type CatalogState = {
	protocol: typeof PROTOCOL;
	/** The account the owner's files are for. */
	user: string;
	/** The owner's worker is open and answering; false once the owner is letting go. */
	serving: boolean;
	/**
	 * The owner's worker is inside one long call, a snapshot install or an index build, and answers
	 * nothing until it ends.
	 */
	heavy: boolean;
	libraries: Record<string, LibraryState>;
};

/** From the page. */
export type ToWorker =
	/**
	 * Loads the module and says where the API is and who is signed in; sent first. `lyricWorker` and
	 * `lyricModule` are where the lyric worker's script and the module it loads are.
	 */
	| {
			type: 'init';
			api: string;
			wasm: string;
			lyricWorker: string;
			lyricModule: string;
			user: string;
	  }
	/** Opens the files and pulls; answered with `started`. */
	| { type: 'start' }
	/** A message from the realtime connection. */
	| { type: 'message'; message: RealtimeServerMessage }
	/** Whether the device is working offline, when the worker makes no request; off until said. */
	| { type: 'offline'; value: boolean }
	/** The user's budget for this device's downloads, in bytes, or null for none; none until said. */
	| { type: 'budget'; value: number | null }
	/** What the tabs' players come to: `waiting` if any waits on a stream; `none` until said. */
	| { type: 'streaming'; value: Streaming }
	/** Closes the files and releases the pool to the next owner; answered with `paused`. */
	| { type: 'pause' }
	/** A request for the owner to answer, such as a query; answered with `answer` of `id`. */
	| ({ id: number } & Exclude<Ask, DownloadRequest>)
	/** A download request, which carries an `id` of its own (a pin's entity), so it is wrapped. */
	| { type: 'download'; id: number; request: DownloadRequest };

/** From the worker. */
export type FromWorker =
	/** Something went wrong that a person may need to know, such as a full disk. */
	| { type: 'error'; message: string; quota: boolean }
	/** The files are open, or could not be. */
	| {
			type: 'started';
			/**
			 * The libraries that had a database file at start, deleted or kept; absent if the start
			 * failed or there is no OPFS.
			 */
			found?: string[];
	  }
	/** What each library on the device stands at now, sent whenever it changes. */
	| { type: 'state'; libraries: Record<string, LibraryState> }
	/**
	 * The library's rows on the device changed, in these kinds: a catch-up was committed (what it
	 * changed) or a snapshot swapped in (everything).
	 */
	| { type: 'changed'; libraryId: string; kinds: readonly Kind[] }
	/**
	 * How the downloads are going, sent apart from `state`, whose every publish makes the readers of
	 * what is on the device run again; the sender spaces them out.
	 */
	| ({ type: 'progress' } & Progress)
	/**
	 * The library's downloads were written under another key than the account's, as after the server
	 * was restored from an older backup: they were deleted and are fetched again (D39).
	 */
	| { type: 'rekeyed'; libraryId: string }
	/**
	 * The library's downloads were deleted: its sidecar, and the pins they were for with it, was
	 * missing or damaged (D22).
	 */
	| { type: 'downloadsLost'; libraryId: string }
	/**
	 * Pins of the library's whose entity is gone with nothing to follow, as a deleted playlist, each
	 * said once: they keep nothing and are listed until removed.
	 */
	| { type: 'pinsGone'; libraryId: string; pins: GonePin[] }
	/** The worker is about to enter, or has left, a call that holds it for seconds. */
	| { type: 'heavy'; on: boolean }
	/** The pool is released. */
	| { type: 'paused' }
	/** The answer to the request of `id`: the JSON of a query, empty for a sign-out. */
	| { type: 'answer'; id: number; result?: string; error?: string };

/** What the owner's page asks its worker: a request from any tab, or whether it is busy. */
export type Ask =
	| Request
	/** Whether a snapshot is downloading, which a hand-over would throw away; answered 1 or empty. */
	| { type: 'busy' };

/** What a tab asks the catalog's owner. */
export type Request =
	/**
	 * Answers the API operation `name` for the library from its file on the device; `offline`
	 * waits for an apply under way rather than failing at once, and `slow` says the server is only
	 * slow, so a search starts no lyric index and moves no idle time. `user` is who the asking tab
	 * is signed in as; an owner started for someone else gives the catalog up instead of answering.
	 */
	| {
			type: 'query';
			library: string;
			name: string;
			params: object;
			offline?: boolean;
			slow?: boolean;
			user?: string;
	  }
	/**
	 * Builds the library's search index in the background, unless built; answered empty at once.
	 * `user` is as a query's: an owner started for someone else builds nothing.
	 */
	| { type: 'prepareIndex'; library: string; user?: string }
	/**
	 * Makes a mutation's writes to the library's file that it does not hold, after any apply under
	 * way (`$lib/sync`); answered empty, also where the library is not on the device. With
	 * `answered`, the server has the mutation: none is made, and those the file holds are made again
	 * through every rebase until the account feed brings them. `user` is as a query's: an owner
	 * started for someone else makes nothing.
	 */
	| { type: 'mutate'; library: string; calls: Call[]; answered?: boolean; user?: string }
	/**
	 * Takes back the device's own writes to the library's file and makes those the log holds again;
	 * answered empty once done. `user` is as a query's.
	 */
	| { type: 'rebase'; library: string; user?: string }
	/**
	 * The server answered a write to the playlist with it at `version`: the library is rebased if
	 * the device made the write over the server's own rows of it; answered empty once done. `user`
	 * is as a query's.
	 */
	| { type: 'confirmed'; library: string; playlistId: string; version: number; user?: string }
	| DownloadRequest
	/**
	 * Deletes every file on the device, or with `keep` every file but the downloads' sidecars,
	 * which are left whole and unopened.
	 */
	| { type: 'signOut'; keep: boolean };

/** What a tab of the app asks of the device's downloads of a library: `user` is as a query's. */
export type DownloadRequest =
	/**
	 * Pins the entity `id` of `kind` (a library's own ID for `library`) or removes the pin; answered
	 * empty once the pin row is written or removed, while the sweep it asks for runs on.
	 */
	| {
			type: 'pin' | 'unpin';
			library: string;
			kind: PinKind;
			id: string;
			user?: string;
	  }
	/** The downloads in numbers; answered with the JSON of the sidecar's summary. */
	| { type: 'downloadsSummary'; library: string; user?: string }
	/**
	 * The download state of each of `ids` of `kind`, at most `STATUS_IDS` of them: answered with the
	 * JSON of one `DownloadStatus` per ID, in the order asked.
	 */
	| { type: 'downloadStatus'; library: string; kind: PinKind; ids: string[]; user?: string }
	/** What the device holds for each of the library's pins: answered with the JSON of `PinUsage[]`. */
	| { type: 'downloadsUsage'; library: string; user?: string }
	/**
	 * Whether the device holds the whole file of `track`: answered with the JSON of `{ etag }`, or of
	 * null.
	 */
	| { type: 'local'; library: string; track: string; user?: string }
	/**
	 * The lyrics and waveform the device holds for `track`, opened: answered with the JSON of
	 * `{ lyrics, waveform }`, or of null where it holds none or no key opens them.
	 */
	| { type: 'extras'; library: string; track: string; user?: string }
	/**
	 * Has the file of `track` with `etag` fetched anew, and removed from the device, as one that would
	 * not play: with `decode` it would not decode, and a second failure of the same file marks the
	 * track unplayable. Answered with the JSON of `repaired`, `unplayable`, or `stale` (the track
	 * is no longer held with that ETag, and nothing was done).
	 */
	| {
			type: 'repair';
			library: string;
			track: string;
			etag: string;
			decode: boolean;
			user?: string;
	  };

/** Each of a union's members without its `user`, which the client adds to what it asks. */
export type WithoutUser<T> = T extends unknown ? Omit<T, 'user'> : never;
