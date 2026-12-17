import type { Page } from '@playwright/test';
import { createPlaylist, expect, test } from './test';

// Signal Part 1 is Ambient and Calm, Part 2 Ambient, and the Remix Electronic and Calm. Kindling,
// on another album, is Folk.

/** The song titles listed on the page, in order. */
const titles = (page: Page) => page.locator('.track .title');
/** The filter button in a tag column's heading, for the type `key` (`Genre` is `genre`). */
const filterButton = (page: Page, key: string) =>
	page.getByRole('button', { name: new RegExp(`^Filter by ${key}`) });
/** The heading of the list's column `name`. */
const columnHeading = (page: Page, name: string) =>
	page.getByRole('group', { name: 'Song columns' }).getByText(name, { exact: true });
/** The list's one button for sorting and filtering, where its headings do not fit. */
const narrowButton = (page: Page) =>
	page.getByRole('button', { name: 'Sort and filter', exact: true });

/** Shows the columns `names` through the chooser at the end of the header. */
async function showColumns(page: Page, ...names: string[]) {
	await page.getByRole('button', { name: 'Columns', exact: true }).click();
	for (const name of names) await page.getByRole('menuitemcheckbox', { name }).click();
	await page.keyboard.press('Escape');
}

test('songs filter by tags from the columns, held in the URL', async ({ page, server }) => {
	const { Ambient } = server.ids.tags;
	await page.goto('/songs');
	const songs = titles(page);
	await expect(songs).toHaveCount(4);
	await showColumns(page, 'Genre', 'Mood');
	await filterButton(page, 'genre').click();
	await page.getByRole('checkbox', { name: /Ambient/ }).check();
	await expect(page).toHaveURL(new RegExp(`tagAny=${Ambient}`));
	await page.keyboard.press('Escape');
	await expect(songs).toHaveText(['Signal Part 2', 'Signal Part 1']);

	await filterButton(page, 'mood').click();
	await page.getByRole('searchbox', { name: 'Find a mood' }).fill('cal');
	await page.getByRole('checkbox', { name: /Calm/ }).check();
	await page.keyboard.press('Escape');
	await expect(songs).toHaveText(['Signal Part 1']);

	// A reload is the same filtered list, each heading saying what it holds.
	await page.reload();
	await expect(songs).toHaveText(['Signal Part 1']);
	await expect(filterButton(page, 'genre')).toHaveAccessibleName('Filter by genre, 1 chosen');

	// A type's tags clear together from its heading.
	await filterButton(page, 'genre').click();
	await page.getByRole('button', { name: 'Clear', exact: true }).click();
	await page.keyboard.press('Escape');
	await expect(songs).toHaveText(['Signal Remix', 'Signal Part 1']);
	await filterButton(page, 'mood').click();
	await page.getByRole('button', { name: 'Clear', exact: true }).click();
	await page.keyboard.press('Escape');
	await expect(songs).toHaveCount(4);
	await expect(page).not.toHaveURL(/tag(All|Any)=/);
});

test('a tag column shows once chosen, lists the tags, and stays on a filtered list', async ({
	page,
	server
}) => {
	await page.goto('/songs');
	await expect(titles(page)).toHaveCount(4);
	await expect(columnHeading(page, 'Genre')).toHaveCount(0);
	await expect(page.locator('.track').getByRole('link', { name: 'Ambient' })).toHaveCount(0);

	await showColumns(page, 'Genre');
	await expect(columnHeading(page, 'Genre')).toBeVisible();
	await expect(
		page
			.locator('.track')
			.filter({ hasText: 'Signal Part 1' })
			.getByRole('link', { name: 'Ambient' })
	).toBeVisible();
	// The choice is kept on this device.
	await page.reload();
	await expect(columnHeading(page, 'Genre')).toBeVisible();

	// A filter's column cannot be hidden while it filters, chosen or not.
	await page.goto(`/songs?tagAny=${server.ids.tags.Calm}`);
	await expect(titles(page)).toHaveText(['Signal Remix', 'Signal Part 1']);
	await expect(columnHeading(page, 'Mood')).toBeVisible();
	await page.getByRole('button', { name: 'Columns', exact: true }).click();
	await expect(page.getByRole('menuitemcheckbox', { name: /^Mood/ })).toHaveAttribute(
		'aria-disabled',
		'true'
	);
});

test("an album's tags lead to their pages, which play what carries them", async ({
	page,
	server
}) => {
	await page.goto('/albums');
	await page
		.getByRole('link', { name: /Signal/ })
		.first()
		.click();
	await expect(page.getByRole('heading', { level: 1, name: 'Signal' })).toBeVisible();

	// The album's own tags, in its header.
	await page.getByRole('group', { name: 'Mood' }).getByRole('link', { name: 'Calm' }).click();
	await expect(page).toHaveURL(new RegExp(`/tags/${server.ids.tags.Calm}$`));
	await expect(page.getByRole('heading', { level: 1, name: 'Calm' })).toBeVisible();
	await expect(page.getByText('2 songs · 1 album · 1 artist')).toBeVisible();
	const songs = titles(page);
	await expect(songs).toHaveText(['Signal Part 1', 'Signal Remix']);

	await page.getByRole('main').getByRole('button', { name: 'Play', exact: true }).click();
	await expect(page.locator('.track.current .title')).toHaveText('Signal Part 1');
});

