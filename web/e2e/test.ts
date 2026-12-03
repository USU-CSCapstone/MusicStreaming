// `test` for the end-to-end specs: a real server per worker, and the page logged in unless
// `loggedIn` is off.

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { type BrowserContext, type Page, test as base } from '@playwright/test';
import { PROTOCOL, type Progress } from '../src/lib/catalog/protocol';
import { RUN_ENV, type Launched, type Server, launch, populate, startServer } from './server';

export { expect } from '@playwright/test';

const CLIENT = { 'X-Jewelcase-Client': 'web' };

const DESKTOP = { name: 'Chrome on Linux', type: 'desktop', platform: 'web' };

/**
 * Logs the page's context in to the server at `url`, as the web app does, registering `device`
 * (a desktop browser unless given).
 */
export async function login(
	page: Page,
	url: string,
	username: string,
	password: string,
	device: { name: string; type: string; platform?: string } = DESKTOP
) {
	const res = await page.request.post(`${url}/api/v1/auth/login`, {
		headers: CLIENT,
		data: { username, password, device }
	});
	if (!res.ok()) throw new Error(`Login failed: ${res.status()} ${await res.text()}`);
}

/** Creates the owner's playlist of the tracks titled `trackTitles`, in that order, and returns its ID. */
export async function createPlaylist(server: Server, title: string, trackTitles: string[]) {
	const { library, tracks } = server.ids;
	const items = trackTitles.map((name) => ({ type: 'track', id: tracks[name] }));
	const made = await server.api(`/libraries/${library}/playlists`, {
		method: 'POST',
		body: { title, items }
	});
	return made.id as string;
}

/**
 * Creates a user who reaches `libraryIds`, through an invite the owner makes and redeems as the
 * person sent it would, and returns their ID and login. `username` picks the username.
 */
export async function createUser(
	server: Server,
	libraryIds: string[],
	username = `e2e-${randomUUID().slice(0, 8)}`
) {
	const { code } = await server.api('/admin/invites', { method: 'POST', body: { libraryIds } });
	const password = `e2e-${randomUUID()}`;
	const res = await fetch(`${server.url}/api/v1/auth/invites/redeem`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			code,
			username,
			password,
			device: { name: 'E2E harness', type: 'desktop' }
		})
	});
	if (!res.ok) throw new Error(`Redeem failed: ${res.status} ${await res.text()}`);
	const { user } = (await res.json()) as { user: { id: string } };
	return { id: user.id, username, password };
}

/**
 * Asks the catalog's owner for `request` as the app's other code will: over the channel, answered
 * on a channel of the asker's own.
 */
export function ask(page: Page, request: object) {
	return page.evaluate(
		({ request, protocol }) =>
			new Promise<string>((resolve, reject) => {
				const channel = new BroadcastChannel('jewelcase-catalog');
				const id = crypto.randomUUID();
				const reply = `jewelcase-catalog-reply-${id}`;
				const answers = new BroadcastChannel(reply);
				const send = () => channel.postMessage({ protocol, type: 'request', id, reply, request });
				answers.onmessage = ({ data }) => {
					if (data.id !== id) return;
					clearInterval(timer);
					channel.close();
					answers.close();
					if (data.error) reject(new Error(data.error));
					else resolve(data.result);
				};
				// Until the owner has opened the files nobody answers; an owner says so when it does.
				const timer = setInterval(send, 250);
				setTimeout(() => {
					clearInterval(timer);
					channel.close();
					answers.close();
					reject(new Error('no catalog owner answered'));
				}, 20_000);
				send();
			}),
		{ request, protocol: PROTOCOL }
	);
}

/** Whether the catalog's owner says `library` is on the device. */
export const onDevice = (page: Page, library: string) =>
	page.evaluate(
		({ library, protocol }) =>
			new Promise<boolean>((resolve) => {
				const channel = new BroadcastChannel('jewelcase-catalog');
				const timer = setTimeout(() => (channel.close(), resolve(false)), 1000);
				channel.onmessage = ({ data }) => {
					if (data.type !== 'state') return;
					clearTimeout(timer);
					channel.close();
					resolve(!!data.state?.libraries?.[library]?.onDevice);
				};
				channel.postMessage({ protocol, type: 'who' });
			}),
		{ library, protocol: PROTOCOL }
	);

/** How the catalog's owner says the downloads are going, or null if it has not said. */
export const downloadProgress = (page: Page) =>
	page.evaluate(
		(protocol) =>
			new Promise<Progress | null>((resolve) => {
				const channel = new BroadcastChannel('jewelcase-catalog');
				const timer = setTimeout(() => (channel.close(), resolve(null)), 1000);
				channel.onmessage = ({ data }) => {
					if (data.type !== 'progress') return;
					clearTimeout(timer);
					channel.close();
					resolve(data.progress);
				};
				channel.postMessage({ protocol, type: 'who' });
			}),
		PROTOCOL
	);

