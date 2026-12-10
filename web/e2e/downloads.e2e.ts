import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { artPath } from '../src/lib/downloads/art';
import { path } from '../src/lib/downloads/files';
import type { Seen, Server } from './server';
import {
	ask,
	createPlaylist,
	createUser,
	downloadProgress,
	downloaded,
	expect,
	go,
	login,
	onDevice,
	opfsFile,
	test,
	type Device
} from './test';

// An album kept on the device with the Download button, against a real server, in Chromium,
// Firefox and WebKit: its tracks arrive sealed in OPFS, a reload part-way through goes on from the
// bytes held, they play from the device once the server stops, and a page no service worker
// controls streams instead and keeps them. The art of what is downloaded shows once the server
// stops, though the pages never showed it before. A download is a standing instruction: a
// playlist's, Liked Songs' and an album's follow what they hold, online or offline.
//
// The devices' server is watched: the browser talks to a pass-through that counts and holds its
// requests, because Playwright's WebKit routes do not see a worker's. A count first shows the same
// filter above zero, so one that sees nothing fails.
test.use({ watched: true });

/** The requests for a track's audio. */
const audio = ({ url }: Seen) => /\/tracks\/[^/?]+\/audio(\?|$)/.test(url);
/** The requests for lyrics and waveforms, one or many tracks at a time. */
const extras = ({ url }: Seen) =>
	/\/track-extras\?|\/tracks\/[^/?]+\/(lyrics|waveform)(\?|$)/.test(url);
/** The requests for an image. */
const images = ({ url }: Seen) => /\/images\/[^/?]+/.test(url);

/** Notes, in every page of `context`, the audio element that last played and where it played from. */
const watchAudio = (context: BrowserContext) =>
	context.addInitScript(() => {
		const play = HTMLMediaElement.prototype.play;
		HTMLMediaElement.prototype.play = function () {
			const seen = window as unknown as { audio?: HTMLMediaElement; playedFrom?: string };
			seen.audio = this;
			this.addEventListener('playing', () => (seen.playedFrom = this.currentSrc), { once: true });
			return play.call(this);
		};
	});

/**
 * Where the audio element last reached playing from, once it has, and its time then, or null while
 * it has an error: a browser that cannot output the sound moves its clock a little before failing.
 */
const playing = (page: Page) =>
	page.evaluate(() => {
		const seen = window as unknown as { audio?: HTMLMediaElement; playedFrom?: string };
		return {
			from: seen.playedFrom,
			time: seen.audio?.error ? null : (seen.audio?.currentTime ?? 0)
		};
	});

/** Plays the album shown and waits until its audio, from the URL `from` matches, moves on. */
async function plays(page: Page, from: RegExp) {
	await page.locator('main').getByRole('button', { name: 'Play', exact: true }).click();
	await listening(page, from);
}

/** Waits until the audio element last played from a URL `from` matches, and its clock moves on. */
async function listening(page: Page, from: RegExp) {
	await expect.poll(async () => (await playing(page)).from, { timeout: 15_000 }).toMatch(from);
	const { time } = await playing(page);
	await expect
		.poll(async () => (await playing(page)).time ?? -1)
		.toBeGreaterThan((time ?? Infinity) + 0.5);
}

/**
 * Opens `album` once the library is on the device and a service worker controls
 * the page, and pins it with its Download button.
 */
async function download({ page, context, server }: Device, album: string) {
	await watchAudio(context);
	await page.goto(`/albums/${album}`);
	await expect.poll(() => onDevice(page, server.ids.library), { timeout: 30_000 }).toBe(true);
	await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
	await page.locator('main').getByRole('button', { name: 'Download' }).click();
}

/** The path of `title`'s OPFS file, and the bytes of its source file in the server's library. */
async function track({ server }: Device, title: string, file: string) {
	const user = (await server.api('/me')).id as string;
	return {
		names: path(user, server.ids.library, server.ids.tracks[title]),
		source: readFileSync(join(server.home, 'music', file))
	};
}

test('the installed app’s offline shell holds the lyric worker’s script and the lyric module', async ({
	device
}) => {
	const { page } = device;
	await page.goto('/');
	await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
	const held = await page.evaluate(async () => {
		const shell = (await caches.keys()).find((name) => name.startsWith('shell-'));
		const requests = shell ? await (await caches.open(shell)).keys() : [];
		return requests.map((request) => new URL(request.url).pathname);
	});
	expect(held).toContainEqual(expect.stringMatching(/\/workers\/lyrics-worker-[\w-]+\.js$/));
	// The page's own copy of the module, which the lyric worker is told of: not the build's second
	// copy under `workers/assets`, which the shell leaves out.
	expect(held).toContainEqual(
		expect.stringMatching(/\/immutable\/assets\/jewelcase_core_wasm_bg\.[\w-]+\.wasm$/)
	);
});

