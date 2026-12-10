import { listMyPlugins } from '$lib/api/client';
import { unreachable } from '$lib/catalog/read';
import { lastKnown, remember } from '$lib/last-known';
import type { PageLoad } from './$types';

/**
 * Loads the plugins the user can connect: when the server cannot be reached, those it last
 * offered, or null if it never has.
 */
export const load: PageLoad = async ({ fetch }) => {
	// The plugins the server offers are kept, so the page shows them offline as online.
	const connectable = await listMyPlugins(fetch).then(
		({ items }) => (remember({ plugins: items }), items),
		(error) => {
			if (unreachable(error)) return lastKnown().plugins ?? null;
			throw error;
		}
	);
	return { connectable };
};