/** Turns the downloads flag on in every page of `context`, before the app reads it. */
export const downloadsOn = (context: BrowserContext) =>
	context.addInitScript(() => localStorage.setItem('jewelcase.downloads', '1'));

/** The bytes of the OPFS file at `names` (directories, then the file), or null if there is none. */
export const opfsFile = async (page: Page, names: string[]) => {
	const bytes = await page.evaluate(async (names) => {
		let dir = await navigator.storage.getDirectory();
		try {
			for (const name of names.slice(0, -1)) dir = await dir.getDirectoryHandle(name);
			const file = await (await dir.getFileHandle(names.at(-1)!)).getFile();
			return [...new Uint8Array(await file.arrayBuffer())];
		} catch (error) {
			if ((error as DOMException).name === 'NotFoundError') return null;
			throw error;
		}
	}, names);
	return bytes && Buffer.from(bytes);
};

/** An audio request the server answered, with the `Range` it asked for and the body bytes it got. */
export type AudioRequest = { range: string | null; served: number };

/**
 * Sends the audio requests of `context`, signed in to `server`, there through a proxy, which
 * records each one; the first answer stops after `hold` bytes of its body, sent once the engine's
 * progress can tell of them, and never ends, as a network that stalls. Closed with the context.
 */
export async function proxyAudio(context: BrowserContext, server: string, hold = Infinity) {
	const requests: AudioRequest[] = [];
	// Firefox sends a request routed to another origin as a cross-origin one: without the session's
	// cookie, and reading only the headers the answer allows it to.
	const cookie = (await context.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
	const proxy = createServer((incoming, outgoing) => {
		const seen: AudioRequest = { range: incoming.headers.range ?? null, served: 0 };
		const held = requests.push(seen) === 1 ? hold : Infinity;
		const headers = { ...incoming.headers, cookie: incoming.headers.cookie ?? cookie };
		request(`${server}${incoming.url}`, { headers }, (answer) => {
			outgoing.writeHead(answer.statusCode!, {
				...answer.headers,
				'access-control-allow-origin': incoming.headers.origin ?? '*',
				'access-control-allow-credentials': 'true',
				'access-control-expose-headers': Object.keys(answer.headers).join(', ')
			});
			if (held === Infinity) {
				answer.on('data', (chunk: Buffer) => (seen.served += chunk.length));
				answer.pipe(outgoing);
				return;
			}
			const chunks: Buffer[] = [];
			answer.on('data', (chunk: Buffer) => chunks.push(chunk));
			// The engine tells its progress at most every 250 ms after the file begins.
			answer.on('end', () =>
				setTimeout(() => {
					const body = Buffer.concat(chunks).subarray(0, held);
					seen.served = body.length;
					outgoing.write(body);
				}, 500)
			);
		}).end();
	});
	await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
	const { port } = proxy.address() as AddressInfo;
	context.on('close', () => (proxy.closeAllConnections(), proxy.close()));
	await context.route('**/tracks/*/audio?*', (route) => {
		const { pathname, search } = new URL(route.request().url());
		return route.continue({ url: `http://127.0.0.1:${port}${pathname}${search}` });
	});
	return requests;
}

/** Goes to `path` inside the app as a link click does, so the page is not reloaded. */
export const go = (page: Page, path: string) =>
	page.evaluate((path) => {
		const link = document.createElement('a');
		link.href = path;
		document.body.append(link);
		link.click();
		link.remove();
	}, path);

/**
 * A server of its own and a browser context logged in to it, with service workers, for specs that
 * take the server away.
 */
export interface Device {
	server: Server;
	context: BrowserContext;
	page: Page;
}

export const test = base.extend<
	{
		cleanAccount: void;
		/** Whether the page starts logged in; `test.use({ loggedIn: false })` for the login tests. */
		loggedIn: boolean;
		/** Starts a server of its own that is not set up, with or without music; stopped after the test. */
		freshServer: (options?: { music?: boolean }) => Promise<Launched>;
		/**
		 * A device on a server of its own, set up with the generated music, so a spec may stop and
		 * restart the server, or change its library, without touching the shared one. Stopped after
		 * the test.
		 */
		device: Device;
	},
	{ server: Server }
>({
	server: [
		// eslint-disable-next-line no-empty-pattern -- Playwright reads fixtures from this pattern
		async ({}, use) => {
			const server = await startServer();
			try {
				await use(server);
			} finally {
				await server.stop();
			}
		},
		{ scope: 'worker', timeout: 120_000 }
	],
	// Every test starts with no playlists but an empty Liked Songs, which every user has and the
	// server would not make again once deleted, no hidden songs, and no recent searches or
	// plugins, as the server is shared with the tests before it.
	cleanAccount: [
		async ({ server }, use) => {
			const path = `/libraries/${server.ids.library}`;
			// A page at a time, as a test may have made more than one page of them.
			for (;;) {
				const all: { id: string; kind: string }[] = (
					await server.api(`${path}/playlists?limit=1000`)
				).items;
				const items = all.filter((p) => p.kind !== 'liked');
				if (!items.length) break;
				await Promise.all(
					items.map((p) => server.api(`${path}/playlists/${p.id}`, { method: 'DELETE' }))
				);
			}
			// Liked Songs stays, emptied; the server keeps it for as long as it is not deleted.
			for (const id of Object.values(server.ids.tracks)) {
				await server.api(`${path}/tracks/${id}/like`, { method: 'DELETE' });
				await server.api(`${path}/tracks/${id}/hidden`, { method: 'DELETE' });
			}
			// The active queue cannot be deleted, so one left by a test is replaced by one on a song
			// the specs never look for in the player.
			const hadQueue = await server.api('/me/queue').then(
				() => true,
				(e: Error) => {
					if (e.message.includes(': 404 ')) return false;
					throw e;
				}
			);
			if (hadQueue) {
				await server.api('/me/queue', {
					method: 'POST',
					body: {
						queueId: randomUUID(),
						context: { type: 'songs' },
						source: {
							key: randomUUID(),
							libraryId: server.ids.library,
							tracks: [server.ids.tracks.Kindling]
						},
						start: 0
					}
				});
			}
			// Kept after the replacement above, which keeps a queue that was adjusted.
			for (;;) {
				const { items } = await server.api('/me/queues?limit=100');
				if (!items.length) break;
				for (const { queueId } of items) {
					await server.api(`/me/queues/${queueId}`, { method: 'DELETE' });
				}
			}
			await server.api(`${path}/recent-searches`, { method: 'DELETE' });
			const { items: plugins } = await server.api('/admin/plugins');
			// Uninstalling keeps a plugin's grants and settings for one installed again, so they are
			// cleared first, in every library.
			for (const { id } of plugins) {
				const body = { granted: [], libraries: [{ libraryId: server.ids.library, granted: [] }] };
				await server.api(`/admin/plugins/${id}/permissions`, { method: 'PUT', body });
				await server.api(`/admin/plugins/${id}/settings`, { method: 'PUT', body: { values: {} } });
				await server.api(`/admin/plugins/${id}`, { method: 'DELETE' });
			}
			await use();
		},
		{ auto: true }
	],
	loggedIn: [true, { option: true }],
	// eslint-disable-next-line no-empty-pattern -- Playwright reads fixtures from this pattern
	freshServer: async ({}, use) => {
		// Kept from the moment they start launching, so a test that fails mid-launch still stops them.
		const launching: Promise<Launched>[] = [];
		try {
			await use((options) => {
				const pending = launch(options?.music);
				launching.push(pending);
				return pending;
			});
		} finally {
			const settled = await Promise.allSettled(launching);
			await Promise.all(settled.map((r) => r.status === 'fulfilled' && r.value.stop()));
		}
	},
	device: async ({ browser, browserName, playwright, freshServer, deviceScaleFactor }, use) => {
		const server = await populate(await freshServer());
		const options = { baseURL: server.url, serviceWorkers: 'allow', deviceScaleFactor } as const;
		// WebKit's ordinary contexts keep nothing on disk, so they have no OPFS: it gets a profile.
		const profile =
			browserName === 'webkit' && mkdtempSync(join(process.env[RUN_ENV]!, 'profile-'));
		const context = profile
			? await playwright.webkit.launchPersistentContext(profile, options)
			: await browser.newContext(options);
		try {
			const page = context.pages()[0] ?? (await context.newPage());
			await login(page, server.url, server.username, server.password);
			await use({ server, context, page });
		} finally {
			await context.close();
			if (profile) rmSync(profile, { recursive: true, force: true });
		}
	},
	baseURL: async ({ server }, use) => use(server.url),
	// Unless `loggedIn` is off, the page's context logs in as the owner, as the web app does, and
	// logs out afterwards, unless the test failed: its page then stays as it was for the error
	// context.
	page: async ({ page, server, loggedIn }, use, testInfo) => {
		if (!loggedIn) return use(page);
		await login(page, server.url, server.username, server.password);
		await use(page);
		if (testInfo.status === testInfo.expectedStatus) {
			await page.request.post('/api/v1/auth/logout', { headers: CLIENT });
		}
	}
});