test('an album downloaded with its button is held sealed and plays once the server stops', async ({
	device
}) => {
	const { page, server } = device;
	await download(device, server.ids.albums.Signal);
	await downloaded(page, 3);

	// A header, then as many bytes as the source, none of its own: 4 KiB from its middle are not there.
	const { names, source } = await track(
		device,
		'Signal Part 2',
		'Aurora Lane/Signal/Signal Part 2.flac'
	);
	const held = (await opfsFile(page, names))!;
	expect(held.length).toBe(64 + source.length);
	const middle = Math.floor(source.length / 2);
	expect(held.indexOf(source.subarray(middle - 2048, middle + 2048))).toBe(-1);

	await server.halt();
	await expect(page.getByRole('region', { name: 'Player' }).getByText('Offline')).toBeVisible({
		timeout: 15_000
	});
	await plays(page, /\/local\//);
});

test('the lyrics and waveform of a downloaded track show once the server stops', async ({
	device
}) => {
	test.setTimeout(120_000);
	const { page, server } = device;
	await analyzed(server, 'Signal Part 1');
	await download(device, server.ids.albums.Signal);
	await downloaded(page, 3);
	await server.halt();
	await expect(page.getByRole('region', { name: 'Player' }).getByText('Offline')).toBeVisible({
		timeout: 15_000
	});

	await page.getByRole('button', { name: 'Signal Part 1', exact: true }).dblclick();
	const player = page.getByRole('region', { name: 'Player' });
	await player.getByRole('button', { name: 'Lyrics' }).click();
	const panel = page.getByRole('complementary', { name: 'Lyrics' });
	await expect(panel.getByRole('button', { name: 'First line of the song' })).toBeVisible();
	// The analyzed shape, not the plain bar of a track not analyzed.
	await expect(
		player.getByRole('slider', { name: 'Seek' }).locator('svg:not(.plain)')
	).toBeVisible();

	await player.getByRole('button', { name: 'Next' }).click();
	await expect(panel.getByText('No lyrics for this song.')).toBeVisible();
});

/**
 * Waits until the server has analyzed the track titled `title`, which it does some seconds after
 * it starts, giving it its waveform.
 */
async function analyzed(server: Server, title: string) {
	const id = server.ids.tracks[title];
	await expect
		.poll(
			async () =>
				(await server.api(`/libraries/${server.ids.library}/track-extras?ids=${id}`)).items[0]
					.waveform,
			{ timeout: 60_000 }
		)
		.not.toBeNull();
}

/** The lyric matches of the search page shown, each a row with its song's title and lines. */
const lyricMatches = (page: Page) =>
	page
		.locator('main section')
		.filter({ has: page.getByRole('heading', { name: 'Lyrics' }) })
		.getByRole('listitem');

/** What the search page says of lyrics that were not searched, and of lyrics being made ready. */
const notSearched = (page: Page) => page.getByText(/lyrics were not searched on this device/i);
const makingReady = (page: Page) => page.getByText('Lyrics are being made ready to search.');

test('a line of a downloaded song’s lyrics finds it once the server stops, in every tab, and plays the local copy', async ({
	device
}) => {
	test.setTimeout(180_000);
	const { page, context, server } = device;
	const { library, tracks } = server.ids;
	await download(device, server.ids.albums.Signal);
	await downloaded(page, 3);
	await server.halt();
	await expect(page.getByRole('region', { name: 'Player' }).getByText('Offline')).toBeVisible({
		timeout: 15_000
	});

	// The first search of lyrics waits for the device to make them ready; the matches come with no
	// further keystroke.
	await go(page, '/search');
	await expect(page).toHaveURL(/\/search$/);
	const box = page.getByRole('searchbox', { name: 'Search the library' });
	await box.fill('second line');
	await expect(page).toHaveURL(/\/search\?q=second(\+|%20)line/);
	// The notice stays for a second at least; `waitFor` looks often enough to see it.
	await makingReady(page).waitFor();
	await expect(lyricMatches(page)).toHaveText(
		[/Signal Part 1[\s\S]*First line of the song\s*Second line of the song/],
		{ timeout: 60_000 }
	);
	// Every lyric of the library is on the device, so nothing was left out.
	await expect(notSearched(page)).toHaveCount(0);
	await expect(makingReady(page)).toHaveCount(0);

	// Another tab asks the owner's, and shows the same.
	const second = await context.newPage();
	await second.goto('/search?q=second%20line');
	await expect(lyricMatches(second)).toHaveText(
		[/Signal Part 1[\s\S]*First line of the song\s*Second line of the song/],
		{ timeout: 60_000 }
	);
	await expect(notSearched(second)).toHaveCount(0);
	await second.close();

	// Played, the match plays the copy on the device.
	await lyricMatches(page).getByRole('button', { name: 'Signal Part 1', exact: true }).dblclick();
	await listening(page, new RegExp(`/local/${library}/${tracks['Signal Part 1']}`));
});

test('the search of lyrics says that lyrics not downloaded were not searched, where nothing matched', async ({
	device
}) => {
	test.setTimeout(180_000);
	const { page, server } = device;
	// Hearth holds no lyrics, and Signal Part 1's, which the library has, are not downloaded.
	await download(device, server.ids.albums.Hearth);
	await downloaded(page, 1);
	await server.halt();
	await expect(page.getByRole('region', { name: 'Player' }).getByText('Offline')).toBeVisible({
		timeout: 15_000
	});

	await go(page, '/search?q=second%20line&type=lyrics');
	await expect(
		page.locator('main').getByRole('heading', { name: 'No lyrics match “second line”' })
	).toBeVisible({ timeout: 60_000 });
	await expect(notSearched(page)).toBeVisible();
	await expect(makingReady(page)).toHaveCount(0);
});

test('a reload part-way through a file goes on from the bytes held', async ({ device }) => {
	trace(device);
	const { page, server } = device;
	// More than 4096 bytes, in case an engine hands the reader nothing until a larger first part is
	// in; the file (about 14 KB) still has bytes left after it.
	const first = 8192;
	server.hold(audio, first);
	await download(device, server.ids.albums.Hearth);
	// An engine may keep the end of what it was sent back until more arrives (WebKit hands on 7766
	// of the 8192), so where the download goes on from is read from its request, not assumed.
	await expect.poll(async () => (await downloadProgress(page))?.bytes ?? 0).toBeGreaterThan(0);

	await page.reload();
	await downloaded(page, 1);
	const { source } = await track(device, 'Kindling', 'Birch Hollow/Hearth/Kindling.flac');
	const asked = server.seen.filter(audio);
	expect(asked).toHaveLength(2);
	expect(asked[0]).toMatchObject({ range: null, served: first });
	const from = Number(/^bytes=(\d+)-$/.exec(asked[1].range ?? '')?.[1]);
	expect(from).toBeGreaterThan(0);
	expect(from).toBeLessThanOrEqual(first);
	expect(asked[1].served).toBe(source.length - from);
});

test('a hard reload streams and keeps the files', async ({ device, browserName }) => {
	test.skip(
		browserName !== 'chromium',
		'Playwright bypasses the service worker on a reload only through Chromium’s CDP. Manual check: download an album, hard-reload (Shift and reload) and play it: it streams; reload, stop the server and play it: it plays from the device.'
	);
	const { page, context } = device;
	await download(device, device.server.ids.albums.Hearth);
	await downloaded(page, 1);
	const { names } = await track(device, 'Kindling', 'Birch Hollow/Hearth/Kindling.flac');
	const before = await opfsFile(page, names);
	expect(before?.length).toBeGreaterThan(64);
	const local: string[] = [];
	page.on('request', (request) => request.url().includes('/local/') && local.push(request.url()));

	const cdp = await context.newCDPSession(page);
	const loaded = page.waitForEvent('load');
	await cdp.send('Page.reload', { ignoreCache: true });
	await loaded;
	expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();
	await plays(page, /\/api\/v1\//);
	expect(local).toEqual([]);

	await downloaded(page, 1);
	expect(await opfsFile(page, names)).toEqual(before);
});

/**
 * Adds `files` to the library, each a path in it made by ffmpeg from its arguments: written out of
 * the scanner's sight, then moved in whole.
 */
function addToLibrary(server: Server, files: Record<string, string[]>) {
	for (const [file, args] of Object.entries(files)) {
		const made = join(server.home, 'staging', file);
		mkdirSync(dirname(made), { recursive: true });
		execFileSync('ffmpeg', ['-v', 'error', ...args, made]);
		mkdirSync(dirname(join(server.home, 'music', file)), { recursive: true });
		renameSync(made, join(server.home, 'music', file));
	}
}

/** ffmpeg's arguments for a square picture of `color`, `side` pixels wide. */
const picture = (color: string, side: number) => [
	'-f',
	'lavfi',
	'-i',
	`color=c=${color}:s=${side}x${side}`,
	'-frames:v',
	'1'
];

/** ffmpeg's arguments for a second of silence tagged as `title` on `album` by `artist`. */
const song = (title: string, album: string, artist: string) => [
	...['-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '1'],
	...['-metadata', `title=${title}`, '-metadata', `album=${album}`],
	...['-metadata', `artist=${artist}`, '-metadata', `album_artist=${artist}`]
];

/** Waits until the server gives the entity at `path` in the library an image, and answers its key. */
async function imageOf({ server }: Device, path: string, mosaic = false) {
	let key = '';
	await expect
		.poll(
			async () => {
				key = (await server.api(`/libraries/${server.ids.library}${path}`)).image?.id ?? '';
				return mosaic ? key.startsWith('m') : key !== '';
			},
			{ timeout: 30_000 }
		)
		.toBe(true);
	return key;
}

/**
 * Opens a page that shows no art, once the library is on the device and a
 * service worker controls the page, and pins `id` of `kind` through the catalog's owner.
 */
async function pin({ page, server }: Device, kind: string, id: string) {
	await page.goto('/settings/offline');
	await expect.poll(() => onDevice(page, server.ids.library), { timeout: 30_000 }).toBe(true);
	await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
	await ask(page, { type: 'pin', library: server.ids.library, kind, id });
}

/** Waits until both renditions of each of `keys` are held on the device for `user`, the owner's by default. */
async function artHeld(device: Device, keys: string[], user?: string) {
	user ??= (await device.server.api('/me')).id as string;
	for (const key of keys)
		for (const size of [256, 1024])
			await expect
				.poll(() => opfsFile(device.page, artPath(user, device.server.ids.library, key, size)), {
					timeout: 30_000
				})
				.not.toBeNull();
}

/** Stops the server and waits until the app says it is offline. */
async function halt({ page, server }: Device) {
	await server.halt();
	await expect(page.getByRole('region', { name: 'Player' }).getByText('Offline')).toBeVisible({
		timeout: 15_000
	});
}

/** The width of the picture `art` shows, once it has loaded. */
const shownWidth = (art: Locator) =>
	art.locator('img.loaded').evaluate((img: HTMLImageElement) => img.naturalWidth);

test.describe('at a device pixel ratio of 2', () => {
	test.use({ deviceScaleFactor: 2 });

	test('a downloaded album’s cover and its artist’s image show offline from the rendition each size needs', async ({
		device
	}) => {
		test.setTimeout(120_000);
		const { page, server } = device;
		const { albums, artists } = server.ids;
		// Larger than both renditions, which the server never enlarges, so each shows at its own width.
		addToLibrary(server, {
			'Aurora Lane/artist.jpg': picture('blue', 2048),
			'Aurora Lane/Signal/cover.jpg': picture('red', 2048)
		});
		const cover = await imageOf(device, `/albums/${albums.Signal}`);
		const portrait = await imageOf(device, `/artists/${artists['Aurora Lane']}`);
		await pin(device, 'album', albums.Signal);
		await downloaded(page, 3);
		await artHeld(device, [cover, portrait]);
		await halt(device);
		await page.evaluate(() =>
			localStorage.setItem('jewelcase.views', '{"album":"list","artist":"list"}')
		);

		// A header of 200 CSS pixels asks 400 and gets the 1024 rendition; a row of 44 asks 88 and
		// gets the 256 one.
		const header = page.locator('main header');
		await page.goto(`/albums/${albums.Signal}`);
		expect(await shownWidth(header)).toBe(1024);
		await page.goto(`/artists/${artists['Aurora Lane']}`);
		expect(await shownWidth(header)).toBe(1024);
		await page.goto('/albums');
		expect(await shownWidth(page.locator('main a.row', { hasText: 'Signal' }))).toBe(256);
		await page.goto('/artists');
		expect(await shownWidth(page.locator('main a.row', { hasText: 'Aurora Lane' }))).toBe(256);
	});
});

test('a pinned playlist’s mosaic shows offline', async ({ device }) => {
	test.setTimeout(120_000);
	const { page, server } = device;
	const { library } = server.ids;
	// Four albums with pictures of their own, which a playlist of one song from each makes a mosaic of.
	const albums = [
		['North', 'red'],
		['South', 'green'],
		['East', 'blue'],
		['West', 'white']
	];
	addToLibrary(
		server,
		Object.fromEntries(
			albums.flatMap(([album, color]) => [
				[`Cold Coast/${album}/${album} Song.flac`, song(`${album} Song`, album, 'Cold Coast')],
				[`Cold Coast/${album}/cover.jpg`, picture(color, 300)]
			])
		)
	);
	let tracks: Record<string, string> = {};
	await expect
		.poll(
			async () => {
				const { items } = await server.api(`/libraries/${library}/tracks?limit=100`);
				tracks = Object.fromEntries(
					items.map((t: { title: string; id: string }) => [t.title, t.id])
				);
				return albums.every(([album]) => tracks[`${album} Song`]);
			},
			{ timeout: 30_000 }
		)
		.toBe(true);
	const { id } = await server.api(`/libraries/${library}/playlists`, {
		method: 'POST',
		body: {
			title: 'Four Covers',
			items: albums.map(([album]) => ({ type: 'track', id: tracks[`${album} Song`] }))
		}
	});
	const mosaic = await imageOf(device, `/playlists/${id}`, true);
	await pin(device, 'playlist', id);
	await downloaded(page, 4);
	await artHeld(device, [mosaic]);
	await halt(device);

	await page.goto(`/playlists/${id}`);
	await expect(page.locator('main header img.loaded')).toBeVisible();
	// Shown from the device's download: the page never asked for it while the server answered.
	const user = (await page.evaluate(() => caches.keys())).find((name) =>
		name.startsWith('images-')
	);
	const kept = await page.evaluate(
		async (name) => (name ? (await (await caches.open(name)).keys()).map((r) => r.url) : []),
		user
	);
	// The sidebar's small cover of it was fetched and kept with the other pages' pictures; the
	// header's is the one in question.
	expect(
		kept.filter((url) => url.includes(`/images/${mosaic}`) && !url.includes('size=36'))
	).toEqual([]);
});

/** The names of the audio files the device holds, each as its path in OPFS. */
const audioFiles = (page: Page) =>
	page.evaluate(async () => {
		const found: string[] = [];
		/** Adds the files under `dir`, at `path`, to `found`. */
		const walk = async (dir: FileSystemDirectoryHandle, path: string) => {
			for await (const [name, handle] of (
				dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }
			).entries()) {
				if (handle.kind === 'directory')
					await walk(handle as FileSystemDirectoryHandle, `${path}/${name}`);
				else found.push(`${path}/${name}`);
			}
		};
		const root = await navigator.storage.getDirectory();
		await walk(await root.getDirectoryHandle('audio'), 'audio').catch(() => {});
		return found.sort();
	});

test('a song added to a downloaded playlist is downloaded, and one removed is freed once the server has the removal', async ({
	device
}) => {
	test.setTimeout(120_000);
	trace(device);
	const { page, server } = device;
	const mix = await createPlaylist(server, 'Kept Mix', ['Kindling']);
	await pin(device, 'playlist', mix);
	await downloaded(page, 1);

	await go(page, `/albums/${server.ids.albums.Signal}`);
	await page.getByRole('button', { name: 'Actions for Signal Part 2' }).click();
	await page.getByRole('menuitem', { name: /Kept Mix/ }).click();
	await downloaded(page, 2);
	const { names } = await track(device, 'Signal Part 2', 'Aurora Lane/Signal/Signal Part 2.flac');
	expect(await opfsFile(page, names)).not.toBeNull();

	// The removal's request waits, so the device has made it and the server has not answered.
	const patch = ({ method, url }: Seen) =>
		method === 'PATCH' && url.split('?')[0].endsWith(`/playlists/${mix}`);
	const patched = server.requests(patch);
	const release = server.hold(patch);
	await go(page, `/playlists/${mix}`);
	// The album's page has a row of the same name until the playlist's is shown, where a click plays.
	await expect(page.getByRole('heading', { name: 'Kept Mix' })).toBeVisible();
	await page.getByRole('button', { name: 'Signal Part 2', exact: true }).click();
	await page
		.getByRole('toolbar', { name: 'Selected songs' })
		.getByRole('button', { name: 'Remove' })
		.click();
	await expect.poll(() => server.requests(patch)).toBe(patched + 1);
	await expect.poll(() => downloadProgress(page)).toMatchObject({ done: 1, total: 1 });
	// Time for a deletion pass, which must not take the file yet.
	await page.waitForTimeout(1000);
	expect(await opfsFile(page, names)).not.toBeNull();

	release();
	await expect.poll(() => opfsFile(page, names), { timeout: 30_000 }).toBeNull();
	const items = await server.api(`/libraries/${server.ids.library}/playlists/${mix}/items`);
	expect(items.items.map((item: { track: { title: string } }) => item.track.title)).toEqual([
		'Kindling'
	]);
});

test('with Liked Songs downloaded, a song liked offline is wanted before the server hears of it', async ({
	device,
	browserName
}) => {
	test.setTimeout(120_000);
	const { page, server } = device;
	const { library, albums, tracks } = server.ids;
	const liked = (await server.api(`/libraries/${library}/playlists?limit=100`)).items.find(
		(playlist: { kind: string }) => playlist.kind === 'liked'
	).id as string;
	await pin(device, 'playlist', liked);

	// WebKit is kept online with the server stopped: a page it reloads offline never loads (A7).
	if (browserName === 'webkit') await halt(device);
	else await page.getByRole('switch', { name: 'Work offline' }).check();
	await go(page, `/albums/${albums.Hearth}`);
	await page.getByRole('button', { name: 'Like “Kindling”' }).click();
	await expect.poll(() => downloadProgress(page)).toMatchObject({ done: 0, total: 1 });

	if (browserName === 'webkit') await server.restart();
	else {
		await go(page, '/settings/offline');
		await page.getByRole('switch', { name: 'Work offline' }).uncheck();
	}
	await downloaded(page, 1);
	await expect
		.poll(async () => (await server.api(`/libraries/${library}/tracks/${tracks.Kindling}`)).liked)
		.toBe(true);
});

test('a downloaded playlist deleted and undone keeps its pin and every file, and nothing is downloaded again', async ({
	device
}) => {
	test.setTimeout(120_000);
	trace(device);
	const { page, server } = device;
	const mix = await createPlaylist(server, 'Kept Mix', ['Kindling', 'Signal Part 1']);
	await pin(device, 'playlist', mix);
	await downloaded(page, 2);
	const files = await audioFiles(page);
	expect(files).toHaveLength(2);
	expect(server.requests(audio)).toBe(2);

	await go(page, `/playlists/${mix}`);
	await page.getByRole('button', { name: 'Delete playlist' }).click();
	await expect(page.getByRole('status')).toHaveText(/Deleted “Kept Mix”/);
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(page.locator('main').getByRole('link', { name: /Kept Mix/ })).toBeVisible();
	// Time for the rebase that brings it back, and for a deletion pass after it.
	await page.waitForTimeout(2000);

	await downloaded(page, 2);
	const summary = JSON.parse(
		await ask(page, { type: 'downloadsSummary', library: server.ids.library })
	);
	expect(summary).toMatchObject({ wanted: 2, wantedDone: 2 });
	expect(await audioFiles(page)).toEqual(files);
	expect(server.requests(audio)).toBe(2);
	expect((await server.api(`/libraries/${server.ids.library}/playlists/${mix}`)).id).toBe(mix);
});

test('a song a scan adds to a downloaded album is downloaded', async ({ device }) => {
	test.setTimeout(120_000);
	const { page, server } = device;
	await pin(device, 'album', server.ids.albums.Hearth);
	await downloaded(page, 1);

	addToLibrary(server, {
		'Birch Hollow/Hearth/Embers.flac': song('Embers', 'Hearth', 'Birch Hollow')
	});
	await downloaded(page, 2);
	const user = (await server.api('/me')).id as string;
	const { items } = await server.api(`/libraries/${server.ids.library}/tracks?limit=100`);
	const embers = items.find((t: { title: string }) => t.title === 'Embers').id as string;
	expect(await opfsFile(page, path(user, server.ids.library, embers))).not.toBeNull();
});

/** A user on the device's server who reaches its library, as whom the device's page is signed in. */
async function asUser({ page, server }: Device) {
	const user = await createUser(server, [server.ids.library]);
	await login(page, server.url, user.username, user.password);
	return user;
}

/** Logs in on the login page, as a person does. */
async function logIn(page: Page, username: string, password: string) {
	await page.getByLabel('Username').fill(username);
	await page.getByLabel('Password').fill(password);
	await page.getByRole('button', { name: 'Log in' }).click();
}

/**
 * The OPFS files of the page's origin, the catalog's pool included, that hold any of `needles`:
 * each as its path and the index of the needle.
 */
const holding = (page: Page, needles: Uint8Array[]) =>
	page.evaluate(
		async (needles) => {
			/** Whether `bytes` hold `needle` anywhere. */
			const has = (bytes: Uint8Array, needle: number[]) => {
				for (let at = bytes.indexOf(needle[0]); at !== -1; at = bytes.indexOf(needle[0], at + 1))
					if (needle.every((byte, i) => bytes[at + i] === byte)) return true;
				return false;
			};
			const found: string[] = [];
			const walk = async (dir: FileSystemDirectoryHandle, path: string) => {
				for await (const [name, handle] of (
					dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }
				).entries()) {
					if (handle.kind === 'directory')
						await walk(handle as FileSystemDirectoryHandle, `${path}/${name}`);
					else {
						const file = await (handle as FileSystemFileHandle).getFile();
						const bytes = new Uint8Array(await file.arrayBuffer());
						for (const [i, needle] of needles.entries())
							if (has(bytes, needle)) found.push(`${path}/${name} holds ${i}`);
					}
				}
			};
			await walk(await navigator.storage.getDirectory(), '');
			return found;
		},
		needles.map((needle) => [...needle])
	);

/** The users the device keeps a download key for, without making the keys' database. */
const keyUsers = (page: Page) =>
	page.evaluate(async () => {
		const names = (await indexedDB.databases()).map((db) => db.name);
		if (!names.includes('jewelcase-keys')) return [];
		return new Promise<string[]>((resolve, reject) => {
			const request = indexedDB.open('jewelcase-keys');
			request.onerror = () => reject(request.error);
			request.onsuccess = () => {
				const db = request.result;
				const keys = db.transaction('keys').objectStore('keys').getAllKeys();
				keys.onsuccess = () => {
					db.close();
					resolve(keys.result.map(String).filter((key) => !key.startsWith('#')));
				};
			};
		});
	});

/**
 * What a download left readable outside its sealed files: each URL the engine asked `server` for
 * (a track's audio, the extras, art at the two sizes it keeps) that the browser's own cache still
 * answers with no request made, and each `/api/` answer a cache of the page's origin holds.
 */
async function unsealed(page: Page, server: Server) {
	const engine = /\/tracks\/[^/?]+\/audio\?|\/track-extras\?|\/images\/[^/?]+\?size=(256|1024)$/;
	const asked = [...new Set(server.seen.map(({ url }) => url).filter((url) => engine.test(url)))];
	// Both were asked for, so a filter that sees nothing fails.
	expect(asked.filter((url) => url.includes('/audio?'))).not.toEqual([]);
	expect(asked.filter((url) => url.includes('/track-extras?'))).not.toEqual([]);
	return page.evaluate(async (asked) => {
		const found: string[] = [];
		for (const url of asked) {
			const status = await fetch(url, { cache: 'only-if-cached', mode: 'same-origin' }).then(
				(response) => response.status,
				() => 0
			);
			if (status === 200) found.push(`the browser’s cache answers ${url}`);
		}
		for (const name of await caches.keys())
			for (const { url } of await (await caches.open(name)).keys())
				if (url.includes('/api/')) found.push(`${name} holds ${url}`);
		return found;
	}, asked);
}

/** What [`trace`](#trace) has noted, read out once the test is over; null when nothing is traced. */
let traced: (() => Promise<string[]>) | null = null;

/**
 * Notes, from now on, what the pages of `device` log and where they go, every answer about a key or
 * a local track (with its reason) and every `401`; at the end, the audio element's state, the key
 * records and what local storage holds. Printed only if the test fails, by the `afterEach` below.
 */
function trace({ context, server }: Device) {
	const start = Date.now();
	const lines: string[] = [];
	const note = (line: string) => lines.push(`${String(Date.now() - start).padStart(6)} ${line}`);
	const watch = (page: Page) => {
		page.on('console', (message) => note(`console.${message.type()} ${message.text()}`));
		page.on('pageerror', (error) => note(`pageerror ${error.message}`));
		page.on('framenavigated', (frame) => {
			if (frame === page.mainFrame()) note(`navigated ${frame.url()}`);
		});
	};
	context.pages().forEach(watch);
	context.on('page', watch);
	context.on('response', (response) => {
		const url = response.url();
		if (!/\/local\/|download-key|track-extras|\/lyrics/.test(url) && response.status() !== 401)
			return;
		const headers = response.headers();
		const range = response.request().headers()['range'] ?? '-';
		note(
			`${response.request().method()} ${url} ${response.status()} reason=${headers['x-jewelcase-reason'] ?? '-'} range=${range} sw=${response.fromServiceWorker()}`
		);
	});
	context.on('requestfailed', (request) => {
		if (/\/local\/|download-key/.test(request.url()))
			note(`failed ${request.url()} ${request.failure()?.errorText}`);
	});
	traced = async () => {
		// What the pass-through saw, in the order it saw it, but for the app's own files.
		for (const { method, url, range, served } of server.seen) {
			if (!url.startsWith('/_app/'))
				note(`seen ${method} ${url} range=${range ?? '-'} served=${served}`);
		}
		const page = context.pages().at(-1);
		if (!page) return lines;
		const audio = await page
			.evaluate(() => {
				const audio = (window as unknown as { audio?: HTMLMediaElement }).audio;
				return (
					audio && {
						src: audio.currentSrc,
						time: audio.currentTime,
						paused: audio.paused,
						readyState: audio.readyState,
						networkState: audio.networkState,
						error: audio.error && { code: audio.error.code, message: audio.error.message }
					}
				);
			})
			.catch(String);
		note(`audio ${JSON.stringify(audio)}`);
		// The track the player is at, and what it says of the connection.
		const player = await page
			.getByRole('region', { name: 'Player' })
			.innerText({ timeout: 1000 })
			.catch(String);
		note(`player ${JSON.stringify(player)}`);
		note(`progress ${JSON.stringify(await downloadProgress(page).catch(String))}`);
		note(`keys ${JSON.stringify(await keyUsers(page).catch(String))}`);
		const stored = await page
			.evaluate(() =>
				Object.entries(localStorage).map(([key, value]) => `${key}=${value.slice(0, 120)}`)
			)
			.catch(String);
		note(`localStorage ${JSON.stringify(stored)}`);
		return lines;
	};
}

test.afterEach(async ({ browserName }, testInfo) => {
	const lines = await traced?.();
	traced = null;
	if (lines && testInfo.status !== testInfo.expectedStatus)
		console.log(`[${browserName}] ${testInfo.title}\n${lines.join('\n')}`);
});

/** The bytes of `text` as UTF-8. */
const utf8 = (text: string) => new TextEncoder().encode(text);

/** The server's ends of a session that keep the device's downloads, by how the test makes them. */
const ENDS = {
	'a password change on another device': async (
		server: Server,
		user: { id: string; username: string; password: string },
		password: string
	) => {
		const session = await fetch(`${server.direct}/api/v1/auth/login`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				username: user.username,
				password: user.password,
				device: { name: 'Another device', type: 'desktop' }
			})
		});
		const { token } = (await session.json()) as { token: string };
		const changed = await fetch(`${server.direct}/api/v1/me/password`, {
			method: 'PUT',
			headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({ currentPassword: user.password, newPassword: password })
		});
		expect(changed.status).toBe(204);
	},
	'a reset link redeemed elsewhere': async (
		server: Server,
		user: { id: string },
		password: string
	) => {
		const { code } = await server.api(`/admin/users/${user.id}/password-reset`, {
			method: 'POST',
			body: { password: server.password }
		});
		const redeemed = await fetch(`${server.direct}/api/v1/auth/password-resets/redeem`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ code, password })
		});
		expect(redeemed.status).toBe(204);
	}
};

