import { page as view } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../app.css';

vi.mock('$app/state', () => ({
	navigating: { to: null },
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

it('holds the search box and the account menu, and leaves Back and Forward to the browser', async () => {
	render(TopBar);
	await expect.element(view.getByRole('banner')).toBeVisible();
	await expect.element(view.getByRole('searchbox', { name: 'Search the library' })).toBeVisible();
	await expect
		.element(view.getByRole('button', { name: 'Account: Sam' }))
		.toHaveAttribute('aria-haspopup', 'menu');
	expect(view.getByRole('button', { name: /^(Back|Forward)$/ }).elements()).toHaveLength(0);
});
