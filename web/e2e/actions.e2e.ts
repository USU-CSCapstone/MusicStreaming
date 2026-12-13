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
