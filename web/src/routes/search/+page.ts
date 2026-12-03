import { ApiError, search, searchSection } from '$lib/api/client';
import { catalog } from '$lib/catalog/client.svelte';
import { requireLibrary } from '$lib/library';
import { FROM_PARAM, HELD, WITHIN_PARAM, kindOf, readContainer } from '$lib/search-scope';
import { readTab } from '$lib/search-tabs';
import { readSort } from '$lib/sort-url';
import { FIELDS, serverSort } from '$lib/sorting';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, parent, url }) => {
	const lib = await requireLibrary(parent);
	// Taken before reading, so the page can tell a change announced while it loads.
	const since = catalog.changes;
	const params = url.searchParams;
	const q = params.get('q') ?? '';
	const read = readTab(params);
	if (!q.trim()) {
		return {
			lib,
			q,
			tab: read,
			container: null,
			within: false,
			since,
			results: null,
			section: null
		};
	}

	/** The search on its tab, or on All, kept to the container `within` names, if one. */
	const find = async (within: string | null) => {
		// Kept to a container, a tab of what it cannot hold is All.
		const kind = within && kindOf(within);
		const tab = read && (!kind || HELD[kind].includes(read.type)) ? read : null;
		const narrowed = within ? { within } : {};
		// A tab is every match of its type, a page at a time, in the search's ranking; the Songs
		// tab's may be sorted instead, by the server, which holds them all, and a tags tab is one
		// type of tag (`requirements/search.md` §4).
		if (tab) {
			const query = {
				...(tab.type === 'tracks'
					? (serverSort(readSort(params, FIELDS)) ?? {})
					: { tagType: tab.tagType }),
				...narrowed
			};
			const first = await searchSection(fetch, lib, tab.type, q, query);
			return { tab, results: null, section: { query, first } };
		}
		// All shows each section's best. Search is not filtered by tag: tags are found by name
		// instead (`requirements/search.md` §5).
		const results = await search(fetch, lib, q, { sectionLimit: 12, ...narrowed });
		return { tab, results, section: null };
	};

	// The container the search was started from, offered or kept to, by its name; one gone, or
	// out of the caller's reach, is no longer offered (`requirements/search.md` §5). Kept to it,
	// the search goes out as it is read, not after: the server finds it out of reach as well.
	const from = params.get(FROM_PARAM);
	const asked = from && kindOf(from) && params.get(WITHIN_PARAM) === from ? from : null;
	const [container, kept] = await Promise.all([
		from ? readContainer(fetch, lib, from) : null,
		asked ? find(asked).catch(gone) : null
	]);
	// Gone, the search is everywhere, as though it had never been kept to it.
	const within = container !== null && kept !== null;
	const found = within ? kept : await find(null);
	return { lib, q, container, within, since, ...found };
};

/** Null where `error` is the container a search was kept to found gone or out of reach. */
function gone(error: unknown): null {
	if (error instanceof ApiError && error.status === 404) return null;
	throw error;
}
