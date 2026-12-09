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
