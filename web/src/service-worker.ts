/// <reference types="@sveltejs/kit" />
/// <reference lib="webworker" />

// The offline shell (`design/general.md` §7.1): the build and the app's page, kept per version, so
// the app starts without the network. It answers nothing from the API but images: other requests
// are never touched, and what a signed-in account may see is the server's to decide on every
// request. Images are kept as they are seen (`$lib/image-cache`), oldest out first. Downloaded
// tracks and art are answered from the device (`$lib/downloads/local`, `$lib/downloads/art`), and
// never kept in a cache.

import { base, build, files, version } from '$service-worker';
import { heldImage } from '$lib/downloads/art';
import { AudioFiles } from '$lib/downloads/files';
import { loadKey } from '$lib/downloads/key';
import { answerLocal, refuse } from '$lib/downloads/local';
import {
	IMAGE_PREFIX,
	LISTED,
	SIGNED_IN_CACHE,
	imageCache,
	isImageUrl,
	keepListed,
	listedLibraries,
	oldShells,
	trimImages
} from '$lib/image-cache';

/** This service worker's global scope, typed as one. */
const worker = self as unknown as ServiceWorkerGlobalScope;

/** This version's cache of the shell: the page and the build's files. */
const CACHE = `shell-${version}`;
/** The app's one page: the server answers it for every path that is not a file. */
const SHELL = `${base}/`;
// The build also holds a second copy of each wasm module under `workers/assets`, which nothing
// loads: the workers are started with the page's own copy.
const ASSETS = new Set([...build, ...files].filter((path) => !path.includes('/workers/assets/')));

/**
 * Downloads the page and files into this version's cache, and takes over at once, with no
 * prompt: pages of the old version keep working, since their files stay answerable below, and
 * the next load runs this version. A download that fails takes its cache with it, so a later
 * version never keeps an empty shell in place of the one open pages run.
 */
worker.addEventListener('install', (event) => {
	event.waitUntil(
		caches
			.open(CACHE)
			.then((cache) => cache.addAll([new Request(SHELL, { cache: 'reload' }), ...ASSETS]))
			.catch(async (error) => {
				await caches.delete(CACHE);
				throw error;
			})
			.then(() => worker.skipWaiting())
	);
});

/**
 * Whether `key` names a cache of an older build's queue lists: the one that kept one account's for
 * any account, or an account's own, from before the lists were kept in its database. Nothing
 * reads either any more, and no sign-out deletes them.
 */
const legacy = (key: string) => key === 'jewelcase-queue-lists' || key.startsWith('queue-lists-');

/**
 * Deletes the shells of older versions but the newest one, which pages still open from before
 * this version need for their lazy chunks; the images outlive versions, but the caches older
 * builds kept queue lists in do not. Versions are timestamps, so they sort by age; two shells
 * bound the disk the build costs, and a page left open across two upgrades has to reload. Then
 * takes over the pages already open, so a first visit's pages not yet seen load offline.
 */
worker.addEventListener('activate', (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) => {
				const older = oldShells(keys, CACHE).sort((a, b) =>
					b.localeCompare(a, undefined, { numeric: true })
				);
				const doomed = [...older.slice(1), ...keys.filter(legacy)];
				return Promise.all(doomed.map((key) => caches.delete(key)));
			})
			.then(() => worker.clients.claim())
	);
});

/** The trim of the image cache in progress, shared by the writes that ask for one. */
let trimming: Promise<void> | undefined;

/**
 * The account a page last said is signed in, read from the cache once after each start of this
 * worker.
 */
let signedIn: Promise<string | null> | undefined;

/** The signed-in account's ID, or null where no page has said. */
function who(): Promise<string | null> {
	return (signedIn ??= caches
		.open(SIGNED_IN_CACHE)
		.then((cache) => cache.match('user'))
		.then((found) => found?.text() ?? null)
		.catch(() => null)
		.then((user) => user || null));
}

/**
 * A page says who is signed in, or `null` for no one, and the libraries the account is listed: the
 * worker keeps both across its own restarts, and deletes every other account's images.
 */
