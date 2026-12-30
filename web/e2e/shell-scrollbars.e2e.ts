import { expect, settle, test } from './test';

// Headless Chromium hides scrollbars by default; these keep them, as Chrome on Windows or Linux
// draws them, so that what a scrollbar takes from the shell shows.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

test('the rail keeps its whole width where the sidebar scrolls', async ({ page, server }) => {
	await page.setViewportSize({ width: 1280, height: 720 });
	await page.addInitScript(() => {
		localStorage.setItem('jewelcase.shell.sidebar', '56');
		localStorage.setItem('jewelcase.shell.art', '340');
	});
	await page.goto(`/albums/${server.ids.albums.Signal}`);
	await page.locator('main').getByRole('button', { name: 'Play', exact: true }).click();
	await expect(
		page.getByRole('region', { name: 'Player' }).getByRole('link', { name: 'Open album' })
	).toBeVisible();
	await settle(page);

	const nav = page.getByRole('navigation', { name: 'Library' });
	const taken = await nav.evaluate((el) => ({
		scrolls: el.scrollHeight > el.clientHeight,
		width: el.offsetWidth - el.clientWidth - 2 * el.clientLeft
	}));
	expect(taken.scrolls, 'the sidebar is short enough to scroll').toBe(true);
	expect(taken.width).toBe(0);
});
