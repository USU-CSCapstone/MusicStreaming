import { page as view } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

const state = vi.hoisted(() => ({
	page: {
		route: { id: '/albums' },
		url: new URL('http://localhost/albums'),
		params: {},
		data: { me: null as unknown, library: null as unknown, tagTypes: [{ key: 'genre' }] }
	}
}));
vi.mock('$app/state', () => state);
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/paths', () => ({
	base: '',
	assets: '',
	asset: (file: string) => file,
	resolve: (path: string) => path,
	resolveRoute: (path: string) => path,
	match: async () => null
}));
vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	listPlaylists: async () => ({
		items: [
			{ id: 'l', libraryId: '1', kind: 'liked', title: 'Liked Songs', trackCount: 1, image: null }
		],
		nextCursor: null,
		total: 1
	})
}));

const { default: Sidebar } = await import('./Sidebar.svelte');

it('keeps the administration links out of the library’s nav', async () => {
	state.page.data.me = { id: '1', username: 'sam', displayName: 'Sam', role: 'owner' };
	render(Sidebar);
	await expect.element(view.getByRole('link', { name: 'Albums' })).toBeVisible();
	for (const name of ['Libraries', 'Accounts', 'Invites', 'Audit log', 'Plugins']) {
		expect(view.getByRole('link', { name }).elements()).toHaveLength(0);
	}
});

it('the rail’s links are named', async () => {
	state.page.data.me = { id: '1', username: 'sam', displayName: 'Sam', role: 'owner' };
	state.page.data.library = { id: '1', name: 'Music', trackCount: 3, scanning: false };
	render(Sidebar, { rail: true });

	await expect.element(view.getByRole('link', { name: 'Liked Songs' })).toBeVisible();
	const names = view
		.getByRole('link')
		.elements()
		.map((el) => el.getAttribute('title') ?? el.textContent);
	expect(names).toEqual([
		'Home',
		'Albums',
		'Artists',
		'Songs',
		'Playlists',
		'Genres',
		'Liked Songs'
	]);
	for (const name of names) {
		await expect.element(view.getByRole('link', { name, exact: true })).toBeVisible();
	}
	state.page.data.library = null;
});

it('starts with Home, and carries no library footer', async () => {
	state.page.data.me = null;
	state.page.data.library = { id: '1', name: 'Music', trackCount: 3, scanning: false };
	state.page.route.id = '/';
	render(Sidebar);

	await expect.element(view.getByRole('link', { name: 'Liked Songs' })).toBeVisible();
	const first = view.getByRole('link').first();
	await expect.element(first).toHaveTextContent('Home');
	await expect.element(first).toHaveAttribute('aria-current', 'page');
	expect(view.getByText('3 songs').elements()).toHaveLength(0);
	state.page.data.library = null;
	state.page.route.id = '/albums';
});

it('under the settings the sidebar lists their sections in place of the library’s', async () => {
	state.page.data.me = { id: '1', username: 'sam', displayName: 'Sam', role: 'admin' };
	state.page.route.id = '/settings/appearance';
	render(Sidebar);

	await expect.element(view.getByRole('navigation', { name: 'Settings' })).toBeVisible();
	expect(view.getByRole('navigation', { name: 'Library' }).elements()).toHaveLength(0);
	await expect.element(view.getByRole('link', { name: 'Back to library' })).toBeVisible();
	state.page.route.id = '/albums';
});
