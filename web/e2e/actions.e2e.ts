import type { Page } from '@playwright/test';
import { observe } from './observe';
import type { Server } from './server';
import { createPlaylist, expect, settle, test, touchStroke } from './test';

// A song's ⋯ in a list opens the shell's action menu, against a real server.

/** The ⋯ of the song titled `title` in the page's list. */
const more = (page: Page, title: string) =>
	page.locator('main').getByRole('button', { name: `Actions for ${title}` });
const menu = (page: Page, title: string) =>
	page.getByRole('menu', { name: `Actions for “${title}”` });

/** Waits until the owner's playlist titled `title` holds `count` songs. */
async function holds(server: Server, title: string, count: number) {
	const path = `/libraries/${server.ids.library}/playlists?limit=1000`;
	const songs = async () =>
		(await server.api(path)).items.find((p: { title: string }) => p.title === title)?.trackCount;
	await expect.poll(songs, `${title} holds ${count}`).toBe(count);
}

test('New playlist… from a song’s menu makes a playlist holding the song', async ({
	page,
	server
}) => {
	await page.goto('/songs');
	await more(page, 'Signal Part 2').click();
	await menu(page, 'Signal Part 2').getByRole('menuitem', { name: 'New playlist…' }).click();
	const dialog = page.getByRole('dialog', { name: 'New playlist' });
	await dialog.getByRole('textbox', { name: 'Title' }).pressSequentially('Night Drive');
	await dialog.getByRole('button', { name: 'Create' }).click();
	await expect(dialog).toBeHidden();
	await expect(menu(page, 'Signal Part 2')).toBeHidden();
	await expect(page.getByRole('status')).toHaveText(/Added “Signal Part 2” to “Night Drive”/);
	await holds(server, 'Night Drive', 1);
});

