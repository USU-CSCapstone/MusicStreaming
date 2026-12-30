// Recording recent searches (`requirements/search.md` §6). Results update on every keystroke,
// so a search is recorded only once it settles: when the user acts on one of its results,
// submits it, or leaves it after it has stood for `STAND_MS`. A search that found nothing still
// settles, so it can be offered again. Each query is recorded at most once while it is on
// screen, except to add the result acted on.

/** How long a query must stand before leaving it records it. */
export const STAND_MS = 2000;

/** A result the user acted on. Search returns tracks, albums, and artists. */
export type Selected = { type: 'track' | 'album' | 'artist'; id: string };

/** Records a search; `closing` when the page is closing. */
export type Record = (
	libraryId: string,
	query: string,
	selected: Selected | undefined,
	closing: boolean
) => void;

/**
 * A surface that shows its own searches over the one on screen, such as the search palette,
 * until it ends.
 */
export interface Overlay {
	/** `query` is on screen in the overlay, in library `libraryId`, as the user types it. */
	shown(libraryId: string, query: string): void;
	/** The user submitted the overlay's search, or acted on `selected` among its results. */
	settle(selected?: Selected): void;
	/**
	 * The overlay has closed, however it closed: its search is left, kept if it stood, and the
	 * search it covered is followed again from now. Once ended, it does nothing.
	 */
	end(): void;
	/**
	 * The overlay has closed onto a page that shows its search: the search goes on there as the
	 * same one, not yet kept, and the search it covered is let go. Once handed on, it does nothing.
	 */
	handOn(): void;
}

/**
 * Follows the one search on screen and records it once it settles. Showing an empty query
 * leaves the search shown before it, as moving off it does.
 */
export class SearchSettler {
	#record: Record;
	#now: () => number;
	#libraryId = '';
	#query = '';
	#since = 0;
	#recorded = false;
	/** The open overlay, and the search shown under it, which was left when it was covered. */
	#cover: { overlay: Overlay; libraryId: string; query: string } | null = null;

	constructor(record: Record, now = () => Date.now()) {
		this.#record = record;
		this.#now = now;
	}

	/**
	 * `query` is on screen in library `libraryId`, as the user types it. While an overlay is open,
	 * it is the search under it.
	 */
	shown(libraryId: string, query: string) {
		if (this.#cover) Object.assign(this.#cover, { libraryId, query });
		else this.#follow(libraryId, query);
	}

	/**
	 * The user submitted the search, or acted on `selected` among its results. While an overlay is
	 * open, the search under it was left when it was covered, and this does nothing.
	 */
	settle(selected?: Selected) {
		if (!this.#cover) this.#settle(selected);
	}

	/**
	 * The user is leaving the search, `closing` the page or not. While an overlay is open, this
	 * lets go of the search under it; closing the page leaves the overlay's search as well, since
	 * nothing else will.
	 */
	leave(closing = false) {
		if (!this.#cover) return this.#leave(closing);
		this.#cover.query = '';
		if (closing) this.#leave(true);
	}

	/**
	 * Opens an overlay, which the settler follows instead until it ends. The search shown now is
	 * left, kept if it stood. An overlay still open is ended first.
	 */
	over(): Overlay {
		this.#cover?.overlay.end();
		const ours = () => this.#cover?.overlay === overlay;
		const overlay: Overlay = {
			shown: (libraryId, query) => {
				if (ours()) this.#follow(libraryId, query);
			},
			settle: (selected) => {
				if (ours()) this.#settle(selected);
			},
			end: () => {
				if (!ours()) return;
				const { libraryId, query } = this.#cover!;
				this.#cover = null;
				this.#leave(false);
				this.#follow(libraryId, query);
			},
			handOn: () => {
				if (ours()) this.#cover = null;
			}
		};
		const covered = { libraryId: this.#libraryId, query: this.#query };
		this.#leave(false);
		this.#cover = { overlay, ...covered };
		return overlay;
	}

	#follow(libraryId: string, query: string) {
		const q = query.trim();
		if (libraryId === this.#libraryId && q === this.#query) return;
		// Emptying the box is leaving the search it held.
		if (!q) this.#leave(false);
		this.#libraryId = libraryId;
		this.#query = q;
		this.#since = this.#now();
		this.#recorded = false;
	}

	#settle(selected?: Selected) {
		if (!this.#query || (this.#recorded && !selected)) return;
		this.#recorded = true;
		this.#record(this.#libraryId, this.#query, selected, false);
	}

	#leave(closing: boolean) {
		const stood = this.#now() - this.#since >= STAND_MS;
		if (this.#query && !this.#recorded && stood) {
			this.#record(this.#libraryId, this.#query, undefined, closing);
		}
		// Coming back to the same words later is a new search.
		this.#query = '';
		this.#recorded = false;
	}
}
