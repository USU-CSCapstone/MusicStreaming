import { loadCollection } from '$lib/collections/load';
import type { PageLoad } from './$types';

export const load: PageLoad = (event) => loadCollection('playlist', event);
