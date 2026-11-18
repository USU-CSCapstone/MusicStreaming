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
		// instead (`requirements/search.md` §5). Every section but lyrics, until the page shows
		// them.
		const types = 'tracks,albums,artists,playlists,tags';
		const results = await search(fetch, lib, q, { types, sectionLimit: 12, ...narrowed });
		return { tab, results, section: null };
	};

	// The container the search was started from, offered or kept to, by its name, read as the
	// search goes out, not before. One gone, or out of the caller's reach, is no longer offered,
	// and a search kept to it is everywhere, as though it had never been: whatever the kept search
	// met there, a device refuses it too (`requirements/search.md` §5).
	const from = params.get(FROM_PARAM);
	const asked = from && kindOf(from) && params.get(WITHIN_PARAM) === from ? from : null;
	const [named, searched] = await Promise.allSettled([
		from ? readContainer(fetch, lib, from) : null,
		find(asked)
	]);
	// Kept to it, a search fails as its container's read does. Only offered, one that cannot be
	// read is not offered, and the search stands as it is.
	if (asked && named.status === 'rejected') throw named.reason;
	const container = named.status === 'fulfilled' ? named.value : null;
	if (asked && (container === null || outOfReach(searched))) {
		return { lib, q, container, within: false, since, ...(await find(null)) };
	}
	if (searched.status === 'rejected') throw searched.reason;
	return { lib, q, container, within: asked !== null, since, ...searched.value };
};

/** Whether `searched` is a search refused for the container it was kept to, gone or out of reach. */
function outOfReach(searched: PromiseSettledResult<unknown>): boolean {
	if (searched.status !== 'rejected') return false;
	return searched.reason instanceof ApiError && searched.reason.status === 404;
}
