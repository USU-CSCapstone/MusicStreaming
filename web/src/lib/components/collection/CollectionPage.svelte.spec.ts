import { page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { AlbumSummary, Playlist } from '$lib/api/types';

vi.mock('$app/state', () => ({
	page: {
		data: { library: { id: '11' }, tagTypes: [{ key: 'genre', tagCount: 1 }] },
		url: new URL('https://jewelcase.test/')
	}
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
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

const { goto } = await import('$app/navigation');
const { prefs } = await import('$lib/prefs.svelte');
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

const album = {
	id: '31',
	title: 'Signal',
	artists: [{ id: '21', name: 'Aurora Lane' }],
	releaseDate: '2023-05-01',
	durationUs: 2_000_000,
	trackCount: 1,
	image: null,
	tags: { genre: [{ id: '30', name: 'Rock' }] }
} as unknown as AlbumSummary;

const albums = {
	...data,
	kind: 'album' as const,
	first: { items: [], nextCursor: null, total: 0 }
};

afterEach(() => {
	deleted.clear();
	prefs.setView('playlist', 'grid');
});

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

it('sorts by what the menu chooses, flipping the sort it is in', async () => {
	vi.mocked(goto).mockClear();
	render(CollectionPage, { data });
	await page.getByRole('button', { name: 'Sort, by name ascending' }).click();
	await page.getByRole('menuitemradio', { name: 'Name' }).click();
	expect(vi.mocked(goto).mock.calls[0][0]).toEqual(
		new URL('https://jewelcase.test/?sort=name&order=desc')
	);
});

it('has no tag filters on a kind that is not filtered, and a Filter button on one that is', async () => {
	const view = render(CollectionPage, { data });
	await expect.element(page.getByRole('toolbar', { name: 'Sort and filter' })).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Filter' })).not.toBeInTheDocument();

	await view.rerender({ data: albums });
	await page.getByRole('button', { name: 'Filter', exact: true }).click();
	await expect.element(page.getByRole('menuitem', { name: 'Genre' })).toBeVisible();
});

it('lists each kind in the view chosen for it', async () => {
	prefs.setView('playlist', 'list');
	const view = render(CollectionPage, { data });
	const listed = page.getByRole('button', { name: 'List view' });
	await expect.element(listed).toHaveAttribute('aria-pressed', 'true');
	expect(view.container.querySelector('.table')).not.toBeNull();

	await view.rerender({ data: albums });
	await expect.element(listed).toHaveAttribute('aria-pressed', 'false');
});

describe('CollectionPage.svelte table', () => {
	const head = page.getByRole('group', { name: 'Columns' });
	const columns = page.getByRole('button', { name: 'Columns', exact: true });

	beforeEach(async () => {
		await page.viewport(1280, 800);
		prefs.setView('album', 'list');
		prefs.setColumns('collection:album', ['artist']);
		vi.mocked(goto).mockClear();
	});

	afterEach(() => prefs.setView('album', 'grid'));

	const withAlbum = (more = {}) => ({
		data: {
			...albums,
			first: { items: [album], nextCursor: null, total: 1 },
			...more
		}
	});

	it('heads the name and the chosen columns with sorts, and lays each row out in them', async () => {
		render(CollectionPage, withAlbum());

		await expect
			.element(head.getByRole('button', { name: 'Name, sorted ascending' }))
			.toBeVisible();
		await expect.element(head.getByRole('button', { name: 'Artist', exact: true })).toBeVisible();
		await expect
			.element(head.getByRole('button', { name: 'Release date', exact: true }))
			.not.toBeInTheDocument();
		await expect.element(page.getByText('Aurora Lane', { exact: true })).toBeVisible();
		// No Sort and filter button where the headings do that.
		await expect
			.element(page.getByRole('button', { name: 'Sort and filter', exact: true }))
			.not.toBeInTheDocument();
	});

	it("leaves out of a row's second line what its columns show, and shows it again without them", async () => {
		prefs.setColumns('collection:album', ['artist', 'releaseDate']);
		const view = render(CollectionPage, withAlbum());
		expect(view.container.querySelectorAll('.subtitle.beside')[0]?.textContent).toBe('');

		prefs.setColumns('collection:album', ['releaseDate']);
		await expect
			.poll(() => view.container.querySelector('.subtitle.beside')?.textContent)
			.toBe('Aurora Lane');
	});

	it("opens a Filter button's menu on the tag types, not a separator, and clears the filters from it", async () => {
		render(CollectionPage, {
			data: { ...albums, filter: { all: ['30'], any: [] }, query: { tagAll: '30' } }
		});
		prefs.setView('album', 'grid');
		await page.getByRole('button', { name: 'Filter, filtered' }).click();

		await expect.element(page.getByRole('menuitem', { name: 'Genre' })).toBeVisible();
		expect(document.querySelector('[role="menu"] > hr:first-child')).toBeNull();
		await page.getByRole('menuitem', { name: 'Clear filters' }).click();

		expect(vi.mocked(goto).mock.calls[0][0]).toEqual(new URL('https://jewelcase.test/'));
	});

	it('clears every tag filter in one step, from the note of a list it leaves empty and from the menu', async () => {
		const filtered = { filter: { all: ['30', '31'], any: [] } };
		render(CollectionPage, { data: { ...albums, ...filtered, query: { tagAll: '30,31' } } });
		await expect.element(page.getByText('No albums match those tags.')).toBeVisible();

		await page.getByRole('button', { name: 'Clear filters', exact: true }).click();

		expect(vi.mocked(goto).mock.calls[0][0]).toEqual(new URL('https://jewelcase.test/'));
	});

	it('sorts from a heading, starting each in the order its sort gives', async () => {
		render(CollectionPage, withAlbum());
		await columns.click();
		await page.getByRole('menuitemcheckbox', { name: 'Release date' }).click();
		await userEvent.keyboard('{Escape}');

		await head.getByRole('button', { name: 'Release date', exact: true }).click();

		expect(vi.mocked(goto).mock.calls[0][0]).toEqual(
			new URL('https://jewelcase.test/?sort=releaseDate&order=desc')
		);
	});

	it('keeps the column of the sort shown, and says why in the chooser', async () => {
		render(CollectionPage, withAlbum({ sort: { key: 'duration', order: 'asc' } }));

		await expect
			.element(head.getByRole('button', { name: 'Duration, sorted ascending' }))
			.toBeVisible();
		await columns.click();
		const duration = page.getByRole('menuitemcheckbox', { name: 'Duration' });
		await expect.element(duration).toHaveAttribute('aria-disabled', 'true');
		await expect.element(duration).toHaveTextContent('Sorted');
		expect(prefs.columnsOf('collection:album')).toEqual(['artist']);
	});

	it("offers a column for each tag type of albums, which carry tags, and shows an album's", async () => {
		render(CollectionPage, withAlbum());
		await columns.click();
		await page.getByRole('menuitemcheckbox', { name: 'Genre' }).click();
		await userEvent.keyboard('{Escape}');

		await expect.element(head.getByText('Genre', { exact: true })).toBeVisible();
		await expect.element(page.getByRole('link', { name: /Signal/ })).toHaveTextContent('Rock');
		expect(prefs.columnsOf('collection:album')).toEqual(['artist', 'tag:genre']);
	});

	it('offers no tag column for artists, which carry none, but a Filter button', async () => {
		prefs.setView('artist', 'list');
		render(CollectionPage, {
			data: { ...albums, kind: 'artist' as const, query: {}, first: albums.first }
		});
		await columns.click();

		await expect
			.element(page.getByRole('menuitemcheckbox', { name: 'Genre' }))
			.not.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Filter', exact: true })).toBeVisible();
		prefs.setView('artist', 'grid');
	});

	it('is a single Sort and filter button where the list is narrow', async () => {
		await page.viewport(500, 800);
		render(CollectionPage, withAlbum());

		await expect.element(head).not.toBeInTheDocument();
		await expect
			.element(page.getByRole('button', { name: 'Sort and filter', exact: true }))
			.toBeVisible();
	});
});