for (const [end, signOut] of Object.entries(ENDS)) {
	test(`after ${end}, the device keeps its downloads sealed with no key, and the account signed in again plays them and shows their cover, lyrics and waveform with no request for any`, async ({
		device
	}) => {
		test.setTimeout(180_000);
		trace(device);
		const { page, context, server } = device;
		const { library, albums, tracks } = server.ids;
		// Noise, so a run of its bytes is found nowhere else by chance.
		addToLibrary(server, {
			'Aurora Lane/Signal/cover.jpg': [
				...['-f', 'lavfi', '-i', 'color=c=red:s=600x600,noise=alls=100:allf=u'],
				...['-frames:v', '1']
			]
		});
		const cover = await imageOf(device, `/albums/${albums.Signal}`);
		await analyzed(server, 'Signal Part 1');
		const user = await asUser(device);
		await watchAudio(context);
		await pin(device, 'album', albums.Signal);
		await downloaded(page, 3);
		await artHeld(device, [cover], user.id);
		const rendition = await (
			await page.request.get(`/api/v1/libraries/${library}/images/${cover}?size=256`)
		).body();

		const password = `e2e-${randomUUID()}`;
		await signOut(server, user, password);
		await expect(page).toHaveURL(/\/login(\?|$)/, { timeout: 15_000 });
		// The form shows only once the wipe's reload has come: read the device after it.
		await expect(page.getByLabel('Username')).toBeVisible({ timeout: 15_000 });

		// Ciphertext, and no key: no file holds a run of the track, the cover or a lyric line.
		const names = path(user.id, library, tracks['Signal Part 2']);
		expect(await opfsFile(page, names)).not.toBeNull();
		const source = readFileSync(
			join(server.home, 'music', 'Aurora Lane/Signal/Signal Part 2.flac')
		);
		const middle = Math.floor(source.length / 2);
		const art = Math.floor(rendition.length / 2);
		expect(
			await holding(page, [
				source.subarray(middle - 2048, middle + 2048),
				rendition.subarray(art - 32, art + 32),
				utf8('First line of the song')
			])
		).toEqual([]);
		expect(await keyUsers(page)).toEqual([]);
		expect(await unsealed(page, server)).toEqual([]);

		// The same account signs in again, as the same device.
		const held = {
			audio: server.requests(audio),
			extras: server.requests(extras),
			images: server.requests(images)
		};
		for (const count of Object.values(held)) expect(count).toBeGreaterThan(0);
		await logIn(page, user.username, password);
		await expect(page).not.toHaveURL(/\/login(\?|$)/);
		await expect.poll(() => onDevice(page, library), { timeout: 30_000 }).toBe(true);
		await go(page, `/albums/${albums.Signal}`);
		await expect(page.locator('main header img.loaded')).toBeVisible();
		// Shown from the device's download: the image cache, which keeps what the server answers, has
		// none of it.
		const kept = await page.evaluate(
			async (name) => (await (await caches.open(name)).keys()).map((r) => r.url),
			`images-${user.id}`
		);
		expect(kept.filter((url) => url.includes(`/images/${cover}`))).toEqual([]);

		await page.getByRole('button', { name: 'Signal Part 1', exact: true }).dblclick();
		await expect
			.poll(async () => (await playing(page)).from, { timeout: 15_000 })
			.toMatch(/\/local\//);
		const player = page.getByRole('region', { name: 'Player' });
		await player.getByRole('button', { name: 'Lyrics' }).click();
		const panel = page.getByRole('complementary', { name: 'Lyrics' });
		await expect(panel.getByRole('button', { name: 'First line of the song' })).toBeVisible();
		await expect(
			player.getByRole('slider', { name: 'Seek' }).locator('svg:not(.plain)')
		).toBeVisible();
		expect({
			audio: server.requests(audio),
			extras: server.requests(extras),
			images: server.requests(images)
		}).toEqual(held);
	});
}

/** Suspends or restores `user`, as an admin does on the accounts page. */
const setStatus = (server: Server, user: { id: string }, status: 'suspended' | 'active') =>
	server.api(`/admin/users/${user.id}/status`, { method: 'PUT', body: { status } });

for (const open of [true, false]) {
	test(`a suspension ${open ? 'heard by the open app' : 'first met by a request, the app closed when it came,'} keeps the downloads, and the restored account plays them without downloading them again`, async ({
		device
	}) => {
		test.setTimeout(120_000);
		trace(device);
		const { context, server } = device;
		let { page } = device;
		const user = await asUser(device);
		await watchAudio(context);
		await pin(device, 'album', server.ids.albums.Hearth);
		await downloaded(page, 1);
		const files = await audioFiles(page);
		expect(files).toHaveLength(1);

		// A blank page is opened before the app's closes: WebKit's browser crashed opening one in a
		// context left with no page.
		const next = open ? page : await context.newPage();
		if (!open) await page.close();
		await setStatus(server, user, 'suspended');
		if (!open) {
			page = next;
			await page.goto(`/albums/${server.ids.albums.Hearth}`);
		}
		await expect(page).toHaveURL(/\/login(\?|$)/, { timeout: 15_000 });
		// The form shows only once the wipe's reload has come: read the device after it.
		await expect(page.getByLabel('Username')).toBeVisible({ timeout: 15_000 });
		expect(await audioFiles(page)).toEqual(files);
		expect(await keyUsers(page)).toEqual([]);

		await setStatus(server, user, 'active');
		const downloads = server.requests(audio);
		expect(downloads).toBeGreaterThan(0);
		await logIn(page, user.username, user.password);
		await expect(page).not.toHaveURL(/\/login(\?|$)/);
		await expect.poll(() => onDevice(page, server.ids.library), { timeout: 30_000 }).toBe(true);
		await go(page, `/albums/${server.ids.albums.Hearth}`);
		await plays(page, /\/local\//);
		expect(server.requests(audio)).toBe(downloads);
		expect(await audioFiles(page)).toEqual(files);
	});
}

test('another account signing in on a device holding kept downloads finds no file of the first', async ({
	device
}) => {
	test.setTimeout(120_000);
	const { page, server } = device;
	addToLibrary(server, { 'Birch Hollow/Hearth/cover.jpg': picture('green', 300) });
	const cover = await imageOf(device, `/albums/${server.ids.albums.Hearth}`);
	const user = await asUser(device);
	await pin(device, 'album', server.ids.albums.Hearth);
	await downloaded(page, 1);
	await artHeld(device, [cover], user.id);
	await setStatus(server, user, 'suspended');
	await expect(page).toHaveURL(/\/login(\?|$)/, { timeout: 15_000 });
	// The form shows only once the wipe's reload has come: read the device after it.
	await expect(page.getByLabel('Username')).toBeVisible({ timeout: 15_000 });
	expect(await holding(page, [utf8(`dl-${user.id}-`)])).not.toEqual([]);

	await logIn(page, server.username, server.password);
	await expect(page).not.toHaveURL(/\/login(\?|$)/);
	await expect.poll(() => onDevice(page, server.ids.library), { timeout: 30_000 }).toBe(true);
	// A page the service worker leaves to the server, so no app holds the catalog's pool.
	await page.goto('/api/v1/server');
	await expect
		.poll(() => holding(page, [utf8(`dl-${user.id}-`), utf8(`audio/${user.id}`)]), {
			timeout: 10_000
		})
		.toEqual([]);
	expect(
		await page.evaluate(async () => {
			const root = await navigator.storage.getDirectory();
			const users = async (top: string) => {
				const found: string[] = [];
				try {
					for await (const name of (await root.getDirectoryHandle(top)).keys()) found.push(name);
				} catch {
					// None.
				}
				return found;
			};
			return { audio: await users('audio'), art: await users('art') };
		})
	).toEqual({ audio: [], art: [] });
});

for (const offline of [false, true]) {
	test(`logging out ${offline ? 'offline' : 'online'} removes the downloads, their sidecars, the catalog and the key`, async ({
		device,
		browserName
	}) => {
		test.setTimeout(120_000);
		const { page, server } = device;
		const owner = (await server.api('/me')).id as string;
		await pin(device, 'album', server.ids.albums.Hearth);
		await downloaded(page, 1);
		expect(await audioFiles(page)).toHaveLength(1);

		// WebKit is kept online with the server stopped: a page it reloads offline never loads (A7).
		if (offline && browserName === 'webkit') await halt(device);
		else if (offline) await page.getByRole('switch', { name: 'Work offline' }).check();
		await go(page, '/settings/profile');
		await page.getByRole('main').getByRole('button', { name: 'Log out', exact: true }).click();
		await expect(page).toHaveURL(/\/login(\?|$)/, { timeout: 15_000 });
		// The form shows only once the wipe's reload has come: read the device after it.
		await expect(page.getByLabel('Username')).toBeVisible({ timeout: 15_000 });

		expect(await audioFiles(page)).toEqual([]);
		expect(await keyUsers(page)).toEqual([]);
		expect(await holding(page, [utf8(`dl-${owner}-`), utf8(`lib-${server.ids.library}-`)])).toEqual(
			[]
		);
		expect(await unsealed(page, server)).toEqual([]);
	});
}

/** A link for `account` to set its password, as an admin's reset makes it, as a path of the app. */
async function resetLink(server: Server, account: { id: string }) {
	const { code } = await server.api(`/admin/users/${account.id}/password-reset`, {
		method: 'POST',
		body: { password: server.password }
	});
	return `/reset#${code}`;
}

test('a reset link opened on the device signed in as its own account is redeemed there and keeps the downloads, and another account’s link asks for a sign-out', async ({
	device
}) => {
	test.setTimeout(120_000);
	trace(device);
	const { page, context, server } = device;
	const user = await asUser(device);
	await watchAudio(context);
	await pin(device, 'album', server.ids.albums.Hearth);
	await downloaded(page, 1);
	const files = await audioFiles(page);
	expect(files).toHaveLength(1);

	const other = await createUser(server, [server.ids.library]);
	await page.goto(await resetLink(server, other));
	await expect(page.getByText(/Sign out first to use this link\./)).toBeVisible();
	await expect(page.getByLabel('New password again')).toHaveCount(0);

	await page.goto('/settings/profile');
	await page.goto(await resetLink(server, user));
	const password = `e2e-${randomUUID()}`;
	await page.getByLabel('New password', { exact: true }).fill(password);
	await page.getByLabel('New password again').fill(password);
	await page.getByRole('button', { name: 'Change password' }).click();
	await expect(page).toHaveURL(/\/login\?reset=1/);
	await expect(page.getByText('Your password was changed')).toBeVisible();
	expect(await audioFiles(page)).toEqual(files);
	expect(await keyUsers(page)).toEqual([]);

	const downloads = server.requests(audio);
	expect(downloads).toBeGreaterThan(0);
	await logIn(page, user.username, password);
	await expect(page).not.toHaveURL(/\/login(\?|$)/);
	await expect.poll(() => onDevice(page, server.ids.library), { timeout: 30_000 }).toBe(true);
	await go(page, `/albums/${server.ids.albums.Hearth}`);
	await plays(page, /\/local\//);
	expect(server.requests(audio)).toBe(downloads);
});

/**
 * Gives the server a second library holding one song, and answers its ID and its album's. The API
 * makes no library, so it is written into the database while the server is down, and the server
 * scans it as it starts again.
 */
async function secondLibrary(server: Server) {
	const music = join(server.home, 'music2');
	mkdirSync(music);
	execFileSync('ffmpeg', [
		...['-v', 'error', ...song('Far Song', 'Far Album', 'Far Artist')],
		join(music, 'far.flac')
	]);
	const id = '777000000001';
	await server.halt();
	const db = new DatabaseSync(join(server.home, 'data/state/jewelcase.db'));
	try {
		db.prepare("INSERT INTO libraries (id, name, created_at) VALUES (?, 'Far', ?)").run(
			BigInt(id),
			Date.now()
		);
		db.prepare(
			'INSERT INTO library_roots (id, library_id, path, created_at) VALUES (?, ?, ?, ?)'
		).run(777000000002n, BigInt(id), realpathSync(music), Date.now());
	} finally {
		db.close();
	}
	await server.restart();
	const session = await fetch(`${server.direct}/api/v1/auth/login`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			username: server.username,
			password: server.password,
			device: { name: 'E2E harness', type: 'desktop' }
		})
	});
	const { token } = (await session.json()) as { token: string };
	// The server builds the library's device catalog at its first request, answering `503` until
	// then, which a device waits out for 30 s.
	await expect
		.poll(
			async () => {
				const res = await fetch(`${server.direct}/api/v1/libraries/${id}/catalog`, {
					headers: { Authorization: `Bearer ${token}` }
				});
				await res.body?.cancel();
				return res.status;
			},
			{ timeout: 60_000 }
		)
		.toBe(200);
	let album = '';
	await expect
		.poll(async () => (album = (await server.api(`/libraries/${id}/albums`)).items[0]?.id ?? ''), {
			timeout: 30_000
		})
		.not.toBe('');
	return { id, album };
}

