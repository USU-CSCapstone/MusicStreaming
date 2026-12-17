import { resolve } from '$app/paths';
import { catalog } from '$lib/catalog/client.svelte';
import { setLogoutPending } from '$lib/last-known';
import { finishLogout } from '$lib/logout';
import { queue } from '$lib/queue/client.svelte';
import { realtime } from '$lib/realtime.svelte';
import { reloadIfStale } from '$lib/stale-account';
import { sender } from '$lib/sync/sender';

/** How long the server is waited for at log out; a server out of reach is told later. */
const LOGOUT_WAIT_MS = 3000;
/** How long the queue is waited for to write what it holds, which is counted among the unsent. */
const QUEUE_SAVE_WAIT_MS = 500;

const within = (ms: number, work: Promise<unknown>) =>
	Promise.race([work, new Promise((done) => setTimeout(done, ms))]);

/** What logging out would delete: the plays and changes not on the server, and those set aside. */
export type Unsent = { unsent: number; setAside: number };

/**
 * Sends what the log holds if the server can be reached, then counts what is left: the plays and
 * changes that have not reached the server, and how many of those were set aside.
 */
async function countUnsent(): Promise<Unsent> {
	await within(LOGOUT_WAIT_MS, sender.flush());
	// The queue's answer comes after every change its worker gave the log, so all are counted.
	await within(QUEUE_SAVE_WAIT_MS, queue.save());
	const setAside = (await sender.setAside()).length;
	return { unsent: (await sender.pending()) + setAside, setAside };
}

/**
 * Logs `account` out of this device: the device is wiped first, with a marker left for the
 * server, which is told now if it answers in time and otherwise as soon as it can be reached
 * (`$lib/logout`). Works with no server in reach, which a session cookie only the server can end
 * needs.
 *
 * It does not log out when the page may no longer act for `account`, another account having
 * signed in on the device, which it ends by reloading; nor, unless `anyway`, when plays or
 * changes have not reached the server, deleting which needs the user's yes. It answers their
 * count then, for the caller to ask and call again with `anyway`; otherwise it answers null.
 */
export async function logOut(account: string, anyway = false): Promise<Unsent | null> {
	// A page left behind by another account's sign-in would end that account's session.
	if (reloadIfStale(account)) return null;
	if (!anyway) {
		const left = await countUnsent();
		if (left.unsent > 0) return left;
	}
	// The waits gave another account the time to sign in, whose session this would then end.
	if (reloadIfStale(account)) return null;
	// Ending the session closes the socket; left running, the client would take that for a
	// sign-out elsewhere and race this page to the login page.
	realtime.stop();
	setLogoutPending(true);
	await catalog.signOut(true);
	await within(LOGOUT_WAIT_MS, finishLogout(fetch));
	// A fresh start, so nothing of this session, playback above all, outlives it.
	location.assign(resolve('/login'));
	return null;
}
