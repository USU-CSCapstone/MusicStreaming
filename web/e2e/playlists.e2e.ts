import type { Page } from '@playwright/test';
import type { Server } from './server';
import { createPlaylist, expect, test, fromHeaderMenu } from './test';

const SIGNAL = ['Signal Part 1', 'Signal Part 2', 'Signal Remix'];

/** The owner's playlist of the whole Signal album, as three songs. */
const signalMix = (server: Server) => createPlaylist(server, 'Signal Mix', SIGNAL);

/** The owner's playlist titled Road Trip, holding the songs titled `songs`. */
const roadTrip = (server: Server, songs: string[] = []) =>
	createPlaylist(server, 'Road Trip', songs);

/** A playlist of the Signal album 15 times over, long enough to scroll. */
async function longMix(server: Server) {
	const made = await server.api(`/libraries/${server.ids.library}/playlists`, {
		method: 'POST',
		body: {
			title: 'Long Mix',
			items: Array.from({ length: 15 }, () => ({ type: 'album', id: server.ids.albums.Signal }))
		}
	});
	return made.id as string;
}

/** The titles of the owner's playlists in the order the server lists them, as the menu shows them. */
/**
 * Waits until the server holds `count` songs in the owner's playlist titled `title`. An add shows
 * at once and reaches the server after, so a playlist opened or a page loaded afresh waits for it.
 */
async function holds(server: Server, title: string, count: number) {
	const path = `/libraries/${server.ids.library}/playlists?limit=1000`;
	const songs = async () =>
		(await server.api(path)).items.find((p: { title: string }) => p.title === title)?.trackCount;
	await expect.poll(songs, `${title} holds ${count}`).toBe(count);
}

async function menuOrder(server: Server) {
	const { items } = await server.api(`/libraries/${server.ids.library}/playlists`);
	return items.map((p: { title: string }) => p.title);
}

test('creates a playlist and opens it', async ({ page }) => {
	await page.goto('/playlists');
	// Every user has Liked Songs from the start (`requirements/playlists.md` §11).
	await expect(page.getByText('1 playlist', { exact: true })).toBeVisible();
	await expect(page.locator('main').getByRole('link', { name: /Liked Songs/ })).toBeVisible();

	await page.locator('main').getByRole('button', { name: 'New playlist' }).click();
	const dialog = page.getByRole('dialog', { name: 'New playlist' });
	const title = dialog.getByRole('textbox', { name: 'Title' });
	await expect(title).toBeFocused();
	// A title is required, and spaces are not one.
	await title.fill('   ');
	await expect(dialog.getByRole('button', { name: 'Create' })).toBeDisabled();

	await title.fill('Road Trip');
	await dialog.getByRole('textbox', { name: 'Description' }).fill('For the drive north.');
	await dialog.getByRole('button', { name: 'Create' }).click();

	await expect(page).toHaveURL(/\/playlists\/[^/]+$/);
	await expect(page.getByRole('heading', { name: 'Road Trip' })).toBeVisible();
	await expect(page.getByText('For the drive north.')).toBeVisible();
	await expect(page.getByText('This playlist is empty.')).toBeVisible();

	await page.goBack();
	await expect(page.getByText('2 playlists', { exact: true })).toBeVisible();
	await expect(page.locator('main').getByRole('link', { name: /Road Trip/ })).toBeVisible();
});

test('cancelling creates nothing', async ({ page }) => {
	await page.goto('/playlists');

	await page.locator('main').getByRole('button', { name: 'New playlist' }).click();
	const dialog = page.getByRole('dialog', { name: 'New playlist' });
	await dialog.getByRole('textbox', { name: 'Title' }).fill('Never mind');
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(dialog).toBeHidden();

	// Escape closes it too.
	await page.locator('main').getByRole('button', { name: 'New playlist' }).click();
	await expect(dialog).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();

	await expect(page.getByText('1 playlist', { exact: true })).toBeVisible();
	await expect(page).toHaveURL(/\/playlists$/);
});

