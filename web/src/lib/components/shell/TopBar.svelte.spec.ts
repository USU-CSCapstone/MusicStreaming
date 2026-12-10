import { page as view } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

vi.mock('$app/state', () => ({
	page: {
		route: { id: '/albums' },
		url: new URL('http://localhost/albums'),
		params: {},
		data: {
			me: { id: '1', username: 'sam', displayName: 'Sam', role: 'user' },
			library: null,
			tagTypes: []
		}
	}
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/paths', () => ({
	base: '',
	assets: '',
	asset: (file: string) => file,
	resolve: (path: string) => path,
	resolveRoute: (path: string) => path,
	match: async () => null
}));

const { default: TopBar } = await import('./TopBar.svelte');

it('holds Back, Forward, the search box and the account menu', async () => {
	render(TopBar);
	await expect.element(view.getByRole('banner')).toBeVisible();
	await expect.element(view.getByRole('button', { name: 'Back' })).toBeVisible();
	await expect.element(view.getByRole('button', { name: 'Forward' })).toBeVisible();
	await expect.element(view.getByRole('searchbox', { name: 'Search the library' })).toBeVisible();
	await expect
		.element(view.getByRole('button', { name: 'Account: Sam' }))
		.toHaveAttribute('aria-haspopup', 'menu');
});

it('has Forward disabled until there is somewhere forward to go', async () => {
	render(TopBar);
	await expect.element(view.getByRole('button', { name: 'Forward' })).toBeDisabled();
});

it('Back goes back and Forward goes forward', async () => {
	const start = location.href;
	history.pushState(null, '', '/elsewhere');
	render(TopBar);
	await view.getByRole('button', { name: 'Back' }).click();
	await expect.poll(() => location.href).toBe(start);
	await view.getByRole('button', { name: 'Forward' }).click();
	await expect.poll(() => location.pathname).toBe('/elsewhere');
});
