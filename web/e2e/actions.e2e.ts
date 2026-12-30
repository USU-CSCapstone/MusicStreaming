import type { Page } from '@playwright/test';
import type { Server } from './server';
import { expect, test } from './test';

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

test.describe('on a phone’s touch screen', () => {
	test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

	test('a hold opens a song’s actions', async ({ page }) => {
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
		await expect(page.getByRole('region', { name: 'Player' })).toBeHidden();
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
