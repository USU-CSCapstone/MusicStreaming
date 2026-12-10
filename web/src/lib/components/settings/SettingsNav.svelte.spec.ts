import { page as view } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

const state = vi.hoisted(() => ({
	page: {
		route: { id: '/settings/appearance' },
		url: new URL('http://localhost/settings/appearance'),
		params: {},
		data: { me: { role: 'owner' } as { role: string } | null }
	}
}));
vi.mock('$app/state', () => state);
vi.mock('$app/paths', () => ({
	base: '',
	assets: '',
	asset: (file: string) => file,
	resolve: (path: string) => path,
	resolveRoute: (path: string) => path,
	match: async () => null
}));

const { default: SettingsNav } = await import('./SettingsNav.svelte');

it('names its groups and marks the section on screen', async () => {
	state.page.data.me = { role: 'owner' };
	render(SettingsNav);

	await expect.element(view.getByRole('navigation', { name: 'Settings' })).toBeVisible();
	await expect.element(view.getByRole('heading', { name: 'You' })).toBeVisible();
	await expect.element(view.getByRole('heading', { name: 'Server administration' })).toBeVisible();
	await expect
		.element(view.getByRole('link', { name: 'Appearance' }))
		.toHaveAttribute('aria-current', 'page');
	await expect
		.element(view.getByRole('link', { name: 'Audit log' }))
		.not.toHaveAttribute('aria-current');
	await expect
		.element(view.getByRole('link', { name: 'Back to library' }))
		.toHaveAttribute('href', '/albums');
});

it('shows a user no administration group', async () => {
	state.page.data.me = { role: 'user' };
	render(SettingsNav);

	await expect.element(view.getByRole('link', { name: 'Appearance' })).toBeVisible();
	expect(view.getByRole('heading', { name: 'Server administration' }).elements()).toHaveLength(0);
	expect(view.getByRole('link', { name: 'Libraries' }).elements()).toHaveLength(0);
});

it('as the rail keeps every link named', async () => {
	state.page.data.me = { role: 'owner' };
	render(SettingsNav, { rail: true });

	for (const name of ['Back to library', 'Profile', 'Hidden songs', 'Audit log']) {
		await expect.element(view.getByRole('link', { name, exact: true })).toBeVisible();
	}
});
