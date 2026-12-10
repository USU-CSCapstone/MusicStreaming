import { listAlbums, listPlaylists, listTags } from '$lib/api/client';
import { catalog } from '$lib/catalog/client.svelte';
import { requireLibrary } from '$lib/library';
import type { PageLoad } from './$types';

/** The newest albums, the most recently changed playlists, and the first tag type's biggest tags. */
export const load: PageLoad = async ({ fetch, parent }) => {
	const lib = await requireLibrary(parent);
	const tagType = (await parent()).tagTypes[0]?.key ?? null;
	// Taken before reading, so the page can tell a change announced while it loads.
	const since = catalog.changes;
	return { lib, since, tagType, ...(await _readHome(fetch, lib, tagType)) };
};

/** What Home shows of the library; the page reads it again with this when the library changes. */
export async function _readHome(
	fetch: typeof globalThis.fetch,
	lib: string,
	tagType: string | null
) {
	const [albums, playlists, tags] = await Promise.all([
		listAlbums(fetch, lib, { sort: 'dateAdded', order: 'desc', limit: 12 }),
		listPlaylists(fetch, lib, { sort: 'modified', order: 'desc', limit: 6 }),
		tagType
			? listTags(fetch, lib, { type: tagType, sort: 'trackCount', order: 'desc', limit: 12 })
			: undefined
	]);
	return { albums: albums.items, playlists: playlists.items, tags: tags?.items ?? [] };
}
