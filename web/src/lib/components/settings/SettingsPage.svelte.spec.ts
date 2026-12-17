import { page as view } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { createRawSnippet } from 'svelte';

vi.mock('$app/paths', () => ({
	base: '',
	assets: '',
	asset: (file: string) => file,
	resolve: (path: string) => path,
	resolveRoute: (path: string) => path,
	match: async () => null
}));

const { default: SettingsPage } = await import('./SettingsPage.svelte');

const children = createRawSnippet(() => ({ render: () => '<p>Body</p>' }));

it.each([
	[390, true],
	[1280, false]
])('at %ipx wide, leads back to the Settings hub: %s', async (width, shown) => {
	await view.viewport(width, 800);
	render(SettingsPage, { title: 'Profile', children });

	await expect.element(view.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible();
	const back = view.getByRole('link', { name: 'Settings' });
	if (shown) {
		await expect.element(back).toBeVisible();
		await expect.element(back).toHaveAttribute('href', '/settings');
	} else {
		await expect.element(back).not.toBeInTheDocument();
	}
});
