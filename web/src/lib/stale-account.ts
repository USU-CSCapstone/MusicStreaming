// A tab can outlive its account's session: frozen, hidden, or deaf to the sign-out. Once another
// account signs in on the device, the tab still shows the old one while the cookie is the new
// one's, so it starts over as whoever the cookie says (`design/web.md`, "Device data belongs to
// one account").

import { mayActFor, owner } from '$lib/last-known';

/**
 * Calls `again` when the device's owner becomes another account than `account()` gives, checked
 * when the owner key changes, when the page comes back from the back/forward cache or becomes
 * visible, and when a frozen tab resumes. At the start only for a page whose load `claimed` the
 * device: it was the page's own then, so another's by now is a sign-in that came before anything
 * here listened. Never for the owner a page that claimed nothing found at its start, and never
 * twice for an owner already read, so a page that loaded beside another's leftover owner does not
 * loop. Returns what stops it.
 */
export function reloadWhenStale(
	account: () => string | undefined,
	claimed: boolean,
	again = reload
) {
	let seen = owner();
	const mine = account();
	if (claimed && mine && seen !== null && seen !== mine) again();
	const check = () => {
		const now = owner();
		const changed = now !== seen;
		seen = now;
		const me = account();
		// No owner, or storage that cannot be read, is no one else's.
		if (changed && me && now !== null && now !== me) again();
	};
	const onPageshow = (e: PageTransitionEvent) => e.persisted && check();
	const onVisibility = () => document.visibilityState === 'visible' && check();
	addEventListener('storage', check);
	addEventListener('pageshow', onPageshow);
	document.addEventListener('visibilitychange', onVisibility);
	document.addEventListener('resume', check);
	return () => {
		removeEventListener('storage', check);
		removeEventListener('pageshow', onPageshow);
		document.removeEventListener('visibilitychange', onVisibility);
		document.removeEventListener('resume', check);
	};
}

/** Loads the page again, as whoever the cookie says. */
function reload() {
	location.reload();
}

/**
 * Calls `again` and answers true when the page may not act for `user` (`mayActFor`): another
 * account owns the device, or a wipe has taken it from `user`.
 */
export function reloadIfStale(user: string, again = reload) {
	const stale = !mayActFor(user);
	if (stale) again();
	return stale;
}
