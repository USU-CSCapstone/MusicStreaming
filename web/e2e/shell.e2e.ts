import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { Server } from './server';
import { expect, settle, test } from './test';

// The shell's arrangement: a panel beside the page on a desktop window, over it on a phone.
// Desktop tests run at the configured 1440×900.

/** The player bar. */
const player = (page: Page) => page.getByRole('region', { name: 'Player' });
/** The queue panel. */
const queuePanel = (page: Page) => page.getByRole('complementary', { name: 'Queue' });
/** The page's scroller. */
const main = (page: Page) => page.locator('main');

/** Opens the queue panel from the player bar, and gives its box once it has slid in. */
async function openQueue(page: Page) {
	await player(page).getByRole('button', { name: 'Queue' }).click();
	await expect(queuePanel(page)).toBeVisible();
	await settle(page);
	return (await queuePanel(page).boundingBox())!;
}

/** A playlist of the album Signal `times` times: long enough to scroll. */
async function longMix(server: Server, times = 15) {
	const made = await server.api(`/libraries/${server.ids.library}/playlists`, {
		method: 'POST',
		body: {
			title: 'Long Mix',
			items: Array.from({ length: times }, () => ({ type: 'album', id: server.ids.albums.Signal }))
		}
	});
	return made.id as string;
}

test('the queue pushes the page', async ({ page }) => {
	await page.goto('/albums');
	await expect(page.getByRole('heading', { level: 1, name: 'Albums' })).toBeVisible();
	const before = (await main(page).boundingBox())!;

	const panel = await openQueue(page);
	const after = (await main(page).boundingBox())!;

	// The panel's column is its default 360px, the gap before it included.
	expect(before.width - after.width).toBe(360);
	expect(after.x + after.width).toBeLessThanOrEqual(panel.x);
});

test('a resized panel stays resized', async ({ page }) => {
	await page.goto('/albums');
	const panel = await openQueue(page);
	const edge = (await page.getByRole('separator', { name: 'Resize panel' }).boundingBox())!;
	const [x, y] = [edge.x + edge.width / 2, edge.y + edge.height / 2];

	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x - 100, y, { steps: 5 });
	await page.mouse.up();
	await expect
		.poll(async () => (await queuePanel(page).boundingBox())!.width)
		.toBe(panel.width + 100);

	await page.reload();
	expect((await openQueue(page)).width).toBe(panel.width + 100);
});

test('the player’s controls share a row', async ({ page, server }) => {
	await page.goto(`/albums/${server.ids.albums.Signal}`);
	await main(page).getByRole('button', { name: 'Play', exact: true }).click();
	await expect(player(page).getByText('Signal Part 1')).toBeVisible();
	const bar = (await player(page).boundingBox())!;

	const controls = [
		player(page).getByRole('link', { name: 'Open album' }),
		player(page).getByRole('button', { name: 'Previous' }),
		player(page).getByRole('button', { name: 'Pause' }),
		player(page).getByRole('slider', { name: 'Seek' }),
		player(page).getByRole('button', { name: 'Shuffle' }),
		player(page).getByRole('button', { name: 'Queue' }),
		player(page).getByRole('slider', { name: 'Volume' })
	];
	for (const control of controls) {
		const box = (await control.boundingBox())!;
		expect(Math.abs(box.y + box.height / 2 - (bar.y + bar.height / 2))).toBeLessThan(2);
	}
	// The transport, the times and the waveform, as wide as the waveform allows and in the middle.
	const centre = (await player(page).locator('.centre').boundingBox())!;
	expect((await controls[3].boundingBox())!.width).toBe(440);
	expect(Math.abs(centre.x + centre.width / 2 - (bar.x + bar.width / 2))).toBeLessThan(2);
});

test('a phone’s queue covers the page', async ({ page, server }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`/albums/${server.ids.albums.Signal}`);
	await main(page).getByRole('button', { name: 'Play', exact: true }).click();
	await expect(player(page).getByText('Signal Part 1')).toBeVisible();
	const covered = (await main(page).boundingBox())!;

	const panel = await openQueue(page);

	expect(await main(page).boundingBox()).toEqual(covered);
	expect(panel).toEqual(covered);
});

test('opening the queue keeps your place', async ({ page, server }) => {
	await page.goto(`/playlists/${await longMix(server)}`);
	const row = main(page).locator('.track').nth(30);
	await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
	const before = (await row.boundingBox())!;

	await openQueue(page);

	// The narrower page lays out taller above the row, and the scroll follows it.
	expect(Math.abs((await row.boundingBox())!.y - before.y)).toBeLessThan(2);
});

test('the list header stays stuck and artwork loads as it scrolls into view, with the queue open', async ({
	device
}) => {
	// A server of its own, as the cover is added to its files for the scanner to find.
	const { page, server } = device;
	await page.setViewportSize({ width: 1440, height: 900 });
	const cover = join(server.home, 'music/Aurora Lane/Signal/cover.jpg');
	execFileSync('ffmpeg', [
		'-v',
		'error',
		'-y',
		'-f',
		'lavfi',
		'-i',
		'color=c=red:s=64x64',
		'-frames:v',
		'1',
		cover
	]);
	await expect
		.poll(
			async () =>
				(await server.api(`/libraries/${server.ids.library}/albums/${server.ids.albums.Signal}`))
					.image
		)
		.toBeTruthy();
	await page.goto(`/playlists/${await longMix(server, 80)}`);
	await openQueue(page);
	// With the panel open the list is narrower than its wide layout, so its sort menu is what sticks.
	const sorter = main(page).locator('.sorter');
	const art = main(page).locator('.track').last().locator('img.loaded');
	await expect(art).toHaveCount(0);

	await main(page)
		.locator('.track')
		.last()
		.evaluate((el) => el.scrollIntoView({ block: 'center' }));

	await expect(art).toHaveCount(1);
	const top = (await main(page).boundingBox())!.y;
	expect(Math.abs((await sorter.boundingBox())!.y - top)).toBeLessThan(2);
});

test('a narrow sidebar is a rail', async ({ page }) => {
	await page.goto('/albums');
	const sidebar = page.getByRole('navigation', { name: 'Library' });
	// The floating bar the navigation sits in, whose width is the column's.
	const bar = sidebar.locator('xpath=..');
	const edge = page.getByRole('separator', { name: 'Resize sidebar' });
	const wide = (await bar.boundingBox())!;
	expect(wide.width).toBe(248);
	await expect(sidebar.getByText('Your playlists')).toBeVisible();

	const box = (await edge.boundingBox())!;
	const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x - 200, y, { steps: 5 });
	await page.mouse.up();

	// Only as tall as its content, and every link is still there by name.
	await expect.poll(async () => (await bar.boundingBox())!.width).toBe(56);
	expect((await bar.boundingBox())!.height).toBeLessThan(wide.height - 100);
	await expect(sidebar.getByRole('link', { name: 'Albums' })).toBeVisible();
	await expect(sidebar.getByRole('link', { name: 'Liked Songs' })).toBeVisible();

	await page.reload();
	await expect.poll(async () => (await bar.boundingBox())!.width).toBe(56);

	const back = (await page.getByRole('separator', { name: 'Resize sidebar' }).boundingBox())!;
	await page.mouse.move(back.x + back.width / 2, y);
	await page.mouse.down();
	await page.mouse.move(back.x + back.width / 2 + 200, y, { steps: 5 });
	await page.mouse.up();
	await expect.poll(async () => (await bar.boundingBox())!.width).toBe(256);
	await expect(sidebar.getByText('Your playlists')).toBeVisible();
});