test('a library an admin revokes while the app is open loses its sidecar, audio and art without a reload, and the other library keeps its downloads', async ({
	device
}) => {
	test.setTimeout(180_000);
	const { page, server } = device;
	const { library, albums } = server.ids;
	const far = await secondLibrary(server);
	addToLibrary(server, { 'Birch Hollow/Hearth/cover.jpg': picture('green', 300) });
	const cover = await imageOf(device, `/albums/${albums.Hearth}`);
	const user = await asUser(device);
	await server.api(`/admin/users/${user.id}/libraries`, {
		method: 'PUT',
		body: { libraryIds: [library, far.id] }
	});
	await pin(device, 'album', albums.Hearth);
	await expect.poll(() => onDevice(page, far.id), { timeout: 30_000 }).toBe(true);
	await ask(page, { type: 'pin', library: far.id, kind: 'album', id: far.album });
	await downloaded(page, 2);
	await artHeld(device, [cover], user.id);
	const of = (id: string) =>
		audioFiles(page).then((files) => files.filter((f) => f.startsWith(`audio/${user.id}/${id}/`)));
	expect(await of(library)).toHaveLength(1);
	const kept = await of(far.id);
	expect(kept).toHaveLength(1);
	await page.evaluate(() => ((window as { stayed?: boolean }).stayed = true));

	await server.api(`/admin/users/${user.id}/libraries`, {
		method: 'PUT',
		body: { libraryIds: [far.id] }
	});
	await expect.poll(() => of(library), { timeout: 15_000 }).toEqual([]);
	for (const size of [256, 1024])
		await expect
			.poll(() => opfsFile(page, artPath(user.id, library, cover, size)), { timeout: 15_000 })
			.toBeNull();
	expect(await page.evaluate(() => (window as { stayed?: boolean }).stayed)).toBe(true);
	expect(await of(far.id)).toEqual(kept);

	// A page the service worker leaves to the server, so no app holds the catalog's pool.
	await page.goto('/api/v1/server');
	expect(await holding(page, [utf8(`dl-${user.id}-${library}.`)])).toEqual([]);
	expect(await holding(page, [utf8(`dl-${user.id}-${far.id}.`)])).not.toEqual([]);
});

