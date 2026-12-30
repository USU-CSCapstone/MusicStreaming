import type { Page } from '@playwright/test';
import { expect, fromDevice, go, onDevice, test } from './test';

// Recent searches are kept, offered, removed and cleared the same way with Work offline on as off:
// each is a change the device makes at once and the server hears of when the device is online
// again (`requirements/search.md` §6, `requirements/offline.md` §6).

/** Searches for `query` in the search box and submits it, which keeps it, then empties the box. */
async function search(page: Page, query: string) {
	const box = page.getByRole('searchbox', { name: 'Search the library' });
	await box.fill('');
	await box.pressSequentially(query);
	await expect(page).toHaveURL(new RegExp(`/search\\?q=${query}$`));
	await box.press('Enter');
	await box.fill('');
}

/** The top bar's search box, which offers the recent searches while it is focused and empty. */
const searchBox = (page: Page) => page.getByRole('searchbox', { name: 'Search the library' });

/** Focuses the search box, empty, so it offers the recent searches. */
async function offerRecent(page: Page) {
	await searchBox(page).fill('');
	await searchBox(page).focus();
}

test('searches kept, removed and cleared offline reach the server once back online', async ({
	page,
	server
}) => {
	const { library } = server.ids;
	const onServer = async () =>
		((await server.api(`/libraries/${library}/recent-searches`)).items as { query: string }[]).map(
			(s) => s.query
		);
	const recent = page.getByRole('region', { name: 'Recent searches' });
	const offered = recent.locator('.query');

	await page.goto('/search');
	await expect.poll(() => onDevice(page, library), { timeout: 30_000 }).toBe(true);
	await search(page, 'signal');
	await expect.poll(onServer).toEqual(['signal']);

	await go(page, '/settings/offline');
	await expect(page.getByRole('heading', { name: 'Libraries on this device' })).toBeVisible();
	await page.getByRole('switch', { name: 'Work offline' }).check();
	// Counted from here: an online read begun before may still ask the server. Neither the recent
	// searches nor a search is asked of it.
	const requests: string[] = [];
	page.context().on('request', (request) => {
		if (/\/(recent-searches|search)\b/.test(new URL(request.url()).pathname)) {
			requests.push(request.url());
		}
	});
	await go(page, '/search');
	await expect(page).toHaveURL(/\/search$/);

	// Kept and offered at once, newest first, with the one kept online.
	for (const query of ['remix', 'bonus', 'aurora']) await search(page, query);
	await offerRecent(page);
	await expect(offered).toHaveText(['aurora', 'bonus', 'remix', 'signal']);

	// One kept offline and the one kept online are removed.
	for (const query of ['bonus', 'signal']) {
		await recent.getByRole('button', { name: `Remove “${query}” from recent searches` }).click();
	}
	await expect(offered).toHaveText(['aurora', 'remix']);

	// The device answers the search, and opening what it found keeps the search there. The
	// device has let the removed ones go: what it offers after is read from it.
	await searchBox(page).pressSequentially('hearth');
	const top = page.getByRole('region', { name: 'Top result' });
	await expect(top.getByText('Album', { exact: true })).toBeVisible();
	await top.getByRole('link', { name: 'Hearth' }).first().click();
	await expect(page).toHaveURL(new RegExp(`/albums/${server.ids.albums.Hearth}$`));
	await offerRecent(page);
	await expect(offered).toHaveText(['hearth', 'aurora', 'remix']);
	await page.keyboard.press('Escape');

	// Nothing went to the server, which still has what it had.
	expect(requests).toEqual([]);
	expect(await onServer()).toEqual(['signal']);

	await go(page, '/settings/offline');
	await page.getByRole('switch', { name: 'Work offline' }).uncheck();
	await expect.poll(onServer, { timeout: 30_000 }).toEqual(['hearth', 'aurora', 'remix']);
	// The server keeps each at the time it heard of it, the device at the time it was made, so the
	// two list them in one order only once the account feed has brought the server's rows. Until
	// the device holds those, going offline would leave it with some of each.
	const kept = (answer: { items: unknown[] }) => answer.items;
	await expect
		.poll(async () => kept(await fromDevice(page, library, 'listRecentSearches')))
		.toEqual(kept(await server.api(`/libraries/${library}/recent-searches`)));

	// Cleared offline, they are gone at once, and from the server once back online.
	await page.getByRole('switch', { name: 'Work offline' }).check();
	await offerRecent(page);
	await expect(offered).toHaveText(['hearth', 'aurora', 'remix']);
	await recent.getByRole('button', { name: 'Clear all' }).click();
	await expect(recent).toHaveCount(0);
	await page.keyboard.press('Escape');
	await go(page, '/search');
	await expect(page).toHaveURL(/\/search$/);
	await search(page, 'mix');
	await offerRecent(page);
	await expect(offered).toHaveText(['mix']);
	await page.keyboard.press('Escape');
	expect(await onServer()).toEqual(['hearth', 'aurora', 'remix']);
	await go(page, '/settings/offline');
	await page.getByRole('switch', { name: 'Work offline' }).uncheck();
	await expect.poll(onServer, { timeout: 30_000 }).toEqual(['mix']);
});
