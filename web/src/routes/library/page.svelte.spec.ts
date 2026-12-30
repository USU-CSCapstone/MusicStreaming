import { page as view } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

vi.mock('$app/state', () => ({
	page: {
		route: { id: '/library' },
		url: new URL('http://localhost/library'),
		params: {},
		data: { tagTypes: [{ key: 'genre', name: 'Genre' }] }
	}
}));
vi.mock('$app/paths', () => ({
	base: '',
	assets: '',
	asset: (file: string) => file,
	resolve: (path: string) => path,
	resolveRoute: (path: string) => path,
	match: async () => null
}));

const { default: Page } = await import('./+page.svelte');

it('lists the sidebar’s destinations but Home, the tag types included', async () => {
	render(Page);
	await expect.element(view.getByRole('heading', { name: 'Library', level: 1 })).toBeVisible();
	const names = view
		.getByRole('link')
		.elements()
		.map((el) => el.textContent?.trim());
	expect(names).toEqual(['Albums', 'Artists', 'Songs', 'Playlists', 'Genres']);
});
