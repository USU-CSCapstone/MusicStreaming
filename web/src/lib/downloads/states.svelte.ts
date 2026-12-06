// What the device holds of each entity on screen, in one vocabulary wherever the entity appears:
// asked of the catalog's owner for the IDs shown only, one ask at a time, and asked again when the
// library's downloads, or what its totals count, change, so the cost follows the rows on screen,
// never the library.

import { catalog } from '$lib/catalog/client.svelte';
import { STATUS_IDS, type DownloadStatus, type PinKind } from '$lib/catalog/protocol';
import type { Kind } from '$lib/catalog/kinds';
import { RELOAD_MS } from '$lib/live.svelte';
import { downloadsEnabled } from './flag';

/** What an entity's download state is called wherever it is shown. */
export type DownloadWord = 'downloaded' | 'partial' | 'downloading' | 'queued' | 'none';

/**
 * The word for `status`: `none` with nothing wanted and no pin; `queued` for a pin whose tracks
 * are not yet all worked out (D54), unless it has none to keep (every track hidden, an empty
 * playlist), which is `downloaded`; `partial` when the device should hold some of an unpinned
 * entity's tracks and not all; otherwise by progress, `downloading` while a file is being fetched,
 * `queued` while any is still to fetch, and `downloaded` once each is held or found unplayable,
 * which the status counts apart for saying so.
 */
export function downloadWord(status: DownloadStatus): DownloadWord {
	if (status.wanted === 0)
		return status.pinned ? (status.total === 0 ? 'downloaded' : 'queued') : 'none';
	if (status.wanted < status.total) return status.pinned ? 'queued' : 'partial';
	if (status.active > 0) return 'downloading';
	return status.done + status.unplayable < status.wanted ? 'queued' : 'downloaded';
}

/** The changes after which an entity's status may differ: its downloads, and what it counts. */
const DEPENDS: readonly Kind[] = ['downloads', 'hidden', 'tracks', 'playlists'];

/** The most artists one ask names, so no single ask holds the owner's worker long. */
export const ARTIST_IDS = 20;

/**
 * The least time between two refreshes a change asks for, a download running or not: the engine says
 * none is running between two files, so a running download cannot be told apart from changes.
 */
export const FLOOR_MS = 3000;

/** The download states of the entities of one kind in one library that some part of a page shows. */
export class DownloadStates {
	#kind: PinKind;
	#library: string;
	/** Each ID shown, with how many callers show it. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, not state to render
	#shown = new Map<string, number>();
	/**
	 * The answers, by ID, for the IDs shown. A record, not a `SvelteMap`, so a row reading an ID
	 * with no answer follows that ID alone: a map's `get` of a missing key follows every change to
	 * the map, and every loaded row would run again on each answer.
	 */
	#known = $state<Record<string, DownloadStatus>>({});
	/** The IDs shown and not yet asked for. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, not state to render
	#due = new Set<string>();
	/** An ask is in flight; what comes due meanwhile waits for it. */
	#asking = false;
	/** Every ID shown is to be asked for again. */
	#stale = false;
	/** A refresh is in flight: an ID shown meanwhile is asked for after it, its answer held or not. */
	#refreshing = false;
	/** When the last refresh of every ID shown began, in epoch milliseconds. */
	#refreshed = 0;
	/** The refresh waiting for a burst of changes to gather. */
	#timer: ReturnType<typeof setTimeout> | undefined;
	/** Stops following the library's changes; set while any ID is shown, and for `RELOAD_MS` after. */
	#unfollow: (() => void) | null = null;
	/** Waits out `RELOAD_MS` of nothing shown, so a reorder that lets every row go and shows them again keeps its answers. */
	#idle: ReturnType<typeof setTimeout> | undefined;

	constructor(kind: PinKind, library: string) {
		this.#kind = kind;
		this.#library = library;
	}

	/** The state of `id`, or undefined while it is not known; reading it in an effect follows it. */
	get(id: string): DownloadStatus | undefined {
		return this.#known[id];
	}

