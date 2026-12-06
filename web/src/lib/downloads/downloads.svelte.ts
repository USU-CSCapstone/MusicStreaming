// The page's side of the downloads: asks the one tab that owns the catalog, whichever tab this is,
// to pin, unpin and report what the device holds, and shows how the downloads are going. Nothing
// is kept here: each call is one request and its answer, and the states of the entities on screen
// are kept by `states.svelte.ts`.

import type { Lyrics, Waveform } from '$lib/api/types';
import { catalog } from '$lib/catalog/client.svelte';
import type { PinKind, PinUsage, Streaming } from '$lib/catalog/protocol';
import { toast } from '$lib/toast.svelte';

import { acted } from './states.svelte';

/** A count of downloads and the bytes they hold. */
type Count = { items: number; bytes: number };

/** A library's downloads in numbers. */
export type Summary = {
	queued: Count;
	downloading: Count;
	done: Count;
	failed: Count;
	unplayable: Count;
	/** The tracks in any state that are wanted. */
	wanted: number;
	/** The wanted tracks that are done. */
	wantedDone: number;
	/** The wanted tracks this browser cannot play, which never become done. */
	wantedUnplayable: number;
	/** The art held. */
	art: Count;
};

/** What happened to a track's file that would not play. */
export type Repair = 'repaired' | 'unplayable' | 'stale';

/** Whether this page has asked the browser to keep the device's storage. */
let persisting = false;

/**
 * Pins the entity `id` of `kind` in `library`; resolves once the pin is recorded, before it is
 * worked out. The first pin of the page, inside the click that asks for it, also asks the browser
 * not to evict the downloads when space runs low, without waiting for its answer. The states shown
 * are then asked for again at once, a download running or not.
 */
export const pin = (kind: PinKind, library: string, id: string) => {
	if (!persisting) {
		persisting = true;
		void navigator.storage?.persist?.().catch(() => {});
	}
	return catalog.download({ type: 'pin', library, kind, id }).then(acted);
};

/** Removes the pin on the entity `id` of `kind` in `library`; the states shown follow at once. */
export const unpin = (kind: PinKind, library: string, id: string) =>
	catalog.download({ type: 'unpin', library, kind, id }).then(acted);

/** `library`'s downloads in numbers. */
export const summary = async (library: string) =>
	JSON.parse(await catalog.download({ type: 'downloadsSummary', library })) as Summary;

/**
 * What the device holds for each of `library`'s pins. It reads every pin and the rows each reaches,
 * so it is asked when the downloads are shown, not on every change.
 */
export const usage = async (library: string) =>
	JSON.parse(await catalog.download({ type: 'downloadsUsage', library })) as PinUsage[];

/**
 * Whether the owner said the device holds no complete file, so it is asked for none; not while
 * the owner has not said.
 */
const holdsNothing = () => catalog.progress?.holdsFile === false;

/** The ETag of the whole file the device holds for `track`, or null if it holds none. */
export const local = async (library: string, track: string) => {
	if (holdsNothing()) return null;
	return JSON.parse(await catalog.download({ type: 'local', library, track })) as {
		etag: string;
	} | null;
};

/**
 * As `local`, for a track the server lost, which has no stream to play instead: while no owner
 * serves, it waits a while for one if the device keeps `library`.
 */
export const lostLocal = async (library: string, track: string) =>
	(await catalog.waitForDevice(library)) ? local(library, track) : null;

/** The lyrics and waveform the device holds for `track`, opened, or null where it holds none. */
export const extras = async (library: string, track: string) => {
	if (holdsNothing()) return null;
	return JSON.parse(await catalog.download({ type: 'extras', library, track })) as {
		lyrics: Lyrics;
		waveform: Waveform | null;
	} | null;
};

/**
 * Has `track`'s file of `etag` deleted and fetched anew, as it would not play; `decode` says it would
 * not decode, and the same file failing twice makes the track unplayable. `stale` where the device no
 * longer holds that file.
 */
export const repair = async (library: string, track: string, etag: string, decode: boolean) =>
	JSON.parse(await catalog.download({ type: 'repair', library, track, etag, decode })) as Repair;

/**
 * Tells the catalog's owner what this tab's player is doing with a stream: the downloads pause
 * while any tab's waits on one (A11).
 */
export const streaming = (value: Streaming) => catalog.setStreaming(value);

/** How the downloads are going, as the owner last said; `value` is null while it has not said. */
export const progress = {
	get value() {
		return catalog.progress;
	}
};

/**
 * Tells the user that a library's downloads could not be read under the account's key, as after the
 * server was restored from an older backup, and are being fetched again; once for each library.
 */
export const rekeyed = () =>
	toast('Downloads of a music library could no longer be read and are being downloaded again.');

/**
 * Tells the user that a library's downloads were removed because the record of what to keep was
 * lost or damaged on this device, so they must be chosen again; once for each library.
 */
export const downloadsLost = () =>
	toast('Downloads of a music library were lost on this device: download them again to keep them.');

/** What a pin of each kind is on, as the user names it. */
const NOUNS: Record<string, string> = {
	track: 'song',
	album: 'album',
	artist: 'artist',
	playlist: 'playlist',
	library: 'music library'
};

/**
 * Tells the user of `pins` whose entity is gone, as a deleted playlist, in one toast, as a toast
 * shows one at a time: it keeps nothing on the device now. The owner says each once.
 */
export const pinsGone = (pins: { kind: string }[]) => {
	toast(
		pins.length === 1
			? `A downloaded ${NOUNS[pins[0].kind] ?? 'item'} is gone, so nothing of it is kept on this device.`
			: `${pins.length} downloads are gone, so nothing of them is kept on this device.`
	);
};