test('edits a playlist’s details and pins it', async ({ page }) => {
	await page.goto('/playlists');
	await page.locator('main').getByRole('button', { name: 'New playlist' }).click();
	const create = page.getByRole('dialog', { name: 'New playlist' });
	await create.getByRole('textbox', { name: 'Title' }).fill('Road Trip');
	await create.getByRole('textbox', { name: 'Description' }).fill('For the drive north.');
	await create.getByRole('button', { name: 'Create' }).click();
	await expect(page.getByRole('heading', { name: 'Road Trip' })).toBeVisible();

	await fromHeaderMenu(page, 'Edit details');
	const dialog = page.getByRole('dialog', { name: 'Edit details' });
	const title = dialog.getByRole('textbox', { name: 'Title' });
	await expect(title).toHaveValue('Road Trip');
	await title.fill('Road Trip 2026');
	// Clearing the description removes it.
	await dialog.getByRole('textbox', { name: 'Description' }).fill('');
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(dialog).toBeHidden();
	await expect(page.getByRole('heading', { name: 'Road Trip 2026' })).toBeVisible();
	await expect(page.getByText('For the drive north.')).toBeHidden();

	const pin = page.getByRole('button', { name: 'Pin' });
	await expect(pin).toHaveAttribute('aria-pressed', 'false');
	// Edits are sent one at a time, so the pin is the last to be saved.
	const saved = page.waitForResponse(
		(r) => r.request().method() === 'PATCH' && r.request().postDataJSON().pinned === true
	);
	await pin.click();
	await expect(pin).toHaveAttribute('aria-pressed', 'true');
	await saved;

	// Saved, not just shown.
	await page.reload();
	await expect(page.getByRole('heading', { name: 'Road Trip 2026' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Pin' })).toHaveAttribute('aria-pressed', 'true');
	await expect(page.getByText('For the drive north.')).toBeHidden();
});

test('cancelling an edit changes nothing', async ({ page }) => {
	await page.goto('/playlists');
	await page.locator('main').getByRole('button', { name: 'New playlist' }).click();
	await page.getByRole('textbox', { name: 'Title' }).fill('Road Trip');
	await page.getByRole('button', { name: 'Create' }).click();
	await expect(page.getByRole('heading', { name: 'Road Trip' })).toBeVisible();

	await fromHeaderMenu(page, 'Edit details');
	const dialog = page.getByRole('dialog', { name: 'Edit details' });
	await dialog.getByRole('textbox', { name: 'Title' }).fill('Something else');
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	await expect(page.getByRole('heading', { name: 'Road Trip' })).toBeVisible();
});

test('deletes a playlist, with a moment to undo it', async ({ page }) => {
	await page.goto('/playlists');
	await page.locator('main').getByRole('button', { name: 'New playlist' }).click();
	await page.getByRole('textbox', { name: 'Title' }).fill('Road Trip');
	await page.getByRole('button', { name: 'Create' }).click();
	await expect(page.getByRole('heading', { name: 'Road Trip' })).toBeVisible();

	// Undo brings it back, and nothing was sent.
	await fromHeaderMenu(page, 'Delete playlist');
	await expect(page).toHaveURL(/\/playlists$/);
	await expect(page.getByText('1 playlist', { exact: true })).toBeVisible();
	await expect(page.getByRole('status')).toHaveText(/Deleted “Road Trip”/);
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(page.locator('main').getByRole('link', { name: /Road Trip/ })).toBeVisible();
	await expect(page.getByText('2 playlists', { exact: true })).toBeVisible();

	// Dismissing the toast deletes it for good.
	await page
		.locator('main')
		.getByRole('link', { name: /Road Trip/ })
		.click();
	await fromHeaderMenu(page, 'Delete playlist');
	// Sent once the Undo has passed, which the log waits out.
	const sent = page.waitForResponse((r) => r.request().method() === 'DELETE', { timeout: 20_000 });
	await page.getByRole('button', { name: 'Dismiss' }).click();
	expect((await sent).status()).toBe(204);
	await page.reload();
	await expect(page.getByText('1 playlist', { exact: true })).toBeVisible();
	await expect(page.locator('main').getByRole('link', { name: /Road Trip/ })).toBeHidden();

	// Back does not return to the deleted playlist.
	await page.goBack();
	await expect(page).toHaveURL(/\/playlists$/);
});

test('selects songs and removes them, with Undo', async ({ page, server }) => {
	const mix = await signalMix(server);
	await page.goto(`/playlists/${mix}`);
	const row = (title: string) => page.getByRole('button', { name: title, exact: true });
	const bar = page.getByRole('toolbar', { name: 'Selected songs' });
	const titles = () => page.locator('.track .title');

	// Click, Shift-click a range, and Ctrl/Cmd-click one back out.
	await row('Signal Part 1').click();
	await row('Signal Remix').click({ modifiers: ['Shift'] });
	await expect(bar).toContainText('3 songs selected');
	await row('Signal Part 2').click({ modifiers: ['ControlOrMeta'] });
	await expect(bar).toContainText('2 songs selected');
	// A click selects one song alone, even a selected one.
	await row('Signal Remix').click();
	await expect(bar).toContainText('1 song selected');
	await expect(row('Signal Remix')).toHaveAccessibleDescription('Selected');
	await row('Signal Part 1').click({ modifiers: ['ControlOrMeta'] });

	await bar.getByRole('button', { name: 'Remove' }).click();
	await expect(titles()).toHaveText(['Signal Part 2']);
	await expect(page.getByText('1 song · ')).toBeVisible();
	await expect(bar).toBeHidden();
	await expect(page.getByRole('status')).toHaveText(/Removed 2 songs/);

	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(titles()).toHaveText(['Signal Part 1', 'Signal Part 2', 'Signal Remix']);

	// Everything, and then nothing.
	await page.keyboard.press('ControlOrMeta+a');
	await expect(bar).toContainText('3 songs selected');
	await page.keyboard.press('Escape');
	await expect(bar).toBeHidden();

	// From the keyboard, Space on a title selects; the removal is saved.
	await row('Signal Remix').focus();
	await page.keyboard.press('Space');
	await expect(bar).toContainText('1 song selected');
	await expect(page.getByRole('region', { name: 'Player' }).getByText('Signal Remix')).toBeHidden();
	await bar.getByRole('button', { name: 'Remove' }).click();
	// Edits are sent one at a time, so the next response may be the Undo's: wait for the server
	// to hold the removal instead.
	const items = `/libraries/${server.ids.library}/playlists/${mix}/items`;
	const saved = async () =>
		(await server.api(items)).items.map((i: { track: { title: string } }) => i.track.title);
	await expect.poll(saved).toEqual(['Signal Part 1', 'Signal Part 2']);
	await page.reload();
	await expect(titles()).toHaveText(['Signal Part 1', 'Signal Part 2']);
});

test('a double click plays a song in a playlist, as a click there selects it', async ({
	page,
	server
}) => {
	const mix = await signalMix(server);
	await page.goto(`/playlists/${mix}`);
	await page.getByRole('button', { name: 'Signal Part 2', exact: true }).dblclick();
	const player = page.getByRole('region', { name: 'Player' });
	await expect(player.getByText('Signal Part 2')).toBeVisible();
});

test('reorders with Alt+arrows', async ({ page, server }) => {
	const mix = await signalMix(server);
	await page.goto(`/playlists/${mix}`);
	const row = (title: string) => page.getByRole('button', { name: title, exact: true });
	const bar = page.getByRole('toolbar', { name: 'Selected songs' });
	const titles = () => page.locator('.track .title');
	let saves = 0;
	page.on('response', (r) => r.request().method() === 'PATCH' && saves++);

	// From the keyboard: the song stays selected and focused as it moves, and stops at the end.
	await row('Signal Part 1').focus();
	await page.keyboard.press('Space');
	await page.keyboard.press('Alt+ArrowDown');
	await expect(titles()).toHaveText(['Signal Part 2', 'Signal Part 1', 'Signal Remix']);
	await expect(row('Signal Part 1')).toBeFocused();
	await expect(row('Signal Part 1')).toHaveAccessibleDescription('Selected');
	await page.keyboard.press('Alt+ArrowDown');
	await page.keyboard.press('Alt+ArrowDown');
	await expect(titles()).toHaveText(['Signal Part 2', 'Signal Remix', 'Signal Part 1']);
	await page.keyboard.press('Alt+ArrowUp');
	await expect(titles()).toHaveText(['Signal Part 2', 'Signal Part 1', 'Signal Remix']);

	// A scattered selection steps as it is; the top one cannot go higher, so it stays.
	await page.keyboard.press('Escape');
	await row('Signal Part 2').click();
	await row('Signal Remix').click({ modifiers: ['ControlOrMeta'] });
	await page.keyboard.press('Alt+ArrowUp');
	await expect(titles()).toHaveText(['Signal Part 2', 'Signal Remix', 'Signal Part 1']);
	await expect(bar).toContainText('2 songs selected');

	// Saved, in the order shown: four moves, as the press at the bottom moved nothing.
	await expect.poll(() => saves).toBe(4);
	await page.reload();
	await expect(titles()).toHaveText(['Signal Part 2', 'Signal Remix', 'Signal Part 1']);
});

test.describe('dragging', () => {
	const rows = (page: Page) => page.locator('.track');
	const titles = (page: Page) => page.locator('.track .title');

	/** Presses row `from`, by its duration unless `on` says where, ready to drag. */
	async function grab(page: Page, from: number, on = '.duration') {
		const box = (await rows(page).nth(from).locator(on).boundingBox())!;
		const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		await page.mouse.move(at.x, at.y);
		await page.mouse.down();
		return at;
	}

	/**
	 * Drags row `from` as a mouse does, with the browser's own drag events: over the page at each
	 * of `ys` in turn, waiting on `hover` at each, then dropped at the last. Playwright's mouse
	 * sends a drag's `dragover` only as it is dropped, so what shows during one is driven here.
	 */
	async function dragRow(
		page: Page,
		from: number,
		ys: number[],
		hover: (y: number) => Promise<void> = async () => {}
	) {
		const source = await rows(page).nth(from).locator('.duration').elementHandle();
		const x = (await rows(page).nth(from).boundingBox())!.x + 200;
		await page.evaluate(
			([el, x]) => {
				const data = new DataTransfer();
				(window as { dragData?: DataTransfer }).dragData = data;
				const at = el!.getBoundingClientRect();
				el!.dispatchEvent(
					new DragEvent('dragstart', {
						bubbles: true,
						cancelable: true,
						dataTransfer: data,
						clientX: x,
						clientY: at.y + at.height / 2
					})
				);
			},
			[source, x] as const
		);
		// The rows are marked once the browser has drawn its picture of them.
		await page.waitForTimeout(50);
		const fire = (type: string, y: number) =>
			page.evaluate(
				([type, x, y]) => {
					const dataTransfer = (window as { dragData?: DataTransfer }).dragData;
					const at = document.elementFromPoint(x, y) ?? document.body;
					at.dispatchEvent(
						new DragEvent(type, {
							bubbles: true,
							cancelable: true,
							dataTransfer,
							clientX: x,
							clientY: y
						})
					);
				},
				[type, x, y] as const
			);
		for (const y of ys) {
			await fire('dragover', y);
			await hover(y);
		}
		await fire('drop', ys.at(-1)!);
		await source!.dispatchEvent('dragend');
	}

	/** Just inside the top or bottom edge of row `n`. */
	async function edgeOf(page: Page, n: number, side: 'top' | 'bottom') {
		const box = (await rows(page).nth(n).boundingBox())!;
		return side === 'top' ? box.y + 2 : box.y + box.height - 2;
	}

	test('drags a song from anywhere on it, and saves the order', async ({ page, server }) => {
		const mix = await signalMix(server);
		await page.goto(`/playlists/${mix}`);
		const at = await grab(page, 0, '.title');
		await page.mouse.move(at.x, await edgeOf(page, 2, 'bottom'), { steps: 8 });
		const saved = page.waitForResponse((r) => r.request().method() === 'PATCH');
		await page.mouse.up();
		await expect(titles(page)).toHaveText(['Signal Part 2', 'Signal Remix', 'Signal Part 1']);
		// The dragged song is the selection now.
		await expect(page.getByRole('toolbar', { name: 'Selected songs' })).toContainText('1 song');

		await saved;
		await page.reload();
		await expect(titles(page)).toHaveText(['Signal Part 2', 'Signal Remix', 'Signal Part 1']);
	});

	test('drags a scattered selection together, showing where it will land', async ({
		page,
		server
	}) => {
		const mix = await signalMix(server);
		await page.goto(`/playlists/${mix}`);
		await titles(page).nth(1).click();
		await titles(page)
			.nth(2)
			.click({ modifiers: ['ControlOrMeta'] });
		await titles(page)
			.nth(1)
			.click({ modifiers: ['ControlOrMeta'] });
		await titles(page)
			.nth(0)
			.click({ modifiers: ['ControlOrMeta'] });
		// Parts 1 and Remix selected; dragging Remix carries both, showing where they will land.
		await dragRow(page, 2, [await edgeOf(page, 0, 'top')], async () => {
			await expect(page.locator('.drop')).toBeVisible();
			await expect(page.locator('.track.dragged')).toHaveCount(2);
			await expect(page.getByRole('toolbar', { name: 'Selected songs' })).toBeHidden();
		});
		await expect(titles(page)).toHaveText(['Signal Part 1', 'Signal Remix', 'Signal Part 2']);
		await expect(page.locator('.drop')).toBeHidden();
	});

	test('a drag that starts on a link moves rows; it does not follow the link', async ({
		page,
		server
	}) => {
		const mix = await signalMix(server);
		await page.goto(`/playlists/${mix}`);
		const at = await grab(page, 2, '.album-col a');
		await page.mouse.move(at.x, await edgeOf(page, 0, 'top'), { steps: 8 });
		await page.mouse.up();
		await expect(titles(page)).toHaveText(['Signal Remix', 'Signal Part 1', 'Signal Part 2']);
		await expect(page).toHaveURL(new RegExp(`/playlists/${mix}$`));
	});

	test('Escape, or a drop where it started, moves nothing', async ({ page, server }) => {
		const mix = await signalMix(server);
		await page.goto(`/playlists/${mix}`);
		const edits: string[] = [];
		page.on('request', (r) => r.method() === 'PATCH' && edits.push(r.url()));

		let at = await grab(page, 0);
		await page.mouse.move(at.x, await edgeOf(page, 2, 'bottom'), { steps: 8 });
		await page.keyboard.press('Escape');
		await page.mouse.up();
		await expect(page.locator('.drop')).toBeHidden();

		at = await grab(page, 1);
		await page.mouse.move(at.x, at.y + 12, { steps: 4 });
		await page.mouse.up();

		await expect(titles(page)).toHaveText(['Signal Part 1', 'Signal Part 2', 'Signal Remix']);
		expect(edits).toEqual([]);
	});

	test('scrolls while held near the edge', async ({ page, server }) => {
		await page.setViewportSize({ width: 1280, height: 600 });
		const long = await longMix(server);
		await page.goto(`/playlists/${long}`);
		const main = page.locator('main');
		const bottom = (await main.boundingBox())!;
		await dragRow(page, 0, [bottom.y + bottom.height - 10], () =>
			expect.poll(() => main.evaluate((m) => m.scrollTop)).toBeGreaterThan(600)
		);
		// The first song left the top for well down the list: everything above it moved up one.
		const before = (await titles(page).allTextContents()).length;
		const rest = Array.from({ length: before - 1 }, (_, k) =>
			k % 3 === 2 ? 'Signal Part 1' : k % 3 === 0 ? 'Signal Part 2' : 'Signal Remix'
		);
		const order = await titles(page).allTextContents();
		const landed = order.findIndex((title, k) => title !== rest[k]);
		expect(landed).toBeGreaterThan(10);
		expect(order[landed]).toBe('Signal Part 1');
	});
});

test('scrolling past the end of a long playlist leaves the app where it is', async ({
	page,
	server
}) => {
	await page.setViewportSize({ width: 1280, height: 600 });
	const long = await longMix(server);
	await page.goto(`/playlists/${long}`);
	await expect(page.locator('.track').first()).toBeVisible();
	await page.locator('main').evaluate((m) => (m.scrollTop = m.scrollHeight));
	await page.mouse.move(640, 300);
	await page.mouse.wheel(0, 2000);
	// Nothing in the list reaches past the window, so there is nothing more to scroll to.
	expect(await page.evaluate(() => document.scrollingElement!.scrollHeight)).toBe(600);
	expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(0);
});

test.describe('adding to a playlist', () => {
	const titles = (page: Page) => page.locator('.track .title');
	const more = (page: Page, title: string) =>
		page.getByRole('button', { name: `Actions for ${title}` });

	test('adds a song from its ⋯, and opens the playlist', async ({ page, server }) => {
		await signalMix(server);
		await roadTrip(server);
		await page.goto(`/albums/${server.ids.albums.Signal}`);
		await more(page, 'Signal Part 2').click();
		const menu = page.getByRole('menu', { name: 'Actions for “Signal Part 2”' });
		await menu.getByRole('menuitem', { name: /Road Trip/ }).click();
		await expect(menu).toBeHidden();
		await expect(page.getByRole('status')).toHaveText(/Added “Signal Part 2” to “Road Trip”/);
		await holds(server, 'Road Trip', 1);

		await page.getByRole('button', { name: 'Open' }).click();
		await expect(page.getByRole('heading', { name: 'Road Trip' })).toBeVisible();
		await expect(titles(page)).toHaveText(['Signal Part 2']);
	});

	test('warns about a song already there, and adds it only if asked', async ({ page, server }) => {
		const mix = await signalMix(server);
		await page.goto(`/albums/${server.ids.albums.Signal}`);
		const dialog = page.getByRole('dialog', { name: 'Already in this playlist' });

		await more(page, 'Signal Part 1').click();
		await page.getByRole('menuitem', { name: /Signal Mix/ }).click();
		await expect(dialog).toContainText(
			'“Signal Part 1” is already in “Signal Mix”. Add it anyway?'
		);
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(dialog).toBeHidden();

		await more(page, 'Signal Part 1').click();
		await page.getByRole('menuitem', { name: /Signal Mix/ }).click();
		const saved = page.waitForResponse((r) => r.request().method() === 'PATCH');
		await dialog.getByRole('button', { name: 'Add anyway' }).click();
		await saved;
		await page.goto(`/playlists/${mix}`);
		await expect(titles(page)).toHaveText([
			'Signal Part 1',
			'Signal Part 2',
			'Signal Remix',
			'Signal Part 1'
		]);
	});

	test('makes a new playlist with the song in it', async ({ page, server }) => {
		await page.goto(`/albums/${server.ids.albums.Signal}`);
		await more(page, 'Signal Remix').click();
		await page.getByRole('menuitem', { name: 'New playlist…' }).click();
		const dialog = page.getByRole('dialog', { name: 'New playlist' });
		await dialog.getByRole('textbox', { name: 'Title' }).fill('Favorites');
		await dialog.getByRole('button', { name: 'Create' }).click();
		await expect(dialog).toBeHidden();
		await expect(page.getByRole('status')).toHaveText(/Added “Signal Remix” to “Favorites”/);
		// Still on the album.
		await expect(page.getByRole('heading', { level: 1, name: 'Signal' })).toBeVisible();
		await holds(server, 'Favorites', 1);

		await page.goto('/playlists');
		await expect(page.locator('main').getByRole('link', { name: /Favorites/ })).toContainText(
			'1 song'
		);
	});

	test('adds the selection, skipping songs already there if asked', async ({ page, server }) => {
		const mix = await signalMix(server);
		await roadTrip(server, ['Signal Part 2']);
		await page.goto(`/playlists/${mix}`);
		await expect(titles(page)).toHaveCount(3);
		await page.keyboard.press('ControlOrMeta+a');
		const bar = page.getByRole('toolbar', { name: 'Selected songs' });
		await bar.getByRole('button', { name: 'Add to queue or playlist' }).click();
		await page.getByRole('menuitem', { name: /Road Trip/ }).click();

		const dialog = page.getByRole('dialog', { name: 'Already in this playlist' });
		await expect(dialog).toContainText('1 of these 3 songs is already in “Road Trip”.');
		await dialog.getByRole('button', { name: 'Skip duplicates' }).click();
		await expect(page.getByRole('status')).toHaveText(/Added 2 songs to “Road Trip”/);
		// The selection is still there, for whatever comes next.
		await expect(bar).toContainText('3 songs selected');
		await holds(server, 'Road Trip', 3);

		await page.getByRole('button', { name: 'Open' }).click();
		await expect(titles(page)).toHaveText(['Signal Part 2', 'Signal Part 1', 'Signal Remix']);
	});

	test('adds to the playlist open on screen at once', async ({ page, server }) => {
		const mix = await signalMix(server);
		await page.goto(`/playlists/${mix}`);
		await more(page, 'Signal Remix').click();
		await page.getByRole('menuitem', { name: /Signal Mix/ }).click();
		await page.getByRole('button', { name: 'Add anyway' }).click();
		await expect(titles(page)).toHaveText([
			'Signal Part 1',
			'Signal Part 2',
			'Signal Remix',
			'Signal Remix'
		]);
		await expect(page.getByText('4 songs · ')).toBeVisible();

		// Its next edit is not taken for a change made elsewhere.
		await titles(page).first().click();
		const saved = page.waitForResponse(
			(r) => r.request().method() === 'PATCH' && !!r.request().postDataJSON().ops?.[0].positions
		);
		await page
			.getByRole('toolbar', { name: 'Selected songs' })
			.getByRole('button', { name: 'Remove' })
			.click();
		expect((await saved).status()).toBe(200);
		await expect(page.getByRole('status')).not.toHaveText(/another device/);
		await page.reload();
		await expect(titles(page)).toHaveText(['Signal Part 2', 'Signal Remix', 'Signal Remix']);
	});

	test('scrolls through every playlist, a page at a time, staying open', async ({
		page,
		server
	}) => {
		// More than a page of them.
		await Promise.all(
			Array.from({ length: 150 }, (_, i) => createPlaylist(server, `Playlist ${i + 1}`, []))
		);
		await page.goto(`/albums/${server.ids.albums.Signal}`);
		await more(page, 'Signal Part 1').click();
		const menu = page.getByRole('menu');
		const items = menu.locator('.list').getByRole('menuitem');
		// The first page of playlists, Liked Songs among them.
		await expect(items).toHaveCount(100);

		await items.first().hover();
		await page.mouse.wheel(0, 10_000);
		await expect(items).toHaveCount(151);
		// Its end reached, it still holds the scroll.
		await page.mouse.wheel(0, 10_000);
		await expect(menu).toBeVisible();
	});

	test('works from the keyboard', async ({ page, server }) => {
		await signalMix(server);
		await roadTrip(server);
		// Liked Songs is pinned, so the server lists it first.
		const [liked, next, last] = await menuOrder(server);
		expect(liked).toBe('Liked Songs');
		await page.goto(`/albums/${server.ids.albums.Signal}`);
		await more(page, 'Signal Part 1').focus();
		await page.keyboard.press('Enter');
		await expect(page.getByRole('menuitem', { name: 'Play', exact: true })).toBeFocused();
		// Play, the five song actions, Download, the two ways on that are not this album, New playlist
		// and the three playlists.
		await expect(page.getByRole('menuitem')).toHaveCount(13);
		const names = [
			'Queue next',
			'Queue last',
			'Add to Up Next…',
			'Add to Liked Songs',
			'Hide song',
			'Download',
			'Go to artist',
			'Copy album link',
			'New playlist…'
		];
		for (const name of names) {
			await page.keyboard.press('ArrowDown');
			await expect(page.getByRole('menuitem', { name, exact: true })).toBeFocused();
		}
		await page.keyboard.press('ArrowDown');
		await expect(page.getByRole('menuitem', { name: new RegExp(`^${liked}`) })).toBeFocused();
		await page.keyboard.press('ArrowDown');
		await expect(page.getByRole('menuitem', { name: next })).toBeFocused();
		for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowUp');
		await expect(page.getByRole('menuitem', { name: last })).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(page.getByRole('menu')).toBeHidden();
		await expect(more(page, 'Signal Part 1')).toBeFocused();
	});
});

test.describe('adding a whole album, artist, or playlist', () => {
	const titles = (page: Page) => page.locator('.track .title');
	/** The ops the next edit sends. */
	const nextEdit = (page: Page) =>
		page
			.waitForRequest((r) => r.method() === 'PATCH')
			.then((r) => r.postDataJSON().ops as { items: unknown[] }[]);

	test('adds an album, which the server expands', async ({ page, server }) => {
		await roadTrip(server);
		await page.goto(`/albums/${server.ids.albums.Signal}`);
		await page.getByRole('button', { name: 'Actions for “Signal”' }).click();
		const sent = nextEdit(page);
		await page.getByRole('menuitem', { name: /Road Trip/ }).click();
		expect((await sent)[0].items).toEqual([{ type: 'album', id: server.ids.albums.Signal }]);
		await expect(page.getByRole('status')).toHaveText(/Added “Signal” to “Road Trip”/);
		await holds(server, 'Road Trip', 3);

		await page.getByRole('button', { name: 'Open' }).click();
		await expect(titles(page)).toHaveText(['Signal Part 1', 'Signal Part 2', 'Signal Remix']);
	});

	test('checks a filtered album by the songs shown', async ({ page, server }) => {
		await roadTrip(server, ['Signal Part 1', 'Signal Part 2']);
		// Calm leaves out Part 2, which the playlist holds, so only Part 1 repeats.
		await page.goto(`/albums/${server.ids.albums.Signal}?tagAny=${server.ids.tags.Calm}`);
		await expect(titles(page)).toHaveText(['Signal Part 1', 'Signal Remix']);
		await page.getByRole('button', { name: 'Actions for “Signal”' }).click();
		await page.getByRole('menuitem', { name: /Road Trip/ }).click();
		const dialog = page.getByRole('dialog', { name: 'Already in this playlist' });
		await expect(dialog).toContainText('1 of these 2 songs is already in “Road Trip”.');
		const sent = nextEdit(page);
		await dialog.getByRole('button', { name: 'Skip duplicates' }).click();
		expect((await sent)[0].items).toEqual([
			{ type: 'track', id: server.ids.tracks['Signal Remix'] }
		]);
	});

	test('checks a filtered playlist by the songs shown', async ({ page, server }) => {
		const mix = await signalMix(server);
		await roadTrip(server, ['Signal Part 1']);
		// Calm leaves out Part 2, so the two shown are Part 1, which Road Trip holds, and Remix.
		await page.goto(`/playlists/${mix}?tagAny=${server.ids.tags.Calm}`);
		await expect(titles(page)).toHaveText(['Signal Part 1', 'Signal Remix']);
		await page.locator('main').getByRole('button', { name: 'Actions for “Signal Mix”' }).click();
		await page.getByRole('menuitem', { name: /Road Trip/ }).click();
		const dialog = page.getByRole('dialog', { name: 'Already in this playlist' });
		await expect(dialog).toContainText('1 of these 2 songs is already in “Road Trip”.');
		const sent = nextEdit(page);
		await dialog.getByRole('button', { name: 'Skip duplicates' }).click();
		expect((await sent)[0].items).toEqual([
			{ type: 'track', id: server.ids.tracks['Signal Remix'] }
		]);
	});

	test('skips the songs of an album already there, if asked', async ({ page, server }) => {
		await roadTrip(server, ['Signal Part 2']);
		await page.goto(`/albums/${server.ids.albums.Signal}`);
		await page.getByRole('button', { name: 'Actions for “Signal”' }).click();
		await page.getByRole('menuitem', { name: /Road Trip/ }).click();
		const dialog = page.getByRole('dialog', { name: 'Already in this playlist' });
		await expect(dialog).toContainText(
			'1 of the 3 songs in “Signal” is already in “Road Trip”. Add them anyway?'
		);
		const sent = nextEdit(page);
		await dialog.getByRole('button', { name: 'Skip duplicates' }).click();
		// Only the others, by name, as the album would bring the repeat with it.
		expect((await sent)[0].items).toEqual([
			{ type: 'track', id: server.ids.tracks['Signal Part 1'] },
			{ type: 'track', id: server.ids.tracks['Signal Remix'] }
		]);
		await expect(page.getByRole('status')).toHaveText(/Added 2 songs to “Road Trip”/);
		await holds(server, 'Road Trip', 3);
		await page.getByRole('button', { name: 'Open' }).click();
		await expect(titles(page)).toHaveText(['Signal Part 2', 'Signal Part 1', 'Signal Remix']);
	});

	test('makes a new playlist from an artist', async ({ page, server }) => {
		const artist = server.ids.artists['Aurora Lane'];
		await page.goto(`/artists/${artist}`);
		await page.getByRole('button', { name: 'Actions for “Aurora Lane”' }).click();
		await page.getByRole('menuitem', { name: 'New playlist…' }).click();
		const dialog = page.getByRole('dialog', { name: 'New playlist' });
		await dialog.getByRole('textbox', { name: 'Title' }).fill('All of Aurora');
		const created = page.waitForRequest(
			(r) => r.method() === 'POST' && r.url().endsWith('/playlists')
		);
		await dialog.getByRole('button', { name: 'Create' }).click();
		expect((await created).postDataJSON().items).toEqual([{ type: 'artist', id: artist }]);
		await expect(page.getByRole('status')).toHaveText(/Added “Aurora Lane” to “All of Aurora”/);
		await holds(server, 'All of Aurora', 3);

		await page.goto('/playlists');
		await expect(page.locator('main').getByRole('link', { name: /All of Aurora/ })).toContainText(
			'3 songs'
		);
	});

	test('adds a playlist to another, or to itself at once', async ({ page, server }) => {
		const mix = await signalMix(server);
		const road = await roadTrip(server);
		await page.goto(`/playlists/${mix}`);
		const more = page.getByRole('button', { name: 'Actions for “Signal Mix”' });

		await more.click();
		const sent = nextEdit(page);
		await page.getByRole('menuitem', { name: /Road Trip/ }).click();
		expect((await sent)[0].items).toEqual([{ type: 'playlist', id: mix }]);

		await more.click();
		await page.getByRole('menuitem', { name: /Signal Mix/ }).click();
		const dialog = page.getByRole('dialog', { name: 'Already in this playlist' });
		await expect(dialog).toContainText('All of “Signal Mix” is already in “Signal Mix”.');
		await expect(dialog.getByRole('button', { name: 'Skip duplicates' })).toBeHidden();
		await dialog.getByRole('button', { name: 'Add anyway' }).click();
		await expect(titles(page)).toHaveCount(6);
		await expect(page.getByText('6 songs · ')).toBeVisible();
		await holds(server, 'Road Trip', 3);

		await page.goto(`/playlists/${road}`);
		await expect(titles(page)).toHaveText(['Signal Part 1', 'Signal Part 2', 'Signal Remix']);
	});
});

test.describe('on a touch screen', () => {
	test.use({ hasTouch: true });

	test('drags a song after a long press', async ({ page, server }) => {
		const mix = await signalMix(server);
		await page.goto(`/playlists/${mix}`);
		const rows = page.locator('.track');
		const start = (await rows.nth(0).locator('.duration').boundingBox())!;
		const target = (await rows.nth(2).boundingBox())!;
		const x = start.x + start.width / 2;
		const cdp = await page.context().newCDPSession(page);
		const touch = (type: string, y?: number) =>
			cdp.send('Input.dispatchTouchEvent', {
				type,
				touchPoints: y === undefined ? [] : [{ x, y }]
			});
		await touch('touchStart', start.y + start.height / 2);
		await page.waitForTimeout(700);
		for (let y = start.y + 20; y < target.y + target.height - 2; y += 12)
			await touch('touchMove', y);
		await touch('touchMove', target.y + target.height - 2);
		await touch('touchEnd');
		await expect(page.locator('.track .title')).toHaveText([
			'Signal Part 2',
			'Signal Remix',
			'Signal Part 1'
		]);
	});

	test('a tap plays, a long press selects, and then a tap selects', async ({ page, server }) => {
		const mix = await signalMix(server);
		await page.goto(`/playlists/${mix}`);
		const row = (title: string) => page.getByRole('button', { name: title, exact: true });
		const bar = page.getByRole('toolbar', { name: 'Selected songs' });

		await row('Signal Part 2').tap();
		const player = page.getByRole('region', { name: 'Player' });
		await expect(player.getByText('Signal Part 2')).toBeVisible();
		await expect(bar).toBeHidden();

		// A finger held down, as Chrome reports it.
		const box = (await row('Signal Part 1').boundingBox())!;
		const touch = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		const cdp = await page.context().newCDPSession(page);
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touch] });
		await page.waitForTimeout(700);
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await expect(bar).toContainText('1 song selected');
		// The hold selects here, and opens no menu.
		await expect(page.getByRole('menu')).toBeHidden();

		await row('Signal Remix').tap();
		await expect(bar).toContainText('2 songs selected');
		await row('Signal Part 1').tap();
		await expect(bar).toContainText('1 song selected');
		await expect(row('Signal Remix')).toHaveAccessibleDescription('Selected');
	});
});
