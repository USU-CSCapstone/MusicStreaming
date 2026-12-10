// The `?sort=artist&order=desc` form a list's sort takes in its URL, which track lists
// (`sort-url.ts`) and collections (`collections/sort.ts`) both write, each in its own terms.

import { goto } from '$app/navigation';
import { page } from '$app/state';
import type { SortOrder } from './sorting';

export type SortParams = { key: string; order: SortOrder };

/** The sort `params` hold, if `offered` accepts its key; otherwise none. */
export function readSortParams(
	params: URLSearchParams,
	offered: (key: string) => boolean
): SortParams | null {
	const key = params.get('sort');
	if (key === null || !offered(key)) return null;
	return { key, order: params.get('order') === 'desc' ? 'desc' : 'asc' };
}

/** `url` with `sort` in place of the sort it had, or with none for `null`; all else as it was. */
export function writeSortParams(url: URL, sort: SortParams | null): URL {
	const next = new URL(url);
	if (sort) {
		next.searchParams.set('sort', sort.key);
		next.searchParams.set('order', sort.order);
	} else {
		next.searchParams.delete('sort');
		next.searchParams.delete('order');
	}
	return next;
}

/**
 * Shows this page with `sort` in its URL. The entry is replaced rather than added, so Back leaves
 * the list instead of stepping through its sorts.
 */
export function showSortParams(sort: SortParams | null): Promise<void> {
	// eslint-disable-next-line svelte/no-navigation-without-resolve -- this page's own URL, already resolved
	return goto(writeSortParams(page.url, sort), {
		replaceState: true,
		keepFocus: true,
		noScroll: true
	});
}
