// Appearance and view preferences. Per browser for now; they become account preferences
// that follow the person once the API has them (`requirements/users.md` §6.1).

import type { CollectionKind } from './collections/kinds';
import type { ColumnId } from './columns';
import { asBoolean, oneOf, stored } from './stored.svelte';

export type CollectionView = 'grid' | 'list';
/** What has a view of its own: each kind of collection, and the search results. */
export type ViewKey = CollectionKind | 'search';
/** A kind of song list, by the page it is on: all the songs, or an album's, artist's, playlist's, tag's or search's. */
export type SongList = 'all' | 'album' | 'artist' | 'playlist' | 'tag' | 'search';
/** What has columns of its own to choose: each kind of song list, and each kind of collection. */
export type ColumnsKey = `songs:${SongList}` | `collection:${CollectionKind}`;
export const THEMES = ['system', 'dark', 'light'] as const;
export type Theme = (typeof THEMES)[number];
export const ACCENTS = ['violet', 'cyan', 'rose', 'amber'] as const;
export type Accent = (typeof ACCENTS)[number];

/** The views stored by kind: those that are one of the two, and nothing for anything unreadable. */
function asViews(raw: unknown): Partial<Record<ViewKey, CollectionView>> | undefined {
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
	return Object.fromEntries(
		Object.entries(raw).filter(([, view]) => view === 'grid' || view === 'list')
	);
}

/** The columns stored by list: those that are lists of text, and nothing for anything unreadable. */
function asColumns(raw: unknown): Partial<Record<ColumnsKey, ColumnId[]>> | undefined {
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
	return Object.fromEntries(
		Object.entries(raw).filter(
			([, ids]) => Array.isArray(ids) && ids.every((id) => typeof id === 'string')
		)
	);
}

class Prefs {
	#views = stored<Partial<Record<ViewKey, CollectionView>>>('jewelcase.views', {}, asViews);
	#columns = stored<Partial<Record<ColumnsKey, ColumnId[]>>>('jewelcase.columns', {}, asColumns);
	#theme = stored<Theme>('jewelcase.theme', 'system', oneOf(THEMES));
	#accent = stored<Accent>('jewelcase.accent', 'violet', oneOf(ACCENTS));
	#ambient = stored('jewelcase.ambient', true, asBoolean);
	#reduceTransparency = stored('jewelcase.reduceTransparency', false, asBoolean);

	/** How `kind` is listed, as cards until chosen otherwise: each kind keeps its own. */
	viewOf(kind: ViewKey): CollectionView {
		return this.#views.value[kind] ?? 'grid';
	}

	setView(kind: ViewKey, view: CollectionView) {
		this.#views.value = { ...this.#views.value, [kind]: view };
	}

	/** The columns chosen for `list`, `undefined` until it has a choice: each list keeps its own. */
	columnsOf(list: ColumnsKey): readonly ColumnId[] | undefined {
		return this.#columns.value[list];
	}

	setColumns(list: ColumnsKey, columns: readonly ColumnId[]) {
		this.#columns.value = { ...this.#columns.value, [list]: [...columns] };
	}

	/** Whether the app follows the system's light or dark scheme, or is always one of them. */
	get theme(): Theme {
		return this.#theme.value;
	}

	set theme(v: Theme) {
		this.#theme.value = v;
	}

	get accent(): Accent {
		return this.#accent.value;
	}

	set accent(v: Accent) {
		this.#accent.value = v;
	}

	/** Whether the playing track's artwork tints the background. */
	get ambient(): boolean {
		return this.#ambient.value;
	}

	set ambient(v: boolean) {
		this.#ambient.value = v;
	}

	/** Whether surfaces are solid instead of translucent, for browsers without the media query. */
	get reduceTransparency(): boolean {
		return this.#reduceTransparency.value;
	}

	set reduceTransparency(v: boolean) {
		this.#reduceTransparency.value = v;
	}
}

export const prefs = new Prefs();
