import { redirect } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import { getMe, getServerInfo, listLibraries, listTagTypes } from '$lib/api/client';
import type { User } from '$lib/api/types';
import { catalog } from '$lib/catalog/client.svelte';
import { claim, logoutPending, owner, remember } from '$lib/last-known';
import { finishLogout } from '$lib/logout';
import { isPublic } from '$lib/public-routes';
import type { LayoutLoad } from './$types';

// SPA mode: static files served by the Rust server, no server rendering (`design/general.md` §1).
export const ssr = false;

/**
 * Makes the device `me`'s, and resolves whether it is. Whatever another account left on it is
 * wiped first, before anything of `me`'s is kept or connected, so no one is ever given a file of
 * someone else's; a wipe that does not finish leaves the device no one's.
 */
async function adopt(me: User) {
	if (owner() === me.id) return true;
	if (owner()) {
		if (!(await catalog.signOut(true))) return false;
		remember({ me });
	}
	claim(me.id);
	return true;
}

export const load: LayoutLoad = async ({ fetch, route, untrack }) => {
	// A sign-out's wipe the page closed under, or a worker never answered, is finished first, on
	// every page. Only a signed-in page waits for it, before it keeps or connects anything.
	const wiped = catalog.finishWipe();
	// A logout the server has not heard of: its session may still be good, so only the login page
	// shows, with no way back in, and the server is told as soon as it can be.
	if (logoutPending()) {
		void finishLogout(fetch);
		if (untrack(() => route.id) !== '/login') redirect(307, resolve('/login'));
		return { me: null, library: null, libraries: [], tagTypes: [], claimed: false };
	}
	// A new server serves nothing but setup (`requirements/users.md` §2.1). Checked once, when
	// the app starts: `untrack` keeps navigation from loading this again.
	const { setupRequired } = await getServerInfo(fetch);
	const at = untrack(() => route.id);
	if (setupRequired !== (at === '/setup')) redirect(307, resolve(setupRequired ? '/setup' : '/'));
	// The login page is for someone with no session: where the session is still good, going on
	// would otherwise delete the device's catalog under it.
	if (
		at === '/login' &&
		(await getMe(fetch).then(
			() => true,
			() => false
		))
	)
		redirect(307, resolve('/'));
	// A public page may be opened by someone with no session, or by one whose device still holds
	// another account's files, which only signing in may wipe.
	if (isPublic(at)) return { me: null, library: null, libraries: [], tagTypes: [], claimed: false };

	// Without a session, either answers `401`, which redirects to the login page.
	// The libraries are asked for with the user. Only where the account changed are they asked
	// again, as what was kept, or a first answer that raced the wipe, may be the last account's.
	const asked = listLibraries(fetch);
	asked.catch(() => {});
	const me = await getMe(fetch);
	// A device whose wipe is still owed is no one's: the session is served by the server alone,
	// and the next load tries the wipe again.
	const finished = await wiped;
	const changed = owner() !== me.id;
	const claimed = finished && (await adopt(me));
	const { items } = await (changed ? listLibraries(fetch) : asked);
	// One library at a time; a library switcher comes with multi-library accounts (`requirements/users.md` §5).
	const library = items[0] ?? null;
	// The tag types its music carries, which the sidebar lists. A library with none, or a failure
	// to read them, leaves them out rather than stopping the app (`requirements/tags.md` §8).
	const tagTypes = library ? await listTagTypes(fetch, library.id).catch(() => []) : [];
	// Every library listed, which the service worker plays downloaded tracks of.
	const libraries = items.map(({ id }) => id);
	return { me, library, libraries, tagTypes, claimed };
};