worker.addEventListener('message', (event) => {
	if (event.data?.type !== 'user') return;
	const user: string | null = typeof event.data.user === 'string' ? event.data.user : null;
	const libraries: unknown = event.data.libraries;
	signedIn = Promise.resolve(user);
	event.waitUntil(
		(async () => {
			const cache = await caches.open(SIGNED_IN_CACHE);
			await cache.put('user', new Response(user ?? ''));
			if (user === null) await cache.delete(LISTED);
			else if (Array.isArray(libraries)) await keepListed(user, libraries.map(String));
			const own = user === null ? null : imageCache(user);
			for (const key of await caches.keys())
				if (key.startsWith(IMAGE_PREFIX) && key !== own) await caches.delete(key);
		})()
	);
});

/** The prefix of a local track's path, followed by its library's ID and its own. */
const LOCAL = `${base}/local/`;
/** An ID as the API spells it: a decimal number with no sign or leading zero. */
const ID = /^(?:0|[1-9]\d{0,18})$/;

/**
 * A downloaded track, `ids` being its library's ID and its own, played from the device for the
 * signed-in account, if the library is among those it was last listed. The key is read afresh for
 * every request and kept no longer, so the request after a sign-out cleared it decrypts nothing.
 */
async function local(request: Request, ids: string[]): Promise<Response> {
	// The IDs become names in OPFS.
	if (ids.length !== 2 || !ids.every((id) => ID.test(id))) return refuse('no-file');
	const [library, track] = ids;
	const user = await who();
	if (user === null) return refuse('no-account');
	if (!(await listedLibraries(user)).includes(library)) return refuse('no-library');
	const files = new AudioFiles(await navigator.storage.getDirectory());
	const file = await files.file({ user, library, track });
	return answerLocal(request, { file, key: file && (await loadKey(user).catch(() => null)) });
}

/**
 * An image from the account's cache if it was seen before, else from the art downloaded with a
 * listed library, else from the network, keeping what the network answers in full; downloaded art
 * is never kept, so the cache's bound drops none of it. Offline and neither seen nor downloaded,
 * the request fails and the page shows its placeholder. With no account known, the network
 * answers and nothing is kept.
 */
async function image(event: FetchEvent, url: URL): Promise<Response> {
	const user = await who();
	if (user === null) return fetch(event.request);
	const cache = await caches.open(imageCache(user));
	const hit = await cache.match(url.href);
	if (hit) return hit;
	const held = await heldImage(user, url);
	if (held) return held;
	const response = await fetch(event.request);
	if (response.status === 200)
		event.waitUntil(
			cache.put(url.href, response.clone()).then(() => {
				// A burst of covers shares one listing of the cache; the bound is soft for a moment.
				trimming ??= trimImages(cache).finally(() => (trimming = undefined));
				return trimming;
			})
		);
	return response;
}

/**
 * Answers local tracks from the device, pictures from the cache, the device or the network, page
 * loads with this version's page, and the app's own files from any version's cache (hashed names
 * never clash), so an old page still loads its chunks; everything else goes to the network
 * untouched.
 */
worker.addEventListener('fetch', (event) => {
	const { request } = event;
	const target = new URL(request.url);
	const { origin, pathname } = target;
	if (request.method !== 'GET' || origin !== location.origin) return;
	// Ahead of the routes that answer from a cache: a local track is never kept in one.
	if (pathname.startsWith(LOCAL))
		return event.respondWith(local(request, pathname.slice(LOCAL.length).split('/')));
	// A picture's only: the catalog worker's download of art is neither kept nor answered from art
	// already downloaded, such as the other rendition.
	const picture = request.destination === 'image' && !request.headers.has('range');
	if (picture && isImageUrl(target, `${base}/api/v1`))
		return event.respondWith(image(event, target));
	if (pathname.startsWith(`${base}/api/`)) return;
	// This version first: a file without a hash in its name, such as the manifest, may differ.
	const current = (path: string) => caches.open(CACHE).then((cache) => cache.match(path));
	const hit =
		request.mode === 'navigate'
			? current(SHELL)
			: ASSETS.has(pathname) || pathname.startsWith(`${base}/_app/immutable/`)
				? current(pathname).then((found) => found ?? caches.match(pathname))
				: null;
	if (hit) event.respondWith(hit.then((found) => found ?? fetch(request)));
});
