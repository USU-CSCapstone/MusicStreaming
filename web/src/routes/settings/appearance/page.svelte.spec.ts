import { page } from 'vitest/browser';
import { afterEach, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { prefs } from '$lib/prefs.svelte';
import Page from './+page.svelte';

afterEach(() => {
	prefs.theme = 'system';
	prefs.accent = 'violet';
	prefs.ambient = true;
	prefs.reduceTransparency = false;
});

it('chooses the theme and the accent', async () => {
	render(Page);
	await expect.element(page.getByRole('radio', { name: 'System' })).toBeChecked();

	await page.getByRole('radio', { name: 'Light' }).click();
	await page.getByRole('radio', { name: 'Rose' }).click();

	expect([prefs.theme, prefs.accent]).toEqual(['light', 'rose']);
	await expect.element(page.getByRole('radio', { name: 'Light' })).toBeChecked();
});

it('switches the artwork colour and reduced transparency', async () => {
	render(Page);
	const ambient = page.getByRole('switch', { name: /Colour from the artwork/ });
	const transparency = page.getByRole('switch', { name: /Reduce transparency/ });
	await expect.element(ambient).toBeChecked();
	await expect.element(transparency).not.toBeChecked();

	await ambient.click();
	await transparency.click();

	expect([prefs.ambient, prefs.reduceTransparency]).toEqual([false, true]);
});
