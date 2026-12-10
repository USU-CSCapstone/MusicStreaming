// The app's one recent-search settler, and the one way a change to recent searches is kept, so
// every search surface records, removes and clears through the same sync log.
import { SearchSettler } from '$lib/recent';
import { sender } from '$lib/sync/sender';
import type { Args } from '$lib/sync/mutations';
import { mintId } from '$lib/sync/mutations/marks';

/**
 * Settles once the device has made the last change to recent searches made here, so a read
 * after it shows it.
 */
let applied: Promise<void> = Promise.resolve();

/** Resolves once every change made through `changeSearches` is on the device. */
export const searchesApplied = () => applied;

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
	if (queued) applied = queued.applied;
	return queued !== undefined;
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
