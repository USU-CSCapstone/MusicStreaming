// A collection page's load: its first rows in the URL's sort and filter, and the list that grows
// from them.

import type { Query } from '$lib/api/client';
import type { Page } from '$lib/api/types';
import { catalog } from '$lib/catalog/client.svelte';
import { filterQuery, readFilter, type TagFilter } from '$lib/filters';
import { requireLibrary } from '$lib/library';
import { Paged } from '$lib/paged.svelte';
import { type CollectionKind, type CollectionSort, collectionOf } from './kinds';
import { readCollectionSort } from './sort';

export type CollectionData = {
	lib: string;
	/** `catalog.changes` as it was before `first` was read. */
	since: number;
	kind: CollectionKind;
	sort: CollectionSort;
	filter: TagFilter;
	/** What every read of the list asks the API, `first`'s and the ones after it. */
	query: Query;
	first: Page<unknown>;
};

/**
 * Loads `kind`'s first rows sorted and filtered as `event.url` says; `fixed` is what a page adds
 * to every read, such as a tag page's type. A new sort or filter loads again.
 */
export async function loadCollection(
	kind: CollectionKind,
	event: { fetch: typeof fetch; parent: () => Promise<App.PageData>; url: URL },
	fixed: Query = {}
): Promise<CollectionData> {
	const spec = collectionOf(kind);
	const lib = await requireLibrary(event.parent);
	// Taken before reading, so the page can tell a change announced while it loads.
	const since = catalog.changes;
	const sort = readCollectionSort(event.url.searchParams, spec);
	const filter = spec.filters ? readFilter(event.url.searchParams) : { all: [], any: [] };
	const query = { sort: sort.key, order: sort.order, ...filterQuery(filter), ...fixed };
	return { lib, since, kind, sort, filter, query, first: await spec.list(event.fetch, lib, query) };
}

/** The list `data` starts, which reads on as it is scrolled and again when the library changes. */
export function pagedCollection(data: CollectionData): Paged<unknown> {
	const spec = collectionOf(data.kind);
	return new Paged(
		data.first,
		(cursor, limit) => spec.list(fetch, data.lib, { ...data.query, cursor, limit }),
		data.lib,
		spec.depends,
		data.since
	);
}
