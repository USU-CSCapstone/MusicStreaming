import { error } from '@sveltejs/kit';
import { adminListDuplicates, listLibraries } from '$lib/api/client';
import type { PageLoad } from './$types';

/** Groups on the first page; the component asks for as many each time after, and says why. */
const FIRST_PAGE = 25;

// Admins reach every library (`requirements/users.md` §5), so this lists them all.
export const load: PageLoad = async ({ fetch, params }) => {
	const [report, libraries] = await Promise.all([
		adminListDuplicates(fetch, params.libraryId, { limit: FIRST_PAGE }),
		listLibraries(fetch)
	]);
	const library = libraries.items.find((l) => l.id === params.libraryId);
	if (!library) error(404, 'Library not found');
	// `target`, as the layout's `library` is the one the app shows.
	return { target: library, report };
};
