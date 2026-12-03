import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import { path } from '../src/lib/downloads/files';
import {
	downloadProgress,
	downloadsOn,
	expect,
	onDevice,
	opfsFile,
	proxyAudio,
	test,
	type Device
} from './test';

// An album kept on the device with the Download button, against a real server, in Chromium,
// Firefox and WebKit: its tracks arrive sealed in OPFS, a reload part-way through goes on from the
// bytes held, they play from the device once the server stops, and a page no service worker
// controls streams instead and keeps them.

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

/** Where the audio element last reached playing from, once it has, and its time then. */
const playing = (page: Page) =>
	page.evaluate(() => {
		const seen = window as unknown as { audio?: HTMLMediaElement; playedFrom?: string };
		return { from: seen.playedFrom, time: seen.audio?.currentTime ?? 0 };
	});

/** Plays the album shown and waits until its audio, from the URL `from` matches, moves on. */
async function plays(page: Page, from: RegExp) {
	await page.locator('main').getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(async () => (await playing(page)).from, { timeout: 15_000 }).toMatch(from);
	const { time } = await playing(page);
	await expect.poll(async () => (await playing(page)).time).toBeGreaterThan(time + 0.5);
}

/**
 * Opens `album` with the flag on once the library is on the device and a service worker controls
 * the page, and pins it with its Download button.
 */
async function download({ page, context, server }: Device, album: string) {
	await downloadsOn(context);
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

/** Waits until the owner says every wanted file is held whole. */
const downloaded = (page: Page, total: number) =>
	expect
		.poll(() => downloadProgress(page), { timeout: 30_000 })
		.toMatchObject({ active: 0, done: total, total });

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
	// The server analyzes the tracks some seconds after it starts, which gives them their waveforms.
	const part1 = server.ids.tracks['Signal Part 1'];
	await expect
		.poll(
			async () =>
				(await server.api(`/libraries/${server.ids.library}/track-extras?ids=${part1}`)).items[0]
					.waveform,
			{ timeout: 60_000 }
		)
		.not.toBeNull();
	await download(device, server.ids.albums.Signal);
	await downloaded(page, 3);
	await server.halt();
	await expect(page.getByRole('region', { name: 'Player' }).getByText('Offline')).toBeVisible({
		timeout: 15_000
	});

	await page.getByRole('button', { name: 'Signal Part 1', exact: true }).click();
	const player = page.getByRole('region', { name: 'Player' });
	await player.getByRole('button', { name: 'Lyrics' }).click();
	const panel = page.getByRole('complementary', { name: 'Lyrics' });
	await expect(panel.getByRole('button', { name: 'First line of the song' })).toBeVisible();
	// Drawn bars, not the plain strip of a track not analyzed.
	await expect(player.getByRole('slider', { name: 'Seek' }).locator('svg')).toBeVisible();

	await player.getByRole('button', { name: 'Next' }).click();
	await expect(panel.getByText('No lyrics for this song.')).toBeVisible();
});

test('a reload part-way through a file goes on from the bytes held', async ({
	device,
	browserName
}) => {
	test.skip(
		browserName === 'webkit',
		'In Playwright’s WebKit the held answer’s first bytes never reach the download, so no file is left part-way. Manual check: start downloading an album, reload while a track is part-way, and see the download go on with the bytes it had rather than start that track again.'
	);
	const { page, context, server } = device;
	const requests = await proxyAudio(context, server.url, 4096);
	await download(device, server.ids.albums.Hearth);
	await expect.poll(async () => (await downloadProgress(page))?.bytes).toBe(4096);

	await page.reload();
	await downloaded(page, 1);
	const { source } = await track(device, 'Kindling', 'Birch Hollow/Hearth/Kindling.flac');
	expect(requests).toEqual([
		{ range: null, served: 4096 },
		{ range: 'bytes=4096-', served: source.length - 4096 }
	]);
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

test('without the flag the album has no Download button', async ({ page, server }) => {
	await page.goto(`/albums/${server.ids.albums.Signal}`);
	await expect(page.locator('main').getByText('Signal Remix')).toBeVisible();
	await expect(
		page.locator('main').getByRole('button', { name: 'Play', exact: true })
	).toBeVisible();
	await expect(page.getByRole('button', { name: 'Download' })).toHaveCount(0);
});
