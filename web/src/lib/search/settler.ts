// The app's one recent-search settler, and the one way a change to recent searches is kept, so
// every search surface records, removes and clears through the same sync log.
import { catalog } from '$lib/catalog/client.svelte';
import { connectivity } from '$lib/connectivity.svelte';
import { SearchSettler } from '$lib/recent';
import { sender } from '$lib/sync/sender';
import type { Args } from '$lib/sync/mutations';
import { mintId } from '$lib/sync/mutations/marks';

/** Settles once the device has made the last change to recent searches made here. */
let applied: Promise<void> = Promise.resolve();
/** Settles once the server has answered the last change made here, or it was given up. */
let answered: Promise<unknown> = Promise.resolve();
/** How many changes to recent searches were made here. */
let made = 0;

/**
 * Resolves once a read of `libraryId`'s recent searches shows every change made through
 * `changeSearches`: once the device has made them, and, where the server answers the read
 * (`$lib/catalog/read`), as for a library not on the device yet, once the server has answered
 * them too.
 */
export async function searchesReadable(libraryId: string) {
	await applied;
	if (connectivity.state === 'online' && !catalog.onDevice(libraryId)) await answered;
}

/**
 * How many changes were made through `changeSearches`: a read begun before the last of them may
 * not show it.
 */
export const searchChanges = () => made;

/**
 * Keeps the change `name` to recent searches in the sync log, which makes it on the device at
 * once and sends it to the server when it can. `now` is whether to send it at once. False where
 * no log is open.
 */
export function changeSearches<N extends 'recordSearch' | 'deleteSearch' | 'clearSearches'>(
	name: N,
	args: Args<N>,
	now = true
): boolean {
	const queued = sender.enqueue(name, args, { now });
	if (!queued) return false;
	made++;
	applied = queued.applied;
	answered = sender.settled(queued.key);
	return true;
}

/**
 * When the search on screen has settled enough to keep as a recent search. A page closing
 * leaves it in the log, to be sent once the app is open again.
 */
export const settler = new SearchSettler((libraryId, query, selected, closing) => {
	// One that cannot be kept is only a convenience lost.
	changeSearches('recordSearch', { libraryId, id: mintId(), query, selected }, !closing);
});

// Closing the page or the app, which a phone may do without warning, leaves whatever search is
// on screen, the search page's or the palette's over any page.
if (typeof window !== 'undefined') addEventListener('pagehide', () => settler.leave(true));