/** What each kind of entity is downloaded from, where it is shown, and how many files it holds. */
const surfaces = [
	{ kind: 'track', files: 1, path: (s: Server) => `/albums/${s.ids.albums.Signal}` },
	{ kind: 'album', files: 3, path: (s: Server) => `/albums/${s.ids.albums.Signal}` },
	{ kind: 'artist', files: 3, path: (s: Server) => `/artists/${s.ids.artists['Aurora Lane']}` },
	{ kind: 'playlist', files: 2, path: (_: Server, mix: string) => `/playlists/${mix}` },
	{ kind: 'library', files: 4, path: () => '/songs' }
];

for (const { kind, files, path: at } of surfaces) {
	test(`a ${kind} is downloaded and removed from the interface, its files freed at once`, async ({
		device
	}) => {
		test.setTimeout(120_000);
		trace(device);
		const { page, server } = device;
		const mix = await createPlaylist(server, 'Kept Mix', ['Kindling', 'Signal Part 2']);
		await page.goto(at(server, mix));
		await expect.poll(() => onDevice(page, server.ids.library), { timeout: 30_000 }).toBe(true);
		await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
		const main = page.locator('main');

		// A song's actions are on its row; the others', in the header, beside Play. The library is
		// downloaded from its menu, having no button of its own.
		const actions =
			kind === 'track'
				? main.getByRole('button', { name: 'Actions for Signal Part 2' })
				: main.getByRole('button', { name: /^Actions for / }).first();
		if (kind === 'track' || kind === 'library') {
			await actions.click();
			await page.getByRole('menuitem', { name: /^Download/ }).click();
		} else {
			await main.getByRole('button', { name: 'Download', exact: true }).click();
		}
		await downloaded(page, files);
		expect(await audioFiles(page)).toHaveLength(files);

		await actions.click();
		await page.getByRole('menuitem', { name: 'Remove download' }).click();
		await expect.poll(() => audioFiles(page), { timeout: 10_000 }).toEqual([]);
	});
}

