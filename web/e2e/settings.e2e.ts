import type { Page } from '@playwright/test';
import { expect, go, test } from './test';

// The settings frame: the hub, the sidebar's settings navigation and the Appearance section.
// Desktop tests run at the configured 1440×900.

const html = (page: Page) => page.locator('html');

/** The alpha of the sidebar's background, 1 for a solid one. */
const sidebarAlpha = (page: Page) =>
	page.locator('div.sidebar.chrome').evaluate((el) => {
		const colour = getComputedStyle(el).backgroundColor;
		const alpha = /\/\s*([\d.]+%?)\s*\)$/.exec(colour)?.[1];
		if (alpha === undefined) return 1;
		return alpha.endsWith('%') ? parseFloat(alpha) / 100 : parseFloat(alpha);
	});

test('appearance sticks', async ({ page }) => {
	await page.goto('/settings/appearance');
	await page.getByRole('radio', { name: 'Dark' }).click();
	await page.getByRole('radio', { name: 'Rose' }).click();

	await expect(html(page)).toHaveAttribute('data-theme', 'dark');
	await expect(html(page)).toHaveAttribute('data-accent', 'rose');
	await expect(page.locator('meta[name="theme-color"]').first()).toHaveAttribute(
		'content',
		'#0a0a10'
	);

	await page.reload();
	await expect(html(page)).toHaveAttribute('data-theme', 'dark');
	await expect(html(page)).toHaveAttribute('data-accent', 'rose');
	await expect(page.getByRole('radio', { name: 'Dark' })).toBeChecked();
	await expect(page.getByRole('radio', { name: 'Rose' })).toBeChecked();
});

test('a forced theme is set before the app starts', async ({ page }) => {
	await page.addInitScript(() => localStorage.setItem('jewelcase.theme', '"light"'));
	// With the app's scripts blocked, only the page itself can have set it.
	await page.route('**/_app/**', (route) => route.abort());
	await page.goto('/albums');
	await expect(html(page)).toHaveAttribute('data-theme', 'light');
});

test('Reduce transparency makes the sidebar opaque', async ({ page }) => {
	await page.goto('/settings/appearance');
	await expect.poll(() => sidebarAlpha(page)).toBeLessThan(1);

	await page.getByRole('switch', { name: /Reduce transparency/ }).check();

	await expect.poll(() => sidebarAlpha(page)).toBe(1);
});

test('under settings the sidebar lists the sections, and goes back to the library', async ({
	page
}) => {
	await page.goto('/settings');
	const nav = page.getByRole('navigation', { name: 'Settings' });
	await expect(nav).toBeVisible();
	await expect(page.getByRole('navigation', { name: 'Library' })).toHaveCount(0);

	await nav.getByRole('link', { name: 'Appearance' }).click();
	await expect(page.getByRole('heading', { level: 1, name: 'Appearance' })).toBeVisible();
	await expect(nav.getByRole('link', { name: 'Appearance' })).toHaveAttribute(
		'aria-current',
		'page'
	);

	await nav.getByRole('link', { name: 'Back to library' }).click();
	await expect(page).toHaveURL(/\/$/);
	await expect(page.getByRole('navigation', { name: 'Library' })).toBeVisible();
});

test('Work offline from the avatar menu shows in the player', async ({ page }) => {
	await page.goto('/albums');
	const player = page.getByRole('region', { name: 'Player' }).getByRole('status');
	await page.getByRole('banner').getByRole('button', { name: 'Account: owner' }).click();
	await page.getByRole('menuitemcheckbox', { name: 'Work offline' }).click();
	await expect(player).toHaveText('Working offline');
	// Put back, as the choice is kept on the device.
	await page.getByRole('banner').getByRole('button', { name: 'Account: owner' }).click();
	await page.getByRole('menuitemcheckbox', { name: 'Work offline' }).click();
	await expect(page.getByText('Working offline')).toHaveCount(0);
});

test('every Log out asks before deleting what has not reached the server', async ({
	page,
	server
}) => {
	// Working offline, a like cannot reach the server, so one change is left unsent. The library
	// is on the device first, or its album page would have no songs to like.
	await page.goto('/settings/offline');
	await expect(page.getByRole('heading', { name: 'Libraries on this device' })).toBeVisible();
	await page.getByRole('switch', { name: 'Work offline' }).check();
	await go(page, `/albums/${server.ids.albums.Signal}`);
	await page.getByRole('button', { name: 'Like “Signal Part 1”' }).first().click();
	const question = page.getByText("1 play or change hasn't reached the server. Log out anyway?", {
		exact: true
	});
	const cancel = page.getByRole('button', { name: 'Cancel' });

	// The avatar menu: the question outlives the menu that asked it.
	await page.getByRole('banner').getByRole('button', { name: 'Account: owner' }).click();
	await page.getByRole('menuitem', { name: 'Log out' }).click();
	await expect(question).toBeVisible();
	await expect(page.getByRole('menu')).toHaveCount(0);
	await cancel.click();
	await expect(question).toHaveCount(0);

	// The settings sidebar's foot.
	await page.goto('/settings/profile');
	await page
		.getByRole('navigation', { name: 'Settings' })
		.getByRole('button', { name: 'Log out' })
		.click();
	await expect(question).toBeVisible();
	await cancel.click();
	await expect(question).toHaveCount(0);

	// Profile's own button, and then the answer: it deletes, and the login page follows.
	await page.getByRole('main').getByRole('button', { name: 'Log out' }).click();
	await expect(question).toBeVisible();
	await page.getByRole('button', { name: 'Log out anyway' }).click();
	// Offline, logging out waits up to 3 s on the server before it goes on.
	await expect(page).toHaveURL(/\/login$/, { timeout: 15_000 });
});

test('the old account address is gone', async ({ page }) => {
	await page.goto('/account');
	await expect(page.getByRole('heading', { level: 1, name: 'Not found' })).toBeVisible();
	await page.goto('/account/hidden');
	await expect(page.getByRole('heading', { level: 1, name: 'Not found' })).toBeVisible();
});

test.describe('on a phone', () => {
	test.use({ viewport: { width: 390, height: 844 } });

	test('the hub reaches every section', async ({ page }) => {
		await page.goto('/settings');
		await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
		const main = page.locator('main');
		for (const name of [
			'Profile',
			'Appearance',
			'Devices',
			'Offline and downloads',
			'Hidden songs',
			'Connections',
			'Libraries',
			'Accounts',
			'Invites',
			'Plugins',
			'Audit log'
		]) {
			await expect(main.getByRole('link', { name, exact: true })).toBeVisible();
		}

		await main.getByRole('link', { name: 'Appearance' }).click();
		await expect(page.getByRole('heading', { level: 1, name: 'Appearance' })).toBeVisible();
	});
});
