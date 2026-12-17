import { page } from 'vitest/browser';
import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Playlist } from '$lib/api/types';

vi.mock('$app/state', () => ({
	page: { data: { library: { id: '11' }, tagTypes: [] }, url: new URL('https://jewelcase.test/') }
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
		onChanged: () => () => {},
		changedSince: () => false,
		setStreaming: () => {}
	}
}));
vi.mock('$lib/api/client', async (original) => ({
	...(await original<typeof import('$lib/api/client')>()),
	listPlaylists: vi.fn(async () => ({ items: [], nextCursor: null, total: 0 }))
}));

const { listPlaylists } = await import('$lib/api/client');
const { pagedCollection } = await import('$lib/collections/load');
const { deleted } = await import('$lib/deletions.svelte');
const { default: CollectionPage } = await import('./CollectionPage.svelte');

const playlist = (id: string, title: string) =>
	({
		id,
		libraryId: '11',
		title,
		kind: 'user',
		trackCount: 3,
		image: null
	}) as unknown as Playlist;

const data = {
	lib: '11',
	since: 0,
	kind: 'playlist' as const,
	sort: { key: 'name', order: 'asc' as const },
	filter: { all: [], any: [] },
	query: { sort: 'name', order: 'asc' },
	first: {
		items: [playlist('1', 'Road Trip'), playlist('2', 'Study')],
		nextCursor: null,
		total: 2
	}
};

afterEach(() => deleted.clear());

it('titles the page for its kind and counts what it lists', async () => {
	render(CollectionPage, { data });
	await expect.element(page.getByRole('heading', { level: 1, name: 'Playlists' })).toBeVisible();
	await expect.element(page.getByText('2 playlists')).toBeVisible();
	await expect.element(page.getByRole('link', { name: /Road Trip/ })).toBeVisible();
});

it('names a tag collection by its type, one tag or more', async () => {
	render(CollectionPage, {
		data: {
			...data,
			kind: 'tag' as const,
			query: { type: 'genre' },
			first: { items: [], nextCursor: null, total: 1 }
		},
		title: 'Genres'
	});
	await expect.element(page.getByRole('heading', { level: 1, name: 'Genres' })).toBeVisible();
	await expect.element(page.getByText('1 genre', { exact: true })).toBeVisible();
});

it('drops a deleted playlist and its count at once, and restores both when Undo takes it back', async () => {
	render(CollectionPage, { data });
	deleted.add('1');
	await expect.element(page.getByRole('link', { name: /Road Trip/ })).not.toBeInTheDocument();
	await expect.element(page.getByText('1 playlist', { exact: true })).toBeVisible();
	await expect.element(page.getByRole('link', { name: /Study/ })).toBeVisible();

	deleted.delete('1');
	await expect.element(page.getByRole('link', { name: /Road Trip/ })).toBeVisible();
	await expect.element(page.getByText('2 playlists')).toBeVisible();
});

it('reads the pages after the first in the sort, filter and type the first was read in', async () => {
	const more = { ...data, query: { sort: 'modified', order: 'desc', type: 'genre', tagAny: '3' } };
	vi.mocked(listPlaylists).mockClear();
	const items = pagedCollection({ ...more, first: { ...data.first, nextCursor: 'c1' } });
	await items.more();
	expect(listPlaylists).toHaveBeenCalledWith(
		expect.anything(),
		'11',
		expect.objectContaining({ ...more.query, cursor: 'c1' })
	);
});
