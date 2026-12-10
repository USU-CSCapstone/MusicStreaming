import { page } from 'vitest/browser';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { AlbumSummary, Playlist, Tag } from '$lib/api/types';

const fake = vi.hoisted(() => ({
	albums: [] as unknown[],
	playlists: [] as unknown[],
	tags: [] as unknown[],
	changed: null as ((library: string, kinds: string[]) => void) | null
}));

vi.mock('$app/state', () => ({
	page: {
		data: {
			library: { id: '11', name: 'Music', trackCount: 1284 },
			tagTypes: [{ key: 'genre', name: 'Genre' }],
			me: { id: '7', displayName: 'Sam' }
		},
		route: { id: '/' },
		url: new URL('https://jewelcase.test/')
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
vi.mock('$lib/catalog/client.svelte', () => ({
	catalog: {
		libraries: {},
		changes: 0,
		onChanged: (listen: (library: string, kinds: string[]) => void) => {
			fake.changed = listen;
			return () => {};
		},
		changedSince: () => false,
		setStreaming: () => {}
	}
}));
vi.mock('$lib/queue/client.svelte', () => ({ queue: { kept: [] } }));
vi.mock('$lib/player.svelte', () => ({ player: { restore: async () => null } }));
vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	listAlbums: async () => ({ items: fake.albums, nextCursor: null, total: fake.albums.length }),
	listPlaylists: async () => ({ items: fake.playlists, nextCursor: null, total: 0 }),
	listTags: async () => ({ items: fake.tags, nextCursor: null, total: 0 })
}));

const { default: Home } = await import('./+page.svelte');
const { deleted } = await import('$lib/deletions.svelte');

const album = (id: string, title: string) =>
	({
		id,
		title,
		trackCount: 2,
		artists: [{ id: '21', name: 'Aurora Lane' }],
		releaseDate: null,
		image: null
	}) as unknown as AlbumSummary;
const playlist = (title: string) =>
	({ id: title, kind: 'saved', title, trackCount: 3, image: null }) as unknown as Playlist;
const tag = (name: string) => ({ id: name, name, trackCount: 5 }) as unknown as Tag;

/** The data Home's load gives the page, with the layout's left out. */
const data = (changes: { albums?: AlbumSummary[]; playlists?: Playlist[]; tags?: Tag[] } = {}) =>
	({
		lib: '11',
		since: 0,
		tagType: 'genre',
		albums: [],
		playlists: [],
		tags: [],
		...changes
	}) as never;

beforeEach(() => {
	fake.albums = [];
	fake.playlists = [];
	fake.tags = [];
	fake.changed = null;
	deleted.clear();
});

it('greets with the library’s name and song count, and lists the newest album first', async () => {
	render(Home, { data: data({ albums: [album('2', 'Newest'), album('1', 'Older')] }) });
	await expect.element(page.getByRole('heading', { level: 1 })).toHaveTextContent(/^Good /);
	await expect.element(page.getByText('Music · 1,284 songs')).toBeVisible();
	const shelf = page.getByRole('region', { name: 'Recently added' });
	await expect.element(shelf.getByRole('listitem').first()).toHaveTextContent('Newest');
	await expect
		.element(shelf.getByRole('link', { name: 'Show all' }))
		.toHaveAttribute('href', '/albums?sort=dateAdded&order=desc');
});

it('shows recent playlists as quick tiles and the first tag type’s tags as a shelf', async () => {
	render(Home, {
		data: data({
			albums: [album('1', 'Signal')],
			playlists: [playlist('Road Trip'), playlist('Late Night')],
			tags: [tag('Ambient')]
		})
	});
	const quick = page.getByRole('list', { name: 'Recent playlists' });
	expect(quick.getByRole('link').elements()).toHaveLength(2);
	await expect.element(quick.getByRole('link').first()).toHaveTextContent('Road Trip');
	const browse = page.getByRole('region', { name: 'Browse by genre' });
	await expect.element(browse).toHaveTextContent('Ambient');
	await expect
		.element(browse.getByRole('link', { name: 'Show all' }))
		.toHaveAttribute('href', '/tags?type=genre');
});

it('says No albums yet once, in place of empty shelves', async () => {
	render(Home, { data: data() });
	await expect.element(page.getByText(/No albums yet/)).toBeVisible();
	expect(page.getByText(/No albums yet/).elements()).toHaveLength(1);
	expect(page.getByRole('region').elements()).toHaveLength(0);
	expect(page.getByRole('list', { name: 'Recent playlists' }).elements()).toHaveLength(0);
});

it('shows an album a scan adds, in place', async () => {
	render(Home, { data: data({ albums: [album('1', 'Older')] }) });
	await expect.element(page.getByText('Older')).toBeVisible();
	await vi.waitFor(() => expect(fake.changed).not.toBeNull());

	fake.albums = [album('2', 'Fresh'), album('1', 'Older')];
	fake.changed!('11', ['albums']);
	await expect
		.element(page.getByRole('region', { name: 'Recently added' }).getByRole('listitem').first(), {
			timeout: 5000
		})
		.toHaveTextContent('Fresh');
});

it('reorders the quick tiles and the tag shelf when playlists or tags change, in place', async () => {
	render(Home, {
		data: data({
			playlists: [playlist('Road Trip'), playlist('Late Night')],
			tags: [tag('Ambient')]
		})
	});
	const quick = page.getByRole('list', { name: 'Recent playlists' });
	await expect.element(quick.getByRole('link').first()).toHaveTextContent('Road Trip');
	await vi.waitFor(() => expect(fake.changed).not.toBeNull());

	fake.playlists = [playlist('Late Night'), playlist('Road Trip')];
	fake.changed!('11', ['playlists']);
	await expect
		.element(quick.getByRole('link').first(), { timeout: 5000 })
		.toHaveTextContent('Late Night');

	fake.tags = [tag('Jazz')];
	fake.changed!('11', ['tags']);
	await expect
		.element(page.getByRole('region', { name: 'Browse by genre' }), { timeout: 5000 })
		.toHaveTextContent('Jazz');
});

it('leaves out a playlist deleted here while its Undo is on offer', async () => {
	render(Home, { data: data({ playlists: [playlist('Road Trip'), playlist('Late Night')] }) });
	const quick = page.getByRole('list', { name: 'Recent playlists' });
	await expect.element(quick.getByRole('link').first()).toHaveTextContent('Road Trip');

	deleted.add('Road Trip');
	await expect.element(quick.getByRole('link').first()).toHaveTextContent('Late Night');
	expect(quick.getByRole('link').elements()).toHaveLength(1);
});
