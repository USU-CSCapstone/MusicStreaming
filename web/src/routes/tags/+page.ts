import { loadCollection } from '$lib/collections/load';
import type { PageLoad } from './$types';

// One type's tags; a type the library has none of lists none.
export const load: PageLoad = (event) =>
	loadCollection('tag', event, { type: event.url.searchParams.get('type') ?? 'genre' });
