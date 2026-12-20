// Appearance and view preferences. Per browser for now; they become account preferences
// that follow the person once the API has them (`requirements/users.md` §6.1).

import type { CollectionKind } from './collections/kinds';
import { stored } from './stored.svelte';

export type CollectionView = 'grid' | 'list';
/** What has a view of its own: each kind of collection, and the search results. */
export type ViewKey = CollectionKind | 'search';
export const THEMES = ['system', 'dark', 'light'] as const;
export type Theme = (typeof THEMES)[number];
export const ACCENTS = ['violet', 'cyan', 'rose', 'amber'] as const;
export type Accent = (typeof ACCENTS)[number];

/** A parser for `stored` that accepts only the listed strings. */
function oneOf<T extends string>(options: readonly T[]) {
	return (raw: unknown): T | undefined => options.find((option) => option === raw);
}

/** The views stored by kind: those that are one of the two, and nothing for anything unreadable. */
function asViews(raw: unknown): Partial<Record<ViewKey, CollectionView>> | undefined {
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
	return Object.fromEntries(
		Object.entries(raw).filter(([, view]) => view === 'grid' || view === 'list')
	);
}

const asBoolean = (raw: unknown) => (typeof raw === 'boolean' ? raw : undefined);

/** The tag types stored as hidden: a list of keys, or nothing for anything unreadable. */
const asKeys = (raw: unknown) =>
	Array.isArray(raw) ? raw.filter((key) => typeof key === 'string') : undefined;

class Prefs {
	#views = stored<Partial<Record<ViewKey, CollectionView>>>('jewelcase.views', {}, asViews);
	/**
	 * The tag types not shown as columns in song lists. Kept as the hidden ones, so a type the
	 * library gains, a plugin's among them, shows until it is hidden.
	 */
	#hiddenTagColumns = stored<string[]>('jewelcase.hiddenTagColumns', [], asKeys);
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

	/** Whether song lists show tag type `key` as a column. */
	showsTagColumn(key: string): boolean {
		return !this.#hiddenTagColumns.value.includes(key);
	}

	/** Shows tag type `key` as a column in song lists, or hides it. */
	showTagColumn(key: string, shown: boolean) {
		const others = this.#hiddenTagColumns.value.filter((hidden) => hidden !== key);
		this.#hiddenTagColumns.value = shown ? others : [...others, key];
	}
}

export const prefs = new Prefs();
