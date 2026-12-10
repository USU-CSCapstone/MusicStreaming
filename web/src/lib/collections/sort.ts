// A collection's sort lives in its URL, `?sort=dateAdded&order=desc`, in the API's names, so a
// reload or Back returns to the list as it was sorted. The sort a collection starts with leaves
// no parameter.

import { readSortParams, showSortParams, writeSortParams } from '../sort-params';
import type { CollectionSort, CollectionSpec } from './kinds';

export type { CollectionSort };

/** The sort `params` hold, if `spec` offers it; otherwise the one it starts with. */
export function readCollectionSort(
	params: URLSearchParams,
	spec: Pick<CollectionSpec<unknown>, 'sorts' | 'start'>
): CollectionSort {
	const sort = readSortParams(params, (key) => spec.sorts.some((option) => option.key === key));
	return sort ?? spec.start;
}

/**
 * The sort that choosing `key` gives: the current one the other way round, any other starting in
 * the order its option says.
 */
export function chooseSort(
	spec: Pick<CollectionSpec<unknown>, 'sorts'>,
	current: CollectionSort,
	key: string
): CollectionSort {
	if (key === current.key) return { key, order: current.order === 'asc' ? 'desc' : 'asc' };
	const first = spec.sorts.find((option) => option.key === key)?.first ?? 'asc';
	return { key, order: first };
}

/** `url` with `sort` in place of the sort it had, and everything else as it was. */
export function withCollectionSort(
	url: URL,
	sort: CollectionSort,
	spec: Pick<CollectionSpec<unknown>, 'start'>
): URL {
	return writeSortParams(url, isStart(sort, spec) ? null : sort);
}

/**
 * Shows this page sorted by `sort`. Each change replaces the history entry, so Back leaves the
 * list instead of stepping through its sorts; the page's load reads the new sort.
 */
export function showCollectionSorted(
	sort: CollectionSort,
	spec: Pick<CollectionSpec<unknown>, 'start'>
): Promise<void> {
	return showSortParams(isStart(sort, spec) ? null : sort);
}

function isStart(sort: CollectionSort, spec: Pick<CollectionSpec<unknown>, 'start'>): boolean {
	return sort.key === spec.start.key && sort.order === spec.start.order;
}
