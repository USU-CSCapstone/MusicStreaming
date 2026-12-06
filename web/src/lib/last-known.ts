// What this browser keeps about who is signed in, so the app starts with no network: the server's
// public details, the account that owns the device and, for that account alone, its user, library
// list and connectable plugins, which libraries its files hold, and its devices and playback as
// last heard. Only that: the catalog itself lives in the worker's files. Cleared by the catalog's
// sign-out, which the next person to sign in must never see past (`requirements/general.md` §3.6).

import type { PersonalPlugin } from '$lib/api/plugins';
import type { Device, Library, PlayerState, ServerInfo, User } from '$lib/api/types';

/**
 * What the browser keeps: the server's details, and the owner's user, library list and the plugins
 * it can connect, which the account page shows offline as online.
 */
export type LastKnown = {
	server?: ServerInfo;
	me?: User;
	libraries?: { items: Library[] };
	plugins?: PersonalPlugin[];
};

/**
 * What each kept key is stored under: the server's details, the owner's ID, and an account's own
 * part.
 */
const SERVER = 'jewelcase-server';
/** The `localStorage` key of the account that owns the device. */
const OWNER = 'jewelcase-owner';
/** The start of the key of an account's user and library list; the user's ID follows. */
const USER = 'jewelcase-user:';
/**
 * The key of the libraries an account has on this device, which an app launched offline reads
 * before its owner has said.
 */
const DEVICE = 'jewelcase-device:';
/** The start of the key of an account's devices and playback as last heard; the user's ID follows. */
const PLAYBACK = 'jewelcase-playback:';
/**
 * The key of this browser's device ID, kept past a sign-out the server ended for changed
 * credentials or for no reason, which keeps the downloads, so the next login can take the device
 * back.
 */
const RECLAIM = 'jewelcase-reclaim';
/** The marker of a logout the server has not been told of. */
export const LOGOUT_PENDING = 'jewelcase-logout-pending';
/**
 * The marker of a sign-out's wipe not yet whole, holding what it deletes: set before the owner is
 * forgotten, and cleared only once every part of the wipe has said it is done.
 */
export const WIPE_OWED = 'jewelcase-wipe-owed';

/**
 * What an owed wipe deletes: `all` is everything of the session; `keep` is everything but the
 * audio, art and sidecars of a sign-out that keeps the downloads, unreadable once the key is gone.
 */
export type WipeMode = 'all' | 'keep';

/**
 * The JSON kept under `key`; nothing, where there is none or the browser has no storage to read.
 */
function read(key: string): Record<string, unknown> | undefined {
	try {
		return JSON.parse(localStorage.getItem(key) ?? 'null') ?? undefined;
	} catch {
		return undefined;
	}
}

/** Keeps `value` under `key`; storage that refuses it just keeps nothing. */
function write(key: string, value: unknown) {
	try {
		localStorage.setItem(key, JSON.stringify(value));
	} catch {
		// Private windows and full disks: the app then needs the network to start.
	}
}

/**
 * The accounts this page has seen own the device, by reading the owner or claiming the device. One
 * of them gone with no owner since is a wipe under way, which another account's sign-in may have
 * begun.
 */
const seen = new Set<string>();

/** The ID of the account whose data this device holds, or null. */
export function owner(): string | null {
	try {
		const now = localStorage.getItem(OWNER);
		if (now !== null) seen.add(now);
		return now;
	} catch {
		return null;
	}
}

/**
 * Whether another account than `user` owns the device, which a page of `user` reloads for. No
 * owner, or storage that cannot be read, is no one else's.
 */
export function ownedByAnother(user: string): boolean {
	const now = owner();
	return now !== null && now !== user;
}

/**
 * Whether a page may act for `user`, sending its log or logging it out, which the browser's cookie
 * would do as whoever signed in last: while the device is `user`'s, or no one's and this page has
 * never seen it `user`'s, as in a browser with no storage, or before the page's own claim.
 */
export function mayActFor(user: string): boolean {
	const now = owner();
	return now === user || (now === null && !seen.has(user));
}

/** Says the device now belongs to `user`. */
export function claim(user: string) {
	try {
		localStorage.setItem(OWNER, user);
		seen.add(user);
	} catch {
		// Nothing is kept, so there is nothing to confuse.
	}
}

