import { page as view } from 'vitest/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Playlist } from '$lib/api/types';
import type { Kind } from '$lib/catalog/kinds';

const listeners = new Set<(library: string, kinds: readonly Kind[]) => void>();
vi.mock('$lib/catalog/client.svelte', async () => {
	const { Changes } = await import('$lib/catalog/changes');
	const changes = new Changes();
	return {
		catalog: {
			onChanged: (listener: (library: string, kinds: readonly Kind[]) => void) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
			get changes() {
				return changes.count;
			},
			changedSince: (count: number, library: string, kinds: readonly Kind[]) =>
				changes.since(count, library, kinds),
			record: (library: string, kinds: readonly Kind[]) => changes.record(library, kinds)
		}
	};
});
vi.mock('$app/state', () => ({
	page: {
		route: { id: '/albums' },
		url: new URL('http://localhost/albums'),
		params: {},
		data: { me: null, library: { id: '1' }, tagTypes: [] }
	}
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/paths', () => ({
	base: '',
	assets: '',
	asset: (file: string) => file,
	resolve: (path: string, params?: { id: string }) => path.replace('[id]', params?.id ?? ''),
	resolveRoute: (path: string) => path,
	match: async () => null
}));

const rows = vi.hoisted(() => ({ playlists: [] as unknown[], failure: null as Error | null }));
vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	listPlaylists: async () => {
		if (rows.failure) throw rows.failure;
		return { items: rows.playlists, nextCursor: null, total: rows.playlists.length };
	}
}));

const { ApiError } = await import('$lib/api/root');
const { deleted } = await import('$lib/deletions.svelte');
const { page: current } = await import('$app/state');
const { RELOAD_MS } = await import('$lib/live.svelte');
const { shell } = await import('$lib/shell.svelte');
const { connectivity } = await import('$lib/connectivity.svelte');
const { catalog } = (await import('$lib/catalog/client.svelte')) as unknown as {
	catalog: { record: (library: string, kinds: readonly Kind[]) => void };
};
const { actionMenu } = await import('$lib/actions/menu.svelte');
const { default: SidebarPlaylists } = await import('./SidebarPlaylists.svelte');

const playlist = (id: string, title: string, kind = 'saved') =>
	({ id, libraryId: '1', kind, title, trackCount: 2, image: null }) as Playlist;

beforeEach(() => {
	rows.playlists = [playlist('l', 'Liked Songs', 'liked'), playlist('a', 'Road Trip')];
	rows.failure = null;
});

afterEach(() => {
	actionMenu.close();
	deleted.clear();
	current.route.id = '/albums';
	current.params = {};
	shell.setPlaylistsOpen(true);
	localStorage.clear();
});

it('lists the playlists, Liked Songs first, and a new one appears without a reload', async () => {
	render(SidebarPlaylists, { library: '1' });
	const links = view.getByRole('region', { name: 'Your playlists' }).getByRole('link');
	await expect.element(links.first()).toHaveAttribute('href', '/playlists/l');
	await expect.element(links.nth(1)).toHaveAccessibleName('Road Trip');

	rows.playlists = [...rows.playlists, playlist('b', 'Night Drive')];
	catalog.record('1', ['playlists']);
	listeners.forEach((listener) => listener('1', ['playlists']));

	await expect
		.element(view.getByRole('link', { name: 'Night Drive' }), { timeout: RELOAD_MS * 4 })
		.toHaveAttribute('href', '/playlists/b');
});

it('hidden playlists stay hidden', async () => {
	const first = render(SidebarPlaylists, { library: '1' });
	await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();

	await view.getByRole('button', { name: 'Hide playlists' }).click();
	expect(view.getByRole('link').elements()).toHaveLength(0);
	expect(localStorage.getItem('jewelcase.shell.playlists')).toBe('false');

	first.unmount();
	render(SidebarPlaylists, { library: '1' });
	await expect.element(view.getByRole('button', { name: 'Show playlists' })).toBeVisible();
	expect(view.getByRole('link').elements()).toHaveLength(0);

	await view.getByRole('button', { name: 'Show playlists' }).click();
	await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();
});

it('a hidden list leaves only its heading, so the rail ends below its buttons', async () => {
	render(SidebarPlaylists, { library: '1', rail: true });
	await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();
	const section = document.querySelector('section')!;
	expect(section.getBoundingClientRect().height).toBeGreaterThanOrEqual(160);

	await view.getByRole('button', { name: 'Hide playlists' }).click();
	const head = section.querySelector('.head')!;
	expect(section.getBoundingClientRect().height).toBe(head.getBoundingClientRect().height);
});

it('an unreadable list says so', async () => {
	rows.failure = new ApiError(503, 'not_on_device', 'not here');
	render(SidebarPlaylists, { library: '1' });

	await expect.element(view.getByText('Unavailable offline')).toBeVisible();
	await expect.element(view.getByRole('heading', { name: 'Your playlists' })).toBeVisible();
	await expect.element(view.getByRole('button', { name: 'New playlist' })).toBeVisible();
	expect(view.getByRole('link').elements()).toHaveLength(0);
});

it('a list that could not be read appears once the server can be reached', async () => {
	connectivity.lose();
	rows.failure = new ApiError(503, 'unavailable_offline', 'offline');
	render(SidebarPlaylists, { library: '1' });
	await expect.element(view.getByText('Unavailable offline')).toBeVisible();

	rows.failure = null;
	connectivity.reach();

	await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();
	expect(view.getByText('Unavailable offline').elements()).toHaveLength(0);
});

it('the rail keeps each playlist named', async () => {
	render(SidebarPlaylists, { library: '1', rail: true });

	await expect
		.element(view.getByRole('link', { name: 'Liked Songs' }))
		.toHaveAttribute('title', 'Liked Songs');
	expect(view.getByText('2 songs').elements()).toHaveLength(0);
});

it('New playlist opens the dialog to name it', async () => {
	render(SidebarPlaylists, { library: '1' });

	await view.getByRole('button', { name: 'New playlist' }).click();

	await expect.element(view.getByRole('dialog', { name: 'New playlist' })).toBeVisible();
});

it('a deleted playlist is not listed, and returns when it is no longer deleted', async () => {
	render(SidebarPlaylists, { library: '1' });
	await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();

	deleted.add('a');
	await expect.poll(() => view.getByRole('link', { name: 'Road Trip' }).elements()).toHaveLength(0);
	await expect.element(view.getByRole('link', { name: 'Liked Songs' })).toBeVisible();

	deleted.delete('a');
	await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();
});

it('the current playlist is the page', async () => {
	current.route.id = '/playlists/[id]';
	current.params = { id: 'a' };
	render(SidebarPlaylists, { library: '1' });

	await expect
		.element(view.getByRole('link', { name: 'Road Trip' }))
		.toHaveAttribute('aria-current', 'page');
	await expect
		.element(view.getByRole('link', { name: 'Liked Songs' }))
		.not.toHaveAttribute('aria-current');
});

it('opens a playlist’s menu on a right-click', async () => {
	render(SidebarPlaylists, { library: '1' });
	await view.getByRole('link', { name: 'Road Trip' }).click({ button: 'right' });

	const target = actionMenu.current?.target;
	expect(target?.kind === 'card' && target.card.title).toBe('Road Trip');
});
