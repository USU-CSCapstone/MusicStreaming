// The search box, which the search keys focus: the top bar's on a wider window, the search page's
// on a phone, which has no top bar. Each `SearchBox` puts its field here while it is drawn.

import { goto } from '$app/navigation';
import { page } from '$app/state';
import { searchFrom } from '$lib/search-scope';
import { tick } from 'svelte';

const fields = new Set<HTMLInputElement>();

/** Keeps `field` as a search box the keys can focus, until the returned function lets it go. */
export function searchField(field: HTMLInputElement): () => void {
	fields.add(field);
	return () => fields.delete(field);
}

/** The box drawn on screen, if one is. */
const shownField = () => [...fields].find((field) => field.checkVisibility());

/**
 * Focuses the search box, with what it holds selected so typing replaces it; where none is drawn
 * (a phone away from search), goes to the search page, offering the container of the page it
 * leaves (`requirements/search.md` §5), and focuses its box.
 */
export async function focusSearch(): Promise<void> {
	let field = shownField();
	if (!field) {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- searchFrom resolves the search page's path
		await goto(searchFrom(page.route.id, page.params));
		await tick();
		field = shownField();
	}
	field?.focus();
	field?.select();
}