test('an album’s state shows on its header, its rows and its card, follows its files without a reload, and goes with its removal', async ({
	device
}) => {
	test.setTimeout(120_000);
	trace(device);
	const { page, server } = device;
	await download(device, server.ids.albums.Signal);
	await page.evaluate(() => ((window as { stayed?: boolean }).stayed = true));
	const main = page.locator('main');
	const header = main.locator('header');

	// Asked for as soon as the pin lands, then following the files; the owner's own progress says when.
	await expect(header.getByText(/^(Waiting to download|Downloading|Downloaded)$/)).toBeVisible();
	await downloaded(page, 3);
	await expect(header.getByText('Downloaded', { exact: true })).toBeVisible();
	await expect(main.locator('li.track').filter({ hasText: 'Downloaded' })).toHaveCount(3);
	await expect(main.getByRole('button', { name: 'Remove download' })).toBeVisible();
	await expect(main.getByRole('button', { name: 'Download', exact: true })).toHaveCount(0);

	// The albums list is another page of the same app, and its card says so.
	await page.getByRole('link', { name: 'Albums', exact: true }).first().click();
	await expect(main.getByRole('link', { name: /^Signal/ })).toContainText('Downloaded');
	expect(await page.evaluate(() => (window as { stayed?: boolean }).stayed)).toBe(true);

	await page.goBack();
	await main.getByRole('button', { name: 'Remove download' }).click();
	await expect(header.getByText(/Downloaded|Downloading|Waiting to download/)).toHaveCount(0);
	await expect(main.locator('li.track').filter({ hasText: 'Downloaded' })).toHaveCount(0);
	await expect(main.getByRole('button', { name: 'Download', exact: true })).toBeVisible();
});

