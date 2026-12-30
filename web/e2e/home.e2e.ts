import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { observe } from './observe';
import { createPlaylist, expect, go, onDevice, test } from './test';

// Home against a real server: what it shows of the library, and that it follows it.

const main = (page: import('@playwright/test').Page) => page.getByRole('main');

test('Home greets, lists the albums added last first, and offers each shelf', async ({
	page,
	server
}) => {
	const { library } = server.ids;
	await createPlaylist(server, 'Road Trip', ['Signal Part 1']);
	await createPlaylist(server, 'Late Night', ['Kindling']);
	await page.goto('/');

	await expect(page).toHaveURL(/\/$/);
	await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(
		/^Good (morning|afternoon|evening)$/
	);
	await expect(main(page).getByText(/ · [\d,]+ songs$/)).toBeVisible();

	// The newest album first, as the server orders them.
	const newest: { items: { title: string }[] } = await server.api(
		`/libraries/${library}/albums?sort=dateAdded&order=desc&limit=12`
	);
	await expect(
		main(page).getByRole('region', { name: 'Recently added' }).locator('.title')
	).toHaveText(newest.items.map((a) => a.title));

	// The playlists changed last first, and the genres with the most songs first, as the server
	// orders them.
	const recent: { items: { title: string }[] } = await server.api(
		`/libraries/${library}/playlists?sort=modified&order=desc&limit=6`
	);
	await expect(
		main(page).getByRole('list', { name: 'Recent playlists' }).locator('.title')
	).toHaveText(recent.items.map((p) => p.title));
	const biggest: { items: { name: string }[] } = await server.api(
		`/libraries/${library}/tags?type=genre&sort=trackCount&order=desc&limit=12`
	);
	const genres = main(page).getByRole('region', { name: 'Browse by genre' });
	await expect(genres.locator('.title')).toHaveText(biggest.items.map((t) => t.name));
	await expect(genres.getByRole('link', { name: /Ambient/ })).toBeVisible();

	// Home is the sidebar's first link and the page it marks, and the sidebar no longer says
	// what library it is.
	const first = page.getByRole('navigation', { name: 'Library' }).first().getByRole('link').first();
	await expect(first).toHaveText('Home');
	await expect(first).toHaveAttribute('aria-current', 'page');
	await expect(page.getByRole('contentinfo')).toHaveCount(0);
});

test('a kept queue restores from Home', async ({ page, server }) => {
	const sent = observe(page);
	const bar = page.getByRole('region', { name: 'Player' });
	await page.goto(`/albums/${server.ids.albums.Signal}`);
	await main(page).getByRole('button', { name: 'Play', exact: true }).click();
	await expect(bar.getByText('Signal Part 1')).toBeVisible();
	// Queue a song, so the queue was adjusted, and then start another queue, which keeps it.
	await main(page).getByRole('button', { name: 'Actions for Signal Remix' }).click();
	await page.getByRole('menuitem', { name: 'Queue last' }).click();
	await expect.poll(() => sent.edits.at(-1)).toMatchObject({ type: 'add' });
	const first = (await server.api('/me/queue')).queueId;
	await main(page).getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => sent.starts.length).toBe(2);

	await go(page, '/');
	const shelf = main(page).getByRole('region', { name: 'Your queues' });
	await expect(shelf.getByRole('listitem')).toHaveCount(1);
	await shelf.getByRole('button', { name: /^Restore Signal \(Signal Part 1\)/ }).click();
	await expect.poll(() => sent.restores).toEqual([first]);
	await expect.poll(async () => (await server.api('/me/queue')).queueId).toBe(first);
	// Nothing is left to go back to: the queue it replaced was never adjusted.
	await expect(shelf).toHaveCount(0);
});

test('Home shows an album a scan adds', async ({ device }) => {
	const { page, server } = device;
	// Opened once, so the library comes to the device.
	await page.goto('/');
	await expect.poll(() => onDevice(page, server.ids.library), { timeout: 30_000 }).toBe(true);
	const shelf = main(page).getByRole('region', { name: 'Recently added' });
	await expect(shelf.getByRole('link', { name: /Hearth/ })).toBeVisible();

	// A new album in the music folder: the scanner finds it, and the library's feed carries it here.
	const dir = join(server.home, 'music/Birch Hollow/Ember');
	mkdirSync(dir, { recursive: true });
	const tags = {
		title: 'Ember',
		album: 'Ember',
		artist: 'Birch Hollow',
		album_artist: 'Birch Hollow'
	};
	const args = ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '5'];
	for (const [key, value] of Object.entries(tags)) args.push('-metadata', `${key}=${value}`);
	execFileSync('ffmpeg', [...args, '-c:a', 'flac', join(dir, 'Ember.flac')]);
	await expect(shelf.getByRole('listitem').first()).toContainText('Ember', { timeout: 20_000 });
});