/** What was kept: the server's details, and the owner's user and libraries. */
export function lastKnown(): LastKnown {
	const user = owner();
	return { server: read(SERVER), ...(user ? read(USER + user) : {}) } as LastKnown;
}

/**
 * Keeps `part` beside what is kept already: the server's details for anyone, and a user and
 * libraries under the account they belong to, the user's own or else the device's owner.
 */
export function remember(part: LastKnown) {
	const { server, ...own } = part;
	const user = part.me?.id ?? owner();
	if (server) write(SERVER, server);
	if (user && Object.keys(own).length) write(USER + user, { ...read(USER + user), ...own });
}

/** Keeps the IDs of the libraries `user` has on this device, as its owner last said. */
export function rememberDevice(user: string, libraries: string[]) {
	write(DEVICE + user, libraries);
}

/** The IDs of the libraries `user` had on this device when its owner last said, or none. */
export function deviceLibraries(user: string): Set<string> {
	const kept: unknown = read(DEVICE + user);
	return new Set(Array.isArray(kept) ? kept.map(String) : []);
}

/**
 * An account's devices and playback as the server last told them, and the ID it knows this device
 * by, so an app started with no network shows them as last heard.
 */
export type LastPlayback = { devices?: Device[]; player?: PlayerState; deviceId?: string };

/** Keeps `part` of `user`'s devices and playback beside what is kept already. */
export function rememberPlayback(user: string, part: LastPlayback) {
	write(PLAYBACK + user, { ...read(PLAYBACK + user), ...part });
}

/** `user`'s devices and playback as last kept, or nothing. */
export function lastPlayback(user: string): LastPlayback {
	return (read(PLAYBACK + user) ?? {}) as LastPlayback;
}

/**
 * Deletes everything kept of any account and who owns the device; the server's details are not an
 * account's. Only `reclaim`, the ID of a device whose downloads a sign-out kept, is kept, for the
 * next login (`reclaimedDevice`).
 */
export function forget(reclaim?: string) {
	try {
		// Only a session still recorded is ended here: a second sign-out of the same session, from
		// another tab or the socket after a failed request, leaves what the first kept.
		if (localStorage.getItem(OWNER) !== null) {
			localStorage.removeItem(RECLAIM);
			if (reclaim) localStorage.setItem(RECLAIM, reclaim);
		}
	} catch {
		// Nothing was kept.
	}
	try {
		for (const key of Object.keys(localStorage)) {
			if (
				key === OWNER ||
				key.startsWith(USER) ||
				key.startsWith(DEVICE) ||
				key.startsWith(PLAYBACK)
			)
				localStorage.removeItem(key);
		}
	} catch {
		// Nothing was kept.
	}
}

/** The device ID kept by `forget` to be sent with the next login, until one succeeds. */
export function reclaimedDevice(): string | null {
	try {
		return localStorage.getItem(RECLAIM);
	} catch {
		return null;
	}
}

/** Lets go of the kept device ID, once a login has used it. */
export function clearReclaimedDevice() {
	try {
		localStorage.removeItem(RECLAIM);
	} catch {
		// Nothing was kept.
	}
}

/** Whether a logout is waiting to be told to the server. */
export function logoutPending(): boolean {
	try {
		return localStorage.getItem(LOGOUT_PENDING) === '1';
	} catch {
		return false;
	}
}

/**
 * The wipe owed on this device, or null for none. An unknown mode is taken as `keep`, which still
 * deletes the catalog, the log, the caches and the key and leaves only ciphertext.
 */
export function wipeOwed(): WipeMode | null {
	try {
		const mode = localStorage.getItem(WIPE_OWED);
		if (mode === null) return null;
		return mode === 'all' ? 'all' : 'keep';
	} catch {
		return null;
	}
}

/** Sets the marker of a wipe owed in `mode`, or clears it with null. */
export function setWipeOwed(mode: WipeMode | null) {
	try {
		if (mode) localStorage.setItem(WIPE_OWED, mode);
		else localStorage.removeItem(WIPE_OWED);
	} catch {
		// Storage that refuses it keeps no marker; the wipe still runs.
	}
}

/** Sets or clears the marker of a logout the server has not heard of. */
export function setLogoutPending(on: boolean) {
	try {
		if (on) localStorage.setItem(LOGOUT_PENDING, '1');
		else localStorage.removeItem(LOGOUT_PENDING);
	} catch {
		// Nothing can be kept; the logout is still sent now, if the server is there.
	}
}