test("an album's songs filter from the columns, and play only what shows", async ({
	page,
	server
}) => {
	await page.goto(`/albums/${server.ids.albums.Signal}`);
	await expect(titles(page)).toHaveCount(3);
	await showColumns(page, 'Mood');
	await filterButton(page, 'mood').click();
	await page.getByRole('checkbox', { name: /Calm/ }).check();
	await page.keyboard.press('Escape');
	await expect(page).toHaveURL(new RegExp(`tagAny=${server.ids.tags.Calm}`));
	await expect(titles(page)).toHaveText(['Signal Part 1', 'Signal Remix']);

	// Part 2, left out, is left out of the queue too.
	await page.getByRole('main').getByRole('button', { name: 'Play', exact: true }).click();
	const player = page.getByRole('region', { name: 'Player' });
	await expect(player.getByText('Signal Part 1')).toBeVisible();
	await player.getByRole('button', { name: 'Next' }).click();
	await expect(player.getByText('Signal Remix')).toBeVisible();
});

test("a playlist's songs filter from the columns, and clearing puts them back", async ({
	page,
	server
}) => {
	const id = await createPlaylist(server, 'Signal Mix', [
		'Signal Part 1',
		'Signal Part 2',
		'Signal Remix'
	]);
	await page.goto(`/playlists/${id}`);
	await expect(titles(page)).toHaveCount(3);
	await showColumns(page, 'Mood');
	await filterButton(page, 'mood').click();
	await page.getByRole('checkbox', { name: /Calm/ }).check();
	await page.keyboard.press('Escape');
	await expect(page).toHaveURL(new RegExp(`tagAny=${server.ids.tags.Calm}`));
	await expect(titles(page)).toHaveText(['Signal Part 1', 'Signal Remix']);

	await filterButton(page, 'mood').click();
	await page.getByRole('button', { name: 'Clear', exact: true }).click();
	await page.keyboard.press('Escape');
	await expect(titles(page)).toHaveText(['Signal Part 1', 'Signal Part 2', 'Signal Remix']);
});

test('on a phone, a tag type opens as a sheet', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/songs');
	await narrowButton(page).click();
	await page.getByRole('menuitem', { name: 'Genre' }).click();
	const sheet = page.getByRole('group', { name: 'Genre filter' });
	await expect(sheet).toBeVisible();
	const box = (await sheet.boundingBox())!;
	expect(box.width).toBe(390);
	expect(box.y + box.height).toBeCloseTo(844, 0);

	await sheet.getByRole('checkbox', { name: /Electronic/ }).check();
	await sheet.getByRole('button', { name: 'Close genre filter' }).click();
	await expect(sheet).not.toBeVisible();
	await expect(titles(page)).toHaveText(['Signal Remix']);
});

test('a search offers no tag filters', async ({ page }) => {
	await page.goto('/search?q=signal');
	await expect(titles(page)).toHaveCount(3);
	// Tags are found by name rather than applied (`requirements/search.md` §5).
	await expect(page.getByRole('group', { name: 'Filter by tags' })).toHaveCount(0);
	await expect(page.getByRole('main').getByRole('button', { name: /Genre|Filter by/ })).toHaveCount(
		0
	);
});

test('on a phone, search leads to each tag type', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/search');
	await page
		.getByRole('navigation', { name: 'Browse tags' })
		.getByRole('link', { name: 'Moods' })
		.click();
	await expect(page.getByRole('heading', { level: 1, name: 'Moods' })).toBeVisible();
});

test('the sidebar has a section for each tag type, listing its tags', async ({ page, server }) => {
	await page.goto('/songs');
	const nav = page.getByRole('navigation', { name: 'Library' }).first();
	await nav.getByRole('link', { name: 'Genres' }).click();
	await expect(page.getByRole('heading', { level: 1, name: 'Genres' })).toBeVisible();
	await expect(page.getByText('3 genres')).toBeVisible();
	const main = page.getByRole('main');
	await expect(main.getByRole('link', { name: /Ambient/ })).toContainText('2 songs');

	await main.getByRole('link', { name: /Electronic/ }).click();
	await expect(page).toHaveURL(new RegExp(`/tags/${server.ids.tags.Electronic}$`));
	await expect(nav.getByRole('link', { name: 'Genres' })).toHaveAttribute('aria-current', 'page');

	await nav.getByRole('link', { name: 'Moods' }).click();
	await expect(main.getByRole('link', { name: /Calm/ })).toBeVisible();
});