test('an album’s pin is listed on Offline and downloads with its song count, and removing it there frees its files', async ({
	device
}) => {
	test.setTimeout(120_000);
	trace(device);
	const { page, server } = device;
	await download(device, server.ids.albums.Signal);
	await downloaded(page, 3);
	expect(await audioFiles(page)).toHaveLength(3);

	await page.goto('/settings/offline');
	const section = page.getByRole('region', { name: 'Downloads' });
	const row = section.getByRole('listitem').filter({ hasText: 'Signal' });
	await expect(row).toContainText('3 songs');

	await row.getByRole('button', { name: 'Remove download of Signal' }).click();
	await expect(row).toHaveCount(0);
	await expect.poll(() => audioFiles(page), { timeout: 10_000 }).toEqual([]);
});

/** The row of the song `title` in the list shown. */
const rowOf = (page: Page, title: string) =>
	page.locator('main li.track').filter({ hasText: title });

test('offline, a queue of mixed songs plays only the downloaded ones, in order, with no message, and says why the rest do not', async ({
	device
}) => {
	test.setTimeout(120_000);
	trace(device);
	const { page, server } = device;
	const { library, albums, tracks } = server.ids;
	await watchAudio(device.context);
	await page.goto(`/albums/${albums.Signal}`);
	await expect.poll(() => onDevice(page, library), { timeout: 30_000 }).toBe(true);
	await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
	for (const title of ['Signal Part 1', 'Signal Remix']) {
		await page.getByRole('button', { name: `Actions for ${title}` }).click();
		await page.getByRole('menuitem', { name: /^Download/ }).click();
	}
	await downloaded(page, 2);

	await go(page, '/settings/offline');
	await page.getByRole('switch', { name: 'Work offline' }).check();
	await go(page, `/albums/${albums.Signal}`);
	await expect(rowOf(page, 'Signal Part 2')).toContainText('Not on this device');
	await expect(rowOf(page, 'Signal Part 1')).not.toContainText('Not on this device');
	await expect(rowOf(page, 'Signal Remix')).not.toContainText('Not on this device');

	await plays(page, new RegExp(`/local/${library}/${tracks['Signal Part 1']}`));
	await page.getByRole('region', { name: 'Player' }).getByRole('button', { name: 'Next' }).click();
	await listening(page, new RegExp(`/local/${library}/${tracks['Signal Remix']}`));

	// Nothing said of the song passed over.
	await expect(page.getByRole('alert')).toHaveCount(0);
	await expect(page.getByText(/can play/)).toHaveCount(0);
});

