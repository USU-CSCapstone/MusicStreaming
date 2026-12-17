import type { Page } from '@playwright/test';
import { expect, test } from './test';

// The library has two albums, Signal and Hearth, and three genres.

/** The titles of the cards or rows the collection lists, in order. */
const titles = (page: Page) => page.getByRole('main').locator('.grid .title, .table .title');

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
	await expect(page.locator('.table')).toBeVisible();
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

test('a genre filter narrows the albums from the Filter button, and clears from the column it shows', async ({
	page,
	server
}) => {
	const { Folk } = server.ids.tags;
	await page.goto('/albums');
	await expect(titles(page)).toHaveText(['Hearth', 'Signal']);

	await page.getByRole('button', { name: 'Filter', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Genre' }).click();
	await page.getByRole('checkbox', { name: /Folk/ }).check();
	await page.keyboard.press('Escape');
	await expect(page).toHaveURL(new RegExp(`tagAny=${Folk}`));
	await expect(titles(page)).toHaveText(['Hearth']);

	// The list shows the filter on its Genre column, though the column was never chosen.
	await page.getByRole('button', { name: 'List view' }).click();
	await page.getByRole('button', { name: 'Filter by genre, 1 chosen' }).click();
	await page.getByRole('button', { name: 'Clear', exact: true }).click();
	await page.keyboard.press('Escape');
	await expect(page).not.toHaveURL(/tagAny=/);
	await expect(titles(page)).toHaveText(['Hearth', 'Signal']);
	await expect(page.getByRole('button', { name: /^Filter by genre/ })).toHaveCount(0);
});

test('a filter that leaves nothing says so, and a type’s tags clear from the Filter button', async ({
	page,
	server
}) => {
	const { Folk, Calm } = server.ids.tags;
	await page.goto(`/albums?tagAll=${Folk},${Calm}`);
	await expect(page.getByText('No albums match those tags.')).toBeVisible();

	await page.getByRole('button', { name: /^Filter/ }).click();
	await page.getByRole('menuitem', { name: 'Genre' }).click();
	await page.getByRole('button', { name: 'Clear', exact: true }).click();
	await page.keyboard.press('Escape');
	// Folk is a genre, which that picker cleared; Calm is a mood, which is left.
	await expect(titles(page)).toHaveText(['Signal']);
});

test('the list of albums is a table: its headings sort, and its chooser adds the genre column', async ({
	page
}) => {
	await page.goto('/albums');
	await page.getByRole('button', { name: 'List view' }).click();
	const head = page.getByRole('group', { name: 'Columns' });
	await expect(head.getByRole('button', { name: 'Name, sorted ascending' })).toBeVisible();

	await head.getByRole('button', { name: 'Release date', exact: true }).click();
	await expect(page).toHaveURL(/\?sort=releaseDate&order=desc$/);
	await expect(head.getByRole('button', { name: 'Release date, sorted descending' })).toBeVisible();

	await head.getByRole('button', { name: 'Columns', exact: true }).click();
	await page.getByRole('menuitemcheckbox', { name: 'Genre' }).click();
	await page.keyboard.press('Escape');
	await expect(head.getByText('Genre', { exact: true })).toBeVisible();
	await expect(page.getByRole('link', { name: /Hearth/ })).toContainText('Folk');
});

test('a narrow list has one button for the sorts and the filters, and the artists keep theirs', async ({
	page
}) => {
	await page.goto('/albums');
	await page.getByRole('button', { name: 'List view' }).click();
	await page.setViewportSize({ width: 390, height: 800 });
	await expect(page.getByRole('group', { name: 'Columns' })).toBeHidden();
	await expect(page.getByRole('button', { name: 'Sort and filter', exact: true })).toBeVisible();

	await page.setViewportSize({ width: 1280, height: 800 });
	await page.goto('/artists');
	await page.getByRole('button', { name: 'List view' }).click();
	await expect(page.getByRole('group', { name: 'Columns' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Filter', exact: true })).toBeVisible();
});

test('tags have a sort and a view, and no tag filters', async ({ page }) => {
	await page.goto('/tags?type=genre');
	await expect(page.getByRole('toolbar', { name: 'Sort and filter' })).toBeVisible();
	await expect(page.getByRole('button', { name: /^Sort, by name/ })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Genre', exact: true })).toHaveCount(0);
	await expect(page.getByRole('button', { name: /^Filter/ })).toHaveCount(0);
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
	const row = page.getByRole('main').locator('.table li', { hasText: 'Signal' });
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
