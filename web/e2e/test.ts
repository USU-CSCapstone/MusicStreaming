// `test` for the end-to-end specs: a real server per worker, and the page logged in unless
// `loggedIn` is off.

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
	type BrowserContext,
	type Locator,
	type Page,
	expect,
	test as base
} from '@playwright/test';
import { PROTOCOL, type Progress } from '../src/lib/catalog/protocol';
import { RUN_ENV, type Launched, type Server, launch, populate, startServer } from './server';

export { expect };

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

/**
 * `library`'s answer to the query `name`, from the catalog's owner. Asked as a reader that is
 * offline asks: the owner waits for an apply under way and answers from the file, where it refuses
 * a reader that is online, which asks the server instead.
 */
export const fromDevice = async <T>(
	page: Page,
	library: string,
	name: string,
	params: object = {}
) => JSON.parse(await ask(page, { type: 'query', library, name, params, offline: true })) as T;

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

/** Waits until the owner says every wanted file is held whole, `total` of them. */
export const downloaded = (page: Page, total: number) =>
	expect
		.poll(() => downloadProgress(page), { timeout: 30_000 })
		.toMatchObject({ active: 0, done: total, total });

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

/**
 * Keeps a list `hash` of `user`'s in the database the app made for the account, as the queue does,
 * once the app has made it, rather than make one of its own (an open that would make one fails);
 * the connection is closed when done, so a deletion is not held up.
 */
export const putList = async (page: Page, user: string, hash: string) => {
	await expect
		.poll(async () =>
			page.evaluate(
				async (name) => (await indexedDB.databases()).some((db) => db.name === name),
				`jewelcase-outbox-${user}`
			)
		)
		.toBe(true);
	await page.evaluate(
		async ({ user, hash }) => {
			const db = await new Promise<IDBDatabase>((resolve, reject) => {
				const request = indexedDB.open(`jewelcase-outbox-${user}`);
				request.onupgradeneeded = () => request.transaction!.abort();
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			try {
				if (!db.objectStoreNames.contains('lists')) throw new Error('the app made no lists store');
				await new Promise<void>((resolve, reject) => {
					const tx = db.transaction('lists', 'readwrite');
					tx.objectStore('lists').put({
						key: hash,
						rev: '',
						owner: '',
						createdAt: 1,
						tries: 0,
						body: '{}'
					});
					tx.oncomplete = () => resolve();
					tx.onerror = () => reject(tx.error);
				});
			} finally {
				db.close();
			}
		},
		{ user, hash }
	);
};

/**
 * The lists kept in the account databases the page holds: the database's name once for each list.
 * Only a database already there is opened, never made: a database that went away since the
 * listing holds no list.
 */
export const listsKept = (page: Page) =>
	page.evaluate(async () => {
		const kept: string[] = [];
		for (const { name } of await indexedDB.databases()) {
			if (!name?.startsWith('jewelcase-outbox-')) continue;
			const db = await new Promise<IDBDatabase | null>((resolve, reject) => {
				const request = indexedDB.open(name);
				request.onupgradeneeded = () => request.transaction!.abort();
				request.onsuccess = () => resolve(request.result);
				request.onerror = () =>
					request.error?.name === 'AbortError' ? resolve(null) : reject(request.error);
			});
			if (!db) continue;
			try {
				if (!db.objectStoreNames.contains('lists')) continue;
				const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
					const request = db.transaction('lists').objectStore('lists').getAllKeys();
					request.onsuccess = () => resolve(request.result);
					request.onerror = () => reject(request.error);
				});
				kept.push(...keys.map(() => name));
			} finally {
				db.close();
			}
		}
		return kept;
	});

/**
 * How long to wait for a signed-out page to reach the login page: it wipes the device's copy of the
 * library first, starting a worker to do it, which on a loaded machine outlasts an assertion's
 * usual 5 s.
 */
export const SIGNED_OUT = { timeout: 20_000 };

/**
 * Waits for what the page animates once, such as a panel sliding in, to finish: a box measured
 * before then may be where the element is passing, not where it comes to rest. An animation has
 * ended when it finishes or its time runs out: Chromium never finishes one on an element skipped
 * as off screen (`content-visibility: auto`), such as a list row's artwork fading in, though its
 * time runs on past the end.
 */