/** Opens the album Signal, once the library is on the device and a service worker controls the page. */
async function signal({ page, context, server }: Device) {
	await watchAudio(context);
	await page.goto(`/albums/${server.ids.albums.Signal}`);
	await expect.poll(() => onDevice(page, server.ids.library), { timeout: 30_000 }).toBe(true);
	await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
}

test('away from the server with a network, a queue of mixed songs plays the downloaded ones after a few tries with no message, and streams the rest again once the server answers', async ({
	device
}) => {
	test.setTimeout(150_000);
	trace(device);
	const { page, server } = device;
	const { library, tracks } = server.ids;
	await signal(device);
	for (const title of ['Signal Part 1', 'Signal Remix']) {
		await page.getByRole('button', { name: `Actions for ${title}` }).click();
		await page.getByRole('menuitem', { name: /^Download/ }).click();
	}
	await downloaded(page, 2);

	// What the player reads to know the device holds downloads is there after a reload with the
	// server away, as a tab that does not own the catalog asks for it.
	await halt(device);
	await page.reload();
	await expect.poll(() => downloadProgress(page), { timeout: 30_000 }).toMatchObject({ done: 2 });
	await expect(rowOf(page, 'Signal Part 2')).not.toContainText('Not on this device');

	await plays(page, new RegExp(`/local/${library}/${tracks['Signal Part 1']}`));
	const player = page.getByRole('region', { name: 'Player' });
	await player.getByRole('button', { name: 'Next' }).click();
	await listening(page, new RegExp(`/local/${library}/${tracks['Signal Remix']}`));
	await expect(rowOf(page, 'Signal Part 2')).toContainText('Not on this device');
	await expect(rowOf(page, 'Signal Part 1')).not.toContainText('Not on this device');
	await expect(rowOf(page, 'Signal Remix')).not.toContainText('Not on this device');
	await expect(page.getByRole('alert')).toHaveCount(0);
	await expect(page.getByText(/can play/)).toHaveCount(0);

	// Back, the server makes the song with no copy stream again; the one playing goes on, and the
	// one passed over is neither replayed nor asked for.
	const asked = server.requests(audio);
	await server.restart();
	await expect(rowOf(page, 'Signal Part 2')).not.toContainText('Not on this device', {
		timeout: 60_000
	});
	await listening(page, new RegExp(`/local/${library}/${tracks['Signal Remix']}`));
	await expect(player.locator('.title')).toHaveText('Signal Remix');
	expect(server.requests(audio)).toBe(asked);

	await rowOf(page, 'Signal Part 2').locator('.duration').dblclick();
	await listening(page, new RegExp(`/tracks/${tracks['Signal Part 2']}/audio`));
	expect(server.requests(audio)).toBeGreaterThan(asked);
});

test('away from the server with a network, a device holding no download holds its place and plays the same song once the server is back', async ({
	device
}) => {
	test.setTimeout(150_000);
	trace(device);
	const { page, context, server } = device;
	const { tracks } = server.ids;
	await signal(device);
	await plays(page, new RegExp(`/tracks/${tracks['Signal Part 1']}/audio`));

	// The tries of Part 2 the page sees fail, which go on past the few a device holding downloads makes.
	let tries = 0;
	const part2 = `/tracks/${tracks['Signal Part 2']}/playback`;
	context.on('requestfailed', (request) => {
		if (request.url().includes(part2)) tries++;
	});
	await halt(device);
	const player = page.getByRole('region', { name: 'Player' });
	await player.getByRole('button', { name: 'Next' }).click();
	await expect.poll(() => tries, { timeout: 30_000 }).toBeGreaterThan(4);
	await expect(player.locator('.title')).toHaveText('Signal Part 2');
	await expect(rowOf(page, 'Signal Part 2')).not.toContainText('Not on this device');
	await expect(rowOf(page, 'Signal Remix')).not.toContainText('Not on this device');

	await server.restart();
	await listening(page, new RegExp(`/tracks/${tracks['Signal Part 2']}/audio`));
	await expect(player.locator('.title')).toHaveText('Signal Part 2');
});

test('a song the server lost still plays from the device, and its row says it is no longer in the library', async ({
	device
}) => {
	test.setTimeout(120_000);
	trace(device);
	const { page, server } = device;
	const { library, albums, tracks } = server.ids;
	await download(device, albums.Signal);
	await downloaded(page, 3);

	rmSync(join(server.home, 'music', 'Aurora Lane/Signal/Signal Part 2.flac'));
	await expect
		.poll(
			async () =>
				(await server.api(`/libraries/${library}/tracks/${tracks['Signal Part 2']}`)).availability,
			{
				timeout: 60_000
			}
		)
		.toBe('missing');

	await go(page, '/songs');
	await go(page, `/albums/${albums.Signal}`);
	const lost = rowOf(page, 'Signal Part 2');
	await expect(lost).toContainText('No longer in the library', { timeout: 30_000 });
	await expect(lost.getByRole('button', { name: 'Signal Part 2', exact: true })).toBeEnabled();

	await lost.locator('.duration').dblclick();
	await listening(page, new RegExp(`/local/${library}/${tracks['Signal Part 2']}`));
});
