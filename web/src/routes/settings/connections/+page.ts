import { listMyPlugins } from '$lib/api/client';
import { unreachable } from '$lib/catalog/read';
import { lastKnown, remember } from '$lib/last-known';
import type { PageLoad } from './$types';

/**
 * Loads the plugins the user can connect: when the server cannot be reached, those it last
 * offered, or null if it never has.
 */
export const load: PageLoad = async ({ fetch, parent }) => {
	// The plugins the server offers are kept, so the page shows them offline as online. They are
	// kept once the layout has made the device the account's, which it may not be yet when the app
	// opens on this page: kept before, they would belong to no one and be lost.
	const connectable = await listMyPlugins(fetch).then(
		async ({ items }) => {
			await parent();
			remember({ plugins: items });
			return items;
		},
		(error) => {
			if (unreachable(error)) return lastKnown().plugins ?? null;
			throw error;
		}
	);
	return { connectable };
};
