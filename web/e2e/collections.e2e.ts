import type { Page } from '@playwright/test';
import { expect, test } from './test';

// The library has two albums, Signal and Hearth, and three genres.

/** The titles of the cards or rows the collection lists, in order. */
const titles = (page: Page) => page.getByRole('main').locator('.grid .title, .list .title');

test('a sort in the URL orders the albums, and the same one back to front reverses them', async ({
	page
}) => {
	await page.goto('/albums?sort=name&order=desc');
	await expect(titles(page)).toHaveText(['Signal', 'Hearth']);

	await page.goto('/albums?sort=dateAdded&order=asc');
	await expect(titles(page)).toHaveCount(2);
	const oldest = await titles(page).allTextContents();
	await page.goto('/albums?sort=dateAdded&order=desc');
	await expect(titles(page)).toHaveText([...oldest].reverse());
});

test('a sort the kind does not offer is its start sort', async ({ page }) => {
	await page.goto('/albums?sort=trackCount&order=desc');
	await expect(titles(page)).toHaveText(['Hearth', 'Signal']);
});

test('Genres lists cards and a list, and says how many', async ({ page }) => {
	await page.goto('/tags?type=genre');
	await expect(page.getByRole('heading', { level: 1, name: 'Genres' })).toBeVisible();
	await expect(page.getByText('3 genres')).toBeVisible();
	await expect(page.locator('.grid')).toBeVisible();
	await expect(titles(page)).toHaveText(['Ambient', 'Electronic', 'Folk']);

	await page.getByRole('button', { name: 'List view' }).click();
	await expect(page.locator('.list')).toBeVisible();
	await expect(titles(page)).toHaveText(['Ambient', 'Electronic', 'Folk']);

	await page.getByRole('button', { name: 'Grid view' }).click();
});

test('tags are ordered by their songs when the URL says so', async ({ page }) => {
	// Ambient has the most songs, and by name it comes first, so only the sort puts it last.
	await page.goto('/tags?type=genre&sort=trackCount&order=asc');
	await expect(titles(page)).toHaveCount(3);
	await expect(titles(page).last()).toHaveText('Ambient');
	await page.goto('/tags?type=genre&sort=trackCount&order=desc');
	await expect(titles(page).first()).toHaveText('Ambient');
});

test('choosing a sort puts it in the URL, and choosing it again flips the order', async ({
	page
}) => {
	await page.goto('/albums');
	await expect(titles(page)).toHaveText(['Hearth', 'Signal']);

	await page.getByRole('button', { name: 'Sort, by name ascending' }).click();
	await page.getByRole('menuitemradio', { name: 'Name' }).click();
	await expect(page).toHaveURL(/\?sort=name&order=desc$/);
	await expect(titles(page)).toHaveText(['Signal', 'Hearth']);

	await page.getByRole('button', { name: 'Sort, by name descending' }).click();
	await page.getByRole('menuitemradio', { name: 'Release date' }).click();
	await expect(page).toHaveURL(/\?sort=releaseDate&order=desc$/);
	await expect(
		page.getByRole('button', { name: 'Sort, by release date descending' })
	).toBeFocused();
});

test('a genre filter narrows the albums, and its chip takes it out again', async ({
	page,
	server
}) => {
	const { Folk } = server.ids.tags;
	await page.goto('/albums');
	await expect(titles(page)).toHaveText(['Hearth', 'Signal']);

	await page.getByRole('button', { name: 'Genre', exact: true }).click();
	await page.getByRole('checkbox', { name: /Folk/ }).check();
	await page.keyboard.press('Escape');
	await expect(page).toHaveURL(new RegExp(`tagAny=${Folk}`));
	await expect(titles(page)).toHaveText(['Hearth']);

	await page.getByRole('button', { name: 'Remove Folk' }).click();
	await expect(page).not.toHaveURL(/tagAny=/);
	await expect(titles(page)).toHaveText(['Hearth', 'Signal']);
});

test('a filter that leaves nothing says so, and Clear filters brings the list back', async ({
	page,
	server
}) => {
	const { Folk, Calm } = server.ids.tags;
	await page.goto(`/albums?tagAll=${Folk},${Calm}`);
	await expect(page.getByText('No albums match those tags.')).toBeVisible();

	await page.getByRole('button', { name: 'Clear filters' }).click();
	await expect(titles(page)).toHaveText(['Hearth', 'Signal']);
});

test('tags have a sort and a view, and no tag filters', async ({ page }) => {
	await page.goto('/tags?type=genre');
	await expect(page.getByRole('toolbar', { name: 'Sort and filter' })).toBeVisible();
	await expect(page.getByRole('button', { name: /^Sort, by name/ })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Genre', exact: true })).toHaveCount(0);
});

test('a card’s Play plays it from its first song, and the rest of the tile opens it', async ({
	page
}) => {
	await page.goto('/albums');
	const tile = page.getByRole('main').locator('.grid li', { hasText: 'Signal' });
	await tile.hover();
	await tile.getByRole('button', { name: 'Play Signal' }).click();
	await expect(page.getByRole('region', { name: 'Player' })).toContainText('Signal Part 1');
	await expect(page).toHaveURL(/\/albums$/);
	await expect(tile.getByRole('button', { name: /Actions for/ })).toHaveCount(0);

	await tile.getByRole('link', { name: /Signal/ }).click();
	await expect(page).toHaveURL(/\/albums\/\w+/);
});

test('a row has Play and ⋯, which a tile does not', async ({ page }) => {
	await page.goto('/albums');
	await page.getByRole('button', { name: 'List view' }).click();
	const row = page.getByRole('main').locator('.list li', { hasText: 'Signal' });
	await row.hover();
	await expect(row.getByRole('button', { name: 'Play Signal' })).toBeVisible();
	await expect(row.getByRole('button', { name: 'Actions for “Signal”' })).toBeVisible();
	await page.getByRole('button', { name: 'Grid view' }).click();
});

test('a song row’s artist and album are links that open their pages and do not play it', async ({
	page
}) => {
	await page.setViewportSize({ width: 1280, height: 700 });
	await page.goto('/songs');
	const row = page.locator('.track').filter({ hasText: 'Signal Part 1' });
	await row.getByRole('link', { name: 'Signal', exact: true }).click();
	await expect(page).toHaveURL(/\/albums\/\w+$/);
	await expect(page.getByRole('heading', { level: 1, name: 'Signal' })).toBeVisible();
	await expect(page.locator('.track.current')).toHaveCount(0);

	await page.goto('/songs');
	await row.getByRole('link').filter({ hasNotText: 'Signal' }).first().click();
	await expect(page).toHaveURL(/\/artists\/\w+$/);
	await expect(page.locator('.track.current')).toHaveCount(0);
});

test('an artist page’s album sections follow their Cards/List toggle', async ({ page, server }) => {
	await page.goto(`/artists/${server.ids.artists['Aurora Lane']}`);
	const albums = page.getByRole('region', { name: 'Albums' });
	await expect(albums.locator('.grid')).toBeVisible();

	await albums.getByRole('button', { name: 'List view' }).click();
	await expect(albums.locator('.list')).toBeVisible();
	await expect(albums.getByRole('button', { name: 'List view' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);

	await albums.getByRole('button', { name: 'Grid view' }).click();
	await expect(albums.locator('.grid')).toBeVisible();
});
