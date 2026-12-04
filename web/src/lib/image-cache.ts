// The device's copy of the images an account saw online, so their art shows offline. Kept in
// Cache Storage, one cache for each account, by the service worker, which is the only thing that
// adds to it, and only once a page has told it who is signed in; the pages read its size and
// empty it at sign-out. Images are the one API response that is kept: their IDs are
// content-addressed, so a kept answer is never stale.

import { owner } from './last-known';

/** The start of every account's cache's name. */
export const IMAGE_PREFIX = 'images-';

/** The name of `user`'s cache of images. */
export const imageCache = (user: string) => `${IMAGE_PREFIX}${user}`;

/**
 * The cache, in the service worker's own Cache Storage, that remembers which account is signed in
 * and the libraries it was last listed.
 */
export const SIGNED_IN_CACHE = 'jewelcase-signed-in';

/**
 * The entry of `SIGNED_IN_CACHE` holding the listed libraries, with whose they are. A path from
 * the origin's root, since Cache Storage resolves a key against the URL of the script that asks,
 * and the catalog worker that writes it is served from another directory than the service worker.
 */
export const LISTED = '/jewelcase-libraries';

/**
 * The libraries `user` was last listed, as kept: none where the list kept is another account's or
 * cannot be read. Read for every local track, so a change is seen by the very next request.
 */
export async function listedLibraries(user: string): Promise<string[]> {
	try {
		const found = await (await caches.open(SIGNED_IN_CACHE)).match(LISTED);
		const kept: { user?: unknown; libraries?: unknown } = found ? await found.json() : {};
		return kept.user === user && Array.isArray(kept.libraries) ? kept.libraries : [];
	} catch {
		return [];
	}
}

/** Keeps `libraries` as those `user` was last listed. */
export async function keepListed(user: string, libraries: string[]) {
	const cache = await caches.open(SIGNED_IN_CACHE);
	await cache.put(LISTED, new Response(JSON.stringify({ user, libraries })));
}

/**
 * Takes `library` out of those `user` was last listed, as the catalog worker finds it lost: the
 * service worker refuses its tracks from the next request, with no message to reach it.
 */
export async function unlist(user: string, library: string) {
	try {
		const listed = await listedLibraries(user);
		if (listed.includes(library))
			await keepListed(
				user,
				listed.filter((id) => id !== library)
			);
	} catch (error) {
		console.error(error);
	}
}

/**
 * The most images kept. A cover at the sizes the app asks for is about 5 to 60 KB, so this is
 * tens of megabytes at most: several screens of a large library's art, well within what a phone
 * allows a web app, while the oldest are dropped before the device's storage is a concern.
 */
export const MAX_IMAGES = 2000;

/**
 * Whether `url` is an image's: `{api}/libraries/{id}/images/{id}` with at most a `size`. Nothing
 * else is kept. The API's path is passed in because the service worker cannot import `$app`.
 */
export function isImageUrl({ pathname, searchParams }: URL, api: string): boolean {
	const prefix = `${api}/libraries/`;
	if (!pathname.startsWith(prefix)) return false;
	const parts = pathname.slice(prefix.length).split('/');
	return (
		parts.length === 3 &&
		parts[1] === 'images' &&
		parts.every(Boolean) &&
		[...searchParams.keys()].every((key) => key === 'size')
	);
}

/** Deletes the oldest entries beyond `max`: a cache lists its keys oldest first. */
export async function trimImages(cache: Pick<Cache, 'keys' | 'delete'>, max = MAX_IMAGES) {
	const keys = await cache.keys();
	await Promise.all(keys.slice(0, Math.max(0, keys.length - max)).map((key) => cache.delete(key)));
}

/**
 * How many of `user`'s images are kept and their bytes; zero where the browser has no Cache
 * Storage.
 */
export async function imageCacheSize(user: string): Promise<{ count: number; bytes: number }> {
	try {
		if (!(await caches.has(imageCache(user)))) return { count: 0, bytes: 0 };
		const cache = await caches.open(imageCache(user));
		const sizes = await Promise.all(
			(await cache.keys()).map(async (key) => (await (await cache.match(key))?.blob())?.size ?? 0)
		);
		return { count: sizes.length, bytes: sizes.reduce((sum, size) => sum + size, 0) };
	} catch {
		return { count: 0, bytes: 0 };
	}
}

/**
 * A URL for the image at `url` kept for `user` or downloaded with a listed library, or null if it is
 * neither: the way to show art without a request while the device works offline. The caller
 * revokes the URL when done with it.
 */
export async function keptImageUrl(user: string, url: string): Promise<string | null> {
	try {
		const hit =
			(await (await caches.open(imageCache(user))).match(url)) ??
			(await (await import('./downloads/art')).heldImage(user, new URL(url, location.href)));
		return hit ? URL.createObjectURL(await hit.blob()) : null;
	} catch {
		return null;
	}
}

/**
 * Deletes every account's kept images: the next person to sign in must not see the last one's art.
 * Resolves whether they are gone; a browser without Cache Storage kept none.
 */
export async function clearImageCache(): Promise<boolean> {
	if (typeof caches === 'undefined') return true;
	try {
		for (const name of await caches.keys())
			if (name.startsWith(IMAGE_PREFIX)) await caches.delete(name);
		return true;
	} catch (error) {
		console.error(error);
		return false;
	}
}

/**
 * Deletes the images of `library` kept for `user`, which the account no longer reaches; `api` is
 * the API's path.
 */
export async function dropLibraryImages(user: string, library: string, api: string) {
	try {
		const cache = await caches.open(imageCache(user));
		const prefix = `${api}/libraries/${library}/images/`;
		for (const request of await cache.keys())
			if (new URL(request.url).pathname.startsWith(prefix)) await cache.delete(request);
	} catch (error) {
		console.error(error);
	}
}

/**
 * Who the service worker was last told is signed in, and the libraries it was last listed, which
 * one that takes over the page later is told too.
 */
let told: { user: string | null; libraries?: string[] } = { user: null };
/** Whether `controllerchange` is already listened for, so it is added once. */
let listening = false;

/**
 * Posts `told` to the active service worker, if there is one. A tab whose account no longer owns
 * the device, signed out in another tab, tells it no one is signed in, and tells it nothing once
 * another account owns the device, whose own tabs tell it.
 */
async function sendUser() {
	const user = owner();
	if (user && told.user !== user) return;
	if (!user) told = { user: null };
	(await navigator.serviceWorker.getRegistration())?.active?.postMessage({ type: 'user', ...told });
}

/**
 * Tells the service worker which account is signed in, or `null` for none, and the libraries it is
 * listed: it keeps images only for an account it knows, and plays local tracks only of a library
 * listed.
 */
export async function tellServiceWorker(user: string | null, libraries?: string[]) {
	told = { user, libraries };
	if (!('serviceWorker' in navigator)) return;
	if (!listening) {
		listening = true;
		navigator.serviceWorker.addEventListener('controllerchange', () => void sendUser());
	}
	await sendUser().catch(console.error);
}

/**
 * The caches `activate` deletes: other versions' shells. Never the images, which outlive versions.
 */
export const oldShells = (keys: string[], current: string) =>
	keys.filter((key) => key.startsWith('shell-') && key !== current);