test('Go to album and Copy album link work from a song’s menu', async ({
	page,
	context,
	server
}) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	const album = `/albums/${server.ids.albums.Signal}`;
	await page.goto('/songs');

	await more(page, 'Signal Part 2').click();
	await page.getByRole('menuitem', { name: 'Copy album link' }).click();
	await expect(page.getByRole('status')).toHaveText(/Link copied/);
	const origin = new URL(page.url()).origin;
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${origin}${album}`);

	await more(page, 'Signal Part 2').click();
	await page.getByRole('menuitem', { name: 'Go to album' }).click();
	await expect(page).toHaveURL(album);
	await expect(page.getByRole('heading', { level: 1, name: 'Signal' })).toBeVisible();
	await expect(page.getByRole('menu')).toBeHidden();
});

test('right-click opens a card’s menu at the pointer and suppresses the browser’s', async ({
	page
}) => {
	await page.goto('/albums');
	const card = page.locator('main li').filter({ hasText: 'Signal' }).first();
	await expect(card).toBeVisible();
	// Whether the browser's own menu was let through, for the last right-click.
	await page.evaluate(() => {
		addEventListener('contextmenu', (e) => {
			(window as unknown as { native: boolean }).native = !e.defaultPrevented;
		});
	});
	const box = (await card.boundingBox())!;
	const at = { x: Math.round(box.x + 30), y: Math.round(box.y + 40) };
	await page.mouse.move(at.x, at.y);
	await page.mouse.down({ button: 'right' });
	await page.mouse.up({ button: 'right' });

	// Still open once the button is let go, which a press outside it would close.
	const menu = page.getByRole('menu', { name: 'Actions for “Signal”' });
	await expect(menu).toBeVisible();
	await page.waitForTimeout(200);
	await expect(menu).toBeVisible();
	expect(await page.evaluate(() => (window as unknown as { native: boolean }).native)).toBe(false);
	const surface = (await page.locator('[popover]:popover-open').boundingBox())!;
	expect(Math.abs(surface.x - at.x)).toBeLessThanOrEqual(1);
	expect(Math.abs(surface.y - at.y)).toBeLessThanOrEqual(1);
	await expect(menu.getByRole('menuitem', { name: 'Queue next' })).toBeVisible();
});

test('a click selects a song, and a double click or Enter plays it', async ({ page }) => {
	await page.goto('/songs');
	const title = (name: string) => page.locator('main').getByRole('button', { name, exact: true });
	const player = page.getByRole('region', { name: 'Player' });
	const bar = page.getByRole('toolbar', { name: 'Selected songs' });

	await title('Signal Part 1').click();
	await expect(bar).toContainText('1 song selected');
	await expect(player.getByText('Signal Part 1')).toBeHidden();

	await title('Signal Part 2').dblclick();
	await expect(player.getByText('Signal Part 2')).toBeVisible();

	await title('Signal Remix').focus();
	await page.keyboard.press('Enter');
	await expect(player.getByText('Signal Remix')).toBeVisible();
});

test('the lyrics give way to the queue while a song is dragged, and come back once it is dropped', async ({
	page
}) => {
	await page.goto('/songs?sort=title&order=desc');
	const player = page.getByRole('region', { name: 'Player' });
	// Something plays, so Up Next takes a drop.
	await page.locator('main').getByRole('button', { name: 'Signal Remix', exact: true }).dblclick();
	await expect(player.getByText('Signal Remix')).toBeVisible();
	await player.getByRole('button', { name: 'Lyrics' }).click();
	const lyrics = page.getByRole('complementary', { name: 'Lyrics' });
	const queue = page.getByRole('complementary', { name: 'Queue' });
	await expect(lyrics).toBeVisible();

	const row = page.locator('main li.track').filter({ hasText: 'Kindling' }).locator('.duration');
	const from = (await row.boundingBox())!;
	await page.mouse.move(from.x + 4, from.y + 4);
	await page.mouse.down();
	await page.mouse.move(from.x + 40, from.y + 4, { steps: 4 });
	await expect(queue).toBeVisible();
	await expect(lyrics).toBeHidden();

	const list = (await queue.getByRole('list', { name: 'Up Next' }).boundingBox())!;
	await page.mouse.move(list.x + list.width / 2, list.y + 20, { steps: 8 });
	await page.mouse.up();
	await expect(page.getByRole('status')).toHaveText(/Kindling/);
	await expect(lyrics).toBeVisible();
	await expect(queue).toBeHidden();
});

test('a selection drops onto a playlist in the sidebar, in order, with one toast', async ({
	page,
	server
}) => {
	const name = `Dropped ${Date.now()}`;
	const id = await createPlaylist(server, name, []);
	await page.goto('/songs?sort=title&order=desc');
	const titles = page.locator('main .track .title');
	await expect(titles).toHaveText(['Signal Remix', 'Signal Part 2', 'Signal Part 1', 'Kindling']);
	const row = (title: string) => page.locator('main li.track').filter({ hasText: title });
	await row('Signal Remix').locator('.duration').click();
	await row('Signal Part 1')
		.locator('.duration')
		.click({ modifiers: ['Shift'] });
	await expect(page.getByRole('toolbar', { name: 'Selected songs' })).toContainText(
		'3 songs selected'
	);

	const target = page.getByRole('region', { name: 'Your playlists' }).getByRole('link', { name });
	await row('Signal Part 2').locator('.duration').dragTo(target);
	await expect(page.getByRole('status')).toHaveText(new RegExp(`Added 3 songs to “${name}”`));
	await expect(page.getByRole('status')).toHaveCount(1);
	await holds(server, name, 3);
	const items = await server.api(`/libraries/${server.ids.library}/playlists/${id}/items`);
	expect(items.items.map((i: { track: { title: string } }) => i.track.title)).toEqual([
		'Signal Remix',
		'Signal Part 2',
		'Signal Part 1'
	]);
});

test('hovering the player’s Queue button while dragging a song opens the queue', async ({
	page
}) => {
	await page.goto('/songs');
	const row = page.locator('main li.track').filter({ hasText: 'Signal Part 2' });
	await row.locator('.title').dblclick();
	const player = page.getByRole('region', { name: 'Player' });
	await expect(player.getByText('Signal Part 2')).toBeVisible();
	const panel = page.getByRole('complementary', { name: 'Queue' });
	await expect(panel).toBeHidden();

	const from = (await row.locator('.duration').boundingBox())!;
	const queue = (await player.getByRole('button', { name: 'Queue' }).boundingBox())!;
	await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
	await page.mouse.down();
	await page.mouse.move(queue.x + queue.width / 2, queue.y + queue.height / 2, { steps: 8 });
	await expect(panel).toBeVisible();
	await page.mouse.up();
});

test.describe('on a phone’s touch screen', () => {
	test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

	test('a hold opens a song’s actions', async ({ page }) => {
		const sent = observe(page);
		await page.goto('/songs');
		const title = page.getByRole('button', { name: 'Signal Part 2', exact: true });
		const box = (await title.boundingBox())!;
		const finger = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		const cdp = await page.context().newCDPSession(page);
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [finger] });
		const sheet = page.getByRole('menu', { name: 'Actions for “Signal Part 2”' });
		// It opens while the finger is still down, and stays as it lifts, focused.
		await expect(sheet).toBeVisible();
		await page.waitForTimeout(300);
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await page.waitForTimeout(200);
		await expect(sheet).toBeVisible();
		await expect(page.locator('[popover]:popover-open')).toHaveCount(1);
		expect(
			await page.evaluate(() =>
				document.querySelector('[popover]')!.contains(document.activeElement)
			)
		).toBe(true);
		await expect(sheet.getByRole('menuitem', { name: 'Queue last' })).toBeVisible();
		// The hold played nothing, as a tap would have.
		await page.waitForTimeout(300);
		expect(sent.starts).toEqual([]);
	});

	test('swipes queue a song', async ({ page, server }) => {
		const sent = observe(page);
		await page.goto('/songs');
		// A queue to add to, started by a tap.
		await page.getByRole('button', { name: 'Signal Part 1', exact: true }).tap();
		const player = page.getByRole('region', { name: 'Player' });
		await expect(player.getByText('Signal Part 1')).toBeVisible();
		const row = (title: string) => page.locator('main li.track').filter({ hasText: title });
		const added = (title: string) => ({
			type: 'add',
			source: { libraryId: server.ids.library, tracks: [server.ids.tracks[title]] }
		});

		await touchStroke(page, row('Signal Remix'), 120);
		await expect(page.getByRole('status')).toHaveText(/“Signal Remix” queued last/);
		await expect
			.poll(() => sent.edits.at(-1))
			.toMatchObject({ ...added('Signal Remix'), before: { type: 'manualEnd' } });

		await touchStroke(page, row('Kindling'), -120);
		await expect(page.getByRole('status')).toHaveText(/“Kindling” queued next/);
		await expect
			.poll(() => sent.edits.at(-1))
			.toMatchObject({ ...added('Kindling'), before: { type: 'manualStart' } });

		// A short swipe queues nothing, and no swipe played what it crossed, as a tap would.
		await touchStroke(page, row('Signal Part 2'), 40);
		await page.waitForTimeout(300);
		expect(sent.edits.filter((e) => e.type === 'add')).toHaveLength(2);
		await expect(player.getByText('Signal Part 1')).toBeVisible();
		await expect(page.getByRole('menu')).toBeHidden();
	});

	test('a list still scrolls by touch', async ({ page }) => {
		// Short enough for the few songs there are to overflow it.
		await page.setViewportSize({ width: 390, height: 360 });
		const sent = observe(page);
		await page.goto('/songs');
		const main = page.locator('main');
		// The first, well clear of the tab bar under the list.
		const row = main.locator('li.track').first();
		await expect(row).toBeVisible();
		await settle(page);
		const scrolled = () => main.evaluate((m) => m.scrollTop);
		// Room for more than the stroke below must scroll it, with or without the mini-player a song
		// an earlier test played leaves taking room too.
		expect(await main.evaluate((m) => m.scrollHeight - m.clientHeight)).toBeGreaterThan(60);

		// Up, a little sideways as a thumb goes.
		await touchStroke(page, row, 12, -100);
		await expect.poll(scrolled).toBeGreaterThan(50);
		// Nothing queued, played or held: the row only scrolled.
		await page.waitForTimeout(300);
		expect([sent.starts, sent.edits]).toEqual([[], []]);
		await expect(page.getByRole('menu')).toBeHidden();
	});
});

test.describe('on a phone that zooms', () => {
	test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

	test('a pinch over a song row zooms the page', async ({ page }) => {
		await page.goto('/songs');
		const box = (await page.locator('main li.track').first().boundingBox())!;
		const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		const fingers = (apart: number) => [
			{ x: centre.x - apart, y: centre.y, id: 1 },
			{ x: centre.x + apart, y: centre.y, id: 2 }
		];
		const cdp = await page.context().newCDPSession(page);
		const touch = (type: string, touchPoints: { x: number; y: number; id: number }[]) =>
			cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
		await touch('touchStart', fingers(10));
		for (let apart = 20; apart <= 160; apart += 20) await touch('touchMove', fingers(apart));
		await touch('touchEnd', []);
		await expect.poll(() => page.evaluate(() => window.visualViewport!.scale)).toBeGreaterThan(1);
	});
});

test.describe('on a tablet’s touch screen', () => {
	test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } });

	test('a hold’s popover stays open when the finger, drifted a little, lifts beside it', async ({
		page
	}) => {
		await page.goto('/songs');
		const title = page.getByRole('button', { name: 'Signal Part 2', exact: true });
		const box = (await title.boundingBox())!;
		const finger = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		const cdp = await page.context().newCDPSession(page);
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [finger] });
		await page.waitForTimeout(600);
		// A few pixels of drift up and left, outside the corner the popover opens at.
		const drifted = { x: finger.x - 4, y: finger.y - 3 };
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [drifted] });
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

		const menu = page.getByRole('menu', { name: 'Actions for “Signal Part 2”' });
		await expect(menu).toBeVisible();
		await page.waitForTimeout(300);
		await expect(menu).toBeVisible();
		await expect(page.locator('[popover]:popover-open')).toHaveCount(1);
	});
});
