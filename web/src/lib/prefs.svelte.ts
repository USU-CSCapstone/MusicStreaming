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

class Prefs {
	#views = stored<Partial<Record<ViewKey, CollectionView>>>('jewelcase.views', {}, asViews);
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
}

export const prefs = new Prefs();