	/**
	 * Shows `ids` until the returned function is called: those not already shown are asked for
	 * together with what else is shown in the same task, and every ID shown is asked for again
	 * when the library's downloads change. An ID several callers show stays until each lets it go.
	 */
	show(ids: Iterable<string>): () => void {
		const shown = [...ids];
		clearTimeout(this.#idle);
		if (!this.#unfollow && shown.length > 0) this.#follow();
		for (const id of shown) {
			const count = this.#shown.get(id) ?? 0;
			this.#shown.set(id, count + 1);
			if (count === 0 && (this.#refreshing || !(id in this.#known))) this.#due.add(id);
		}
		queueMicrotask(() => void this.#next());
		let shownStill = true;
		return () => {
			if (!shownStill) return;
			shownStill = false;
			for (const id of shown) this.#hide(id);
			if (this.#shown.size === 0) this.#idle = setTimeout(() => this.#leave(), RELOAD_MS);
		};
	}

	/** Stops following the library and drops every answer, as nothing has been shown for a while. */
	#leave() {
		this.#unfollow?.();
		this.#unfollow = null;
		this.#known = {};
	}

	/**
	 * Lets one caller's showing of `id` go. Its answer is kept, for the same ID shown again a
	 * moment later (a sort, a reorder or a re-render), until the next refresh, which drops the
	 * answers of IDs not shown, or until nothing has been shown for `RELOAD_MS`, which drops all.
	 */
	#hide(id: string) {
		const count = this.#shown.get(id);
		if (count === undefined) return;
		if (count > 1) return void this.#shown.set(id, count - 1);
		this.#shown.delete(id);
		this.#due.delete(id);
	}

	/**
	 * Asks again for every ID shown after a change to the library's downloads or to what its totals
	 * count: once for a burst, `RELOAD_MS` after its first change, and no sooner than `FLOOR_MS`
	 * after the last refresh began.
	 */
	#follow() {
		this.#unfollow = catalog.onChanged((library, kinds) => {
			if (library !== this.#library || !kinds.some((kind) => DEPENDS.includes(kind))) return;
			if (this.#timer !== undefined) return;
			this.#refresh(Math.max(RELOAD_MS, this.#refreshed + FLOOR_MS - Date.now()));
		});
	}

	/**
	 * Asks again for every ID shown within `RELOAD_MS`, whatever a refresh already waits for: this
	 * tab's own pin or unpin is shown at once, a download running or not.
	 */
	soon() {
		if (this.#shown.size === 0) return;
		clearTimeout(this.#timer);
		this.#refresh(RELOAD_MS);
	}

	/** Asks again for every ID shown once `wait` milliseconds have passed. */
	#refresh(wait: number) {
		this.#timer = setTimeout(() => {
			this.#timer = undefined;
			this.#stale = true;
			void this.#next();
		}, wait);
	}

	/**
	 * Makes the next ask, unless one is in flight, which makes it on ending: every ID shown if a
	 * refresh is due, else the IDs shown since the last.
	 */
	async #next() {
		if (this.#asking) return;
		const refresh = this.#stale;
		const ids = refresh ? [...this.#shown.keys()] : [...this.#due];
		if (refresh) {
			this.#stale = false;
			this.#refreshed = Date.now();
		}
		this.#due.clear();
		if (ids.length > 0) {
			this.#asking = true;
			this.#refreshing = refresh;
			await this.#ask(ids);
			this.#asking = false;
			this.#refreshing = false;
		}
		// A refresh leaves no answer it did not renew: those of IDs not shown at its end go.
		if (refresh)
			for (const id of Object.keys(this.#known)) if (!this.#shown.has(id)) delete this.#known[id];
		if (ids.length > 0) void this.#next();
	}

	/**
	 * Asks the owner for `ids`, `STATUS_IDS` at a time (`ARTIST_IDS` for artists), each ask answered
	 * before the next, and keeps each answer for an ID still shown. Asks nothing while the downloads
	 * are off in this browser. An ask that fails, as with no owner to answer, leaves its IDs as they
	 * were, for the next change to ask again.
	 */
	async #ask(ids: string[]) {
		if (!downloadsEnabled()) return;
		const size = this.#kind === 'artist' ? ARTIST_IDS : STATUS_IDS;
		for (let i = 0; i < ids.length; i += size) {
			// What the page let go while an earlier part was asked for is not asked for at all.
			const part = ids.slice(i, i + size).filter((id) => this.#shown.has(id));
			if (part.length === 0) continue;
			try {
				const answer = await catalog.download({
					type: 'downloadStatus',
					library: this.#library,
					kind: this.#kind,
					ids: part
				});
				for (const status of JSON.parse(answer) as DownloadStatus[])
					if (this.#shown.has(status.id)) this.#known[status.id] = status;
			} catch {
				// Nothing to tell the user: the states stay as they were until the next change.
			}
		}
	}
}

/** The one store of each kind and library, shared by every part of a page that shows them. */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- the stores, not state to render
const stores = new Map<string, DownloadStates>();

/** The download states of the entities of `kind` in `library`. */
export function states(kind: PinKind, library: string): DownloadStates {
	const key = `${kind}:${library}`;
	let store = stores.get(key);
	if (!store) stores.set(key, (store = new DownloadStates(kind, library)));
	return store;
}

/** Has every store showing something ask again soon: after this tab's own pin or unpin. */
export function acted() {
	for (const store of stores.values()) store.soon();
}