export const settle = (page: Page) =>
	page.evaluate(() =>
		Promise.all(
			document
				.getAnimations()
				.filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
				.map((a) =>
					Promise.race([
						// A cancelled animation rejects; it has ended all the same.
						a.finished.catch(() => {}),
						new Promise<void>((ended) => {
							const check = () => {
								const end = Number(a.effect?.getComputedTiming().endTime);
								if (Number(a.currentTime) >= end) ended();
								else requestAnimationFrame(check);
							};
							check();
						})
					])
				)
		)
	);

/**
 * A finger put down on the middle of `target`, moved `dx` across and `dy` down in steps, and
 * lifted, through the browser's own touch input (the page needs `hasTouch`).
 */
export async function touchStroke(page: Page, target: Locator, dx: number, dy = 0) {
	const box = (await target.boundingBox())!;
	const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	const cdp = await page.context().newCDPSession(page);
	const touch = (type: string, k: number) =>
		cdp.send('Input.dispatchTouchEvent', {
			type,
			touchPoints: type === 'touchEnd' ? [] : [{ x: from.x + dx * k, y: from.y + dy * k }]
		});
	await touch('touchStart', 0);
	for (let k = 1; k <= 8; k++) await touch('touchMove', k / 8);
	await touch('touchEnd', 1);
	await cdp.detach();
}

/**
 * Presses `button`, a New playlist, and names the playlist in place on the page it opens, its
 * title already being edited, as a user does.
 */
export async function newPlaylistNamed(page: Page, button: Locator, title: string) {
	await button.click();
	const field = page.getByRole('textbox', { name: 'Playlist title' });
	await expect(field).toBeFocused();
	await field.fill(title);
	await field.press('Enter');
	await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
}

/** Chooses `item` from the ⋯ menu in the page's header, where a page's own actions are. */
export async function fromHeaderMenu(page: Page, item: string) {
	await page
		.locator('main header')
		.getByRole('button', { name: /^Actions for / })
		.click();
	await page.getByRole('menuitem', { name: item, exact: true }).click();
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
		/**
		 * Whether a `device`'s server is watched (`Server.requests`, `hold`): its origin is then a
		 * pass-through, so the count sees what a worker asks for too; `test.use({ watched: true })`.
		 */
		watched: boolean;
		/**
		 * Starts a server of its own that is not set up, with or without music; stopped after the test.
		 * A `watched` one answers through a pass-through that counts and holds the browser's requests.
		 */
		freshServer: (options?: { music?: boolean; watched?: boolean }) => Promise<Launched>;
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
	watched: [false, { option: true }],
	// eslint-disable-next-line no-empty-pattern -- Playwright reads fixtures from this pattern
	freshServer: async ({}, use) => {
		// Kept from the moment they start launching, so a test that fails mid-launch still stops them.
		const launching: Promise<Launched>[] = [];
		try {
			await use((options) => {
				const pending = launch(options?.music, options?.watched);
				launching.push(pending);
				return pending;
			});
		} finally {
			const settled = await Promise.allSettled(launching);
			await Promise.all(settled.map((r) => r.status === 'fulfilled' && r.value.stop()));
		}
	},
	device: async (
		{ browser, browserName, playwright, freshServer, deviceScaleFactor, watched },
		use
	) => {
		const server = await populate(await freshServer({ watched }));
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

/** The rows selected in the page's song list. */
export const selectedRows = (page: Page) => page.locator('main .track.selected');

/** Removes the selected songs from the playlist open, from a selected row's context menu. */
export async function removeSelected(page: Page) {
	await selectedRows(page).first().click({ button: 'right' });
	await page.getByRole('menuitem', { name: 'Remove from playlist' }).click();
}

/**
 * Opens the queue's switcher in `where`, the queue panel or the phone's player, and gives the
 * dropdown it opens, which lists the kept queues.
 */
export async function openKept(page: Page, where: Locator): Promise<Locator> {
	await where.getByRole('button', { name: /^Queues, now/ }).click();
	const queues = page.getByRole('group', { name: 'Queues' });
	await expect(queues).toBeVisible();
	return queues;
}
