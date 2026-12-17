import { page, userEvent } from 'vitest/browser';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { TagFilter } from '$lib/filters';
import type { TrackSummary } from '$lib/api/types';
import type { TrackSort } from '$lib/sorting';

vi.mock('$app/state', () => ({
	page: {
		data: {
			library: { id: '1' },
			tagTypes: [
				{ key: 'genre', tagCount: 3 },
				{ key: 'mood', tagCount: 2 }
			]
		},
		url: new URL('https://jewelcase.test/songs')
	}
}));
vi.mock('$lib/api/client', async (original) => ({
	...(await original<typeof import('$lib/api/client')>()),
	getTag: vi.fn(async (_f: unknown, _lib: string, id: string) => ({
		id,
		type: 'genre',
		name: 'Rock',
		trackCount: 1,
		albumCount: 1,
		artistCount: 1
	})),
	listTags: vi.fn(async () => ({ items: [], nextCursor: null, total: 0 }))
}));

const { default: TrackList } = await import('./TrackList.svelte');
const { prefs } = await import('$lib/prefs.svelte');
const { getTag, listTags } = await import('$lib/api/client');

const track = (id: string, title: string): TrackSummary => ({
	id,
	title,
	artists: [{ id: '21', name: 'Aurora Lane' }],
	album: { id: '31', title: 'Signal', artists: [], image: null },
	discNumber: 1,
	trackNumber: Number(id),
	durationUs: 2_000_000,
	releaseDate: '2023-05-01',
	tags: { genre: [{ id: '30', name: 'Rock' }] },
	explicit: false,
	audio: { codec: 'flac', lossless: true },
	availability: 'available',
	sortKeys: { title: title.toLowerCase(), artist: 'aurora lane', album: 'signal' },
	liked: false
});
const tracks = [track('1', 'Signal Part 1'), track('2', 'Signal Part 2')];
const none: TagFilter = { all: [], any: [] };

const heading = (name: string | RegExp) => page.getByRole('button', { name });
const columns = page.getByRole('button', { name: 'Columns', exact: true });
const choice = (name: string) => page.getByRole('menuitemcheckbox', { name });

beforeEach(async () => {
	await page.viewport(1280, 800);
	prefs.setColumns('songs:all', ['artist', 'album', 'duration']);
});

describe('TrackList.svelte column chooser', () => {
	it('lists the sort fields but Title and each tag type, checking what shows', async () => {
		render(TrackList, { list: 'all', tracks, onsort: () => {} });

		await columns.click();

		expect(
			page
				.getByRole('menuitemcheckbox')
				.elements()
				.map((e) => [e.textContent?.trim(), e.getAttribute('aria-checked')])
		).toEqual([
			['Artist', 'true'],
			['Album', 'true'],
			['Year', 'false'],
			['Duration', 'true'],
			['Genre', 'false'],
			['Mood', 'false']
		]);
	});

	it('shows a column as it is checked, and keeps the choice for the list', async () => {
		const list = render(TrackList, { list: 'all', tracks, onsort: () => {} });
		await expect.element(page.getByText('2023').first()).not.toBeInTheDocument();

		await columns.click();
		await choice('Year').click();
		await choice('Album').click();

		await expect.element(heading('Year')).toBeVisible();
		await expect.element(page.getByText('2023').first()).toBeVisible();
		await expect.element(heading('Album')).not.toBeInTheDocument();
		expect(prefs.columnsOf('songs:all')).toEqual(['artist', 'duration', 'year']);

		// Another list of songs keeps its own.
		await list.unmount();
		render(TrackList, { list: 'all', tracks, onsort: () => {} });
		await expect.element(heading('Year')).toBeVisible();
		await expect.element(heading('Album')).not.toBeInTheDocument();
	});

	it('hides the artists under the titles when Artist is unchecked', async () => {
		render(TrackList, { list: 'all', tracks, onsort: () => {} });
		await expect.element(page.getByText('Aurora Lane').first()).toBeVisible();

		await columns.click();
		await choice('Artist').click();

		await expect.element(heading('Artist')).not.toBeInTheDocument();
		await expect.element(page.getByText('Aurora Lane').first()).not.toBeVisible();
	});

	it('hides the duration cells when Duration is unchecked', async () => {
		render(TrackList, { list: 'all', tracks, onsort: () => {} });
		await expect.element(page.getByText('0:02').first()).toBeVisible();

		await columns.click();
		await choice('Duration').click();

		await expect.element(page.getByText('0:02').first()).not.toBeVisible();
	});

	it('keeps the column of the sort shown, whatever was chosen, with the heading that steps it', async () => {
		render(TrackList, {
			list: 'all',
			tracks,
			sort: { field: 'year', order: 'asc' },
			onsort: () => {}
		});

		await expect.element(heading('Year, sorted ascending')).toBeVisible();
		await columns.click();
		const year = choice('Year');
		await expect.element(year).toBeChecked();
		await expect.element(year).toHaveAttribute('aria-disabled', 'true');
		await expect.element(year).toHaveTextContent('Sorted');
		expect(prefs.columnsOf('songs:all')).toEqual(['artist', 'album', 'duration']);
	});

	it('does not keep a column as chosen that shows only because it is locked', async () => {
		prefs.setColumns('songs:all', ['album']);
		render(TrackList, {
			list: 'all',
			tracks,
			onsort: () => {},
			filter: { all: [], any: ['30'] },
			onfilter: () => {}
		});
		await expect
			.element(page.getByRole('button', { name: 'Filter by genre, 1 chosen' }))
			.toBeVisible();

		await columns.click();
		await choice('Year').click();

		expect(prefs.columnsOf('songs:all')).toEqual(['album', 'year']);
	});

	it('keeps a chosen column that no option names on this load, such as a tag type not read', async () => {
		prefs.setColumns('songs:all', ['album', 'tag:energy']);
		render(TrackList, { list: 'all', tracks, onsort: () => {} });

		await columns.click();
		await choice('Year').click();

		expect(prefs.columnsOf('songs:all')).toEqual(['album', 'tag:energy', 'year']);
	});

	it('scrolls its headings away with the list', async () => {
		const many = Array.from({ length: 60 }, (_, k) => track(String(k + 1), `Song ${k + 1}`));
		render(TrackList, { list: 'all', tracks: many, onsort: () => {} });
		const head = page.getByRole('group', { name: 'Song columns' });
		await expect.element(head).toBeVisible();

		scrollTo(0, 2000);
		await expect.poll(() => scrollY).toBeGreaterThan(1000);
		expect(head.element().getBoundingClientRect().bottom).toBeLessThan(0);
		scrollTo(0, 0);
	});

	it("sorts by artist from the title's heading", async () => {
		const onsort = vi.fn<(sort: TrackSort) => void>();
		render(TrackList, { list: 'all', tracks, onsort });

		await heading('Artist').click();

		expect(onsort).toHaveBeenLastCalledWith({ field: 'artist', order: 'asc' });
	});
});

describe('TrackList.svelte tag columns', () => {
	it("lists each song's tags of the type, as links to their pages", async () => {
		prefs.setColumns('songs:all', ['tag:genre']);
		render(TrackList, { list: 'all', tracks, onsort: () => {} });

		const rock = page.getByRole('link', { name: 'Rock' }).first();
		await expect.element(rock).toBeVisible();
		await expect.element(rock).toHaveAttribute('href', '/tags/30');
	});

	it('heads a tag column with no sort, but a filter button that opens its tags', async () => {
		prefs.setColumns('songs:all', ['tag:genre']);
		const onfilter = vi.fn();
		render(TrackList, { list: 'all', tracks, onsort: () => {}, filter: none, onfilter });

		await expect.element(page.getByText('Genre', { exact: true })).toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Genre', exact: true }))
			.not.toBeInTheDocument();
		await page.getByRole('button', { name: 'Filter by genre' }).click();
		await expect.element(page.getByRole('group', { name: 'Genre filter' })).toBeVisible();
	});

	it('shows the tags chosen on the heading, and keeps the column while they are', async () => {
		prefs.setColumns('songs:all', ['album']);
		render(TrackList, {
			list: 'all',
			tracks,
			onsort: () => {},
			filter: { all: [], any: ['30'] },
			onfilter: () => {}
		});

		await expect
			.element(page.getByRole('button', { name: 'Filter by genre, 1 chosen' }))
			.toBeVisible();
		await columns.click();
		const genre = choice('Genre');
		await expect.element(genre).toBeChecked();
		await expect.element(genre).toHaveAttribute('aria-disabled', 'true');
		await expect.element(genre).toHaveTextContent('Filtered');
		// The other type, with nothing chosen, is free to hide.
		await expect.element(choice('Mood')).not.toHaveAttribute('aria-disabled');
	});

	it('keeps a column shown only by its filter, and its filter open, as its last tag is unchosen', async () => {
		prefs.setColumns('songs:all', ['album']);
		vi.mocked(listTags).mockResolvedValue({
			items: [
				{ id: '30', type: 'genre', name: 'Rock', trackCount: 2, albumCount: 1, artistCount: 1 },
				{ id: '31', type: 'genre', name: 'Jazz', trackCount: 1, albumCount: 1, artistCount: 1 }
			],
			nextCursor: null,
			total: 2
		});
		onTestFinished(() => {
			vi.mocked(listTags).mockResolvedValue({ items: [], nextCursor: null, total: 0 });
		});
		const props = {
			list: 'all' as const,
			tracks,
			onsort: () => {},
			filter: { all: [], any: ['30'] }
		};
		const view = render(TrackList, {
			...props,
			onfilter: (filter: TagFilter) => view.rerender({ ...props, filter })
		});

		await page.getByRole('button', { name: 'Filter by genre, 1 chosen' }).click();
		await page.getByRole('checkbox', { name: /Rock/ }).click();

		await expect.element(page.getByRole('checkbox', { name: /Jazz/ })).toBeVisible();
		await page.getByRole('checkbox', { name: /Jazz/ }).click();
		await expect
			.element(page.getByRole('button', { name: 'Filter by genre, 1 chosen' }))
			.toBeVisible();
	});

	it('lets a column shown only by its filter go once the filter closes with none of its tags chosen', async () => {
		prefs.setColumns('songs:all', ['album']);
		vi.mocked(listTags).mockResolvedValue({
			items: [
				{ id: '30', type: 'genre', name: 'Rock', trackCount: 2, albumCount: 1, artistCount: 1 }
			],
			nextCursor: null,
			total: 1
		});
		onTestFinished(() => {
			vi.mocked(listTags).mockResolvedValue({ items: [], nextCursor: null, total: 0 });
		});
		const props = {
			list: 'all' as const,
			tracks,
			onsort: () => {},
			filter: { all: [], any: ['30'] }
		};
		const view = render(TrackList, {
			...props,
			onfilter: (filter: TagFilter) => view.rerender({ ...props, filter })
		});

		await page.getByRole('button', { name: 'Filter by genre, 1 chosen' }).click();
		await page.getByRole('checkbox', { name: /Rock/ }).click();
		await expect.element(page.getByRole('checkbox', { name: /Rock/ })).toBeVisible();
		await userEvent.keyboard('{Escape}');

		await expect.element(heading(/^Filter by genre/)).not.toBeInTheDocument();
	});

	it('heads the column of a filter, read here, though no column chosen or song names it', async () => {
		prefs.setColumns('songs:all', ['album']);
		render(TrackList, {
			list: 'all',
			tracks: [],
			onsort: () => {},
			filter: { all: ['77'], any: [] },
			onfilter: () => {}
		});

		await expect
			.element(page.getByRole('button', { name: 'Filter by genre, 1 chosen' }))
			.toBeVisible();
	});

	it('shows a filter on its column though its tags could not be read, from the songs it left', async () => {
		prefs.setColumns('songs:all', ['album']);
		vi.mocked(getTag).mockRejectedValueOnce(new Error('Unavailable'));
		const jazz = { ...track('1', 'Blue'), tags: { genre: [{ id: '40', name: 'Jazz' }] } };
		render(TrackList, {
			list: 'all',
			tracks: [jazz],
			onsort: () => {},
			filter: { all: ['40'], any: [] },
			onfilter: () => {}
		});

		await expect
			.element(page.getByRole('button', { name: 'Filter by genre, 1 chosen' }))
			.toBeVisible();
	});

	it("counts only the tags of the heading's own type", async () => {
		prefs.setColumns('songs:all', ['tag:genre', 'tag:mood']);
		render(TrackList, {
			list: 'all',
			tracks,
			onsort: () => {},
			filter: { all: [], any: ['30'] },
			onfilter: () => {}
		});

		await expect
			.element(page.getByRole('button', { name: 'Filter by genre, 1 chosen' }))
			.toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Filter by mood', exact: true }))
			.toBeVisible();
	});

	it('has no filter button on a list that has no filters', async () => {
		prefs.setColumns('songs:all', ['tag:genre']);
		render(TrackList, { list: 'all', tracks, onsort: () => {} });

		await expect.element(page.getByText('Genre', { exact: true })).toBeVisible();
		await expect.element(page.getByRole('button', { name: /^Filter by/ })).not.toBeInTheDocument();
	});
});

describe('TrackList.svelte narrow', () => {
	const narrow = page.getByRole('button', { name: 'Sort and filter', exact: true });

	beforeEach(async () => {
		await page.viewport(500, 800);
	});

	it('has one button for the sorts and each tag type, and no headings', async () => {
		const onsort = vi.fn<(sort: TrackSort) => void>();
		render(TrackList, { list: 'all', tracks, onsort, filter: none, onfilter: () => {} });
		// Hidden, so out of reach by role.
		await expect.element(heading('Title')).not.toBeInTheDocument();
		await expect.element(columns).not.toBeInTheDocument();

		await narrow.click();
		expect(
			page
				.getByRole('menuitemradio')
				.elements()
				.map((e) => e.textContent?.trim())
		).toEqual(['Title', 'Artist', 'Album', 'Year', 'Duration']);
		await page.getByRole('menuitemradio', { name: /^Year/ }).click();
		expect(onsort).toHaveBeenLastCalledWith({ field: 'year', order: 'asc' });
	});

	it("opens a tag type's filter from the menu", async () => {
		render(TrackList, {
			list: 'all',
			tracks,
			onsort: () => {},
			filter: none,
			onfilter: () => {}
		});

		await narrow.click();
		await page.getByRole('menuitem', { name: 'Genre' }).click();

		await expect.element(page.getByRole('group', { name: 'Genre filter' })).toBeVisible();
		await userEvent.keyboard('{Escape}');
		await expect.element(page.getByRole('group', { name: 'Genre filter' })).not.toBeInTheDocument();
	});

	it('says a filter is on, for a screen reader', async () => {
		render(TrackList, {
			list: 'all',
			tracks,
			onsort: () => {},
			filter: { all: [], any: ['30'] },
			onfilter: () => {}
		});

		await expect
			.element(page.getByRole('button', { name: 'Sort and filter, filtered', exact: true }))
			.toBeVisible();
	});

	it('clears every filter from the menu, which offers that only while a filter is on', async () => {
		const onfilter = vi.fn();
		const props = { list: 'all' as const, tracks, onsort: () => {}, onfilter };
		const view = render(TrackList, { ...props, filter: none });
		await narrow.click();
		await expect.element(page.getByRole('menuitem', { name: 'Genre' })).toBeVisible();
		await expect
			.element(page.getByRole('menuitem', { name: 'Clear filters' }))
			.not.toBeInTheDocument();
		await userEvent.keyboard('{Escape}');

		await view.rerender({ ...props, filter: { all: [], any: ['30'] } });
		await page.getByRole('button', { name: 'Sort and filter, filtered' }).click();
		await page.getByRole('menuitem', { name: 'Clear filters' }).click();

		expect(onfilter).toHaveBeenCalledWith({ all: [], any: [] });
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
	});

	it('is a Sort button on a list with no filters', async () => {
		render(TrackList, { list: 'all', tracks, onsort: () => {} });

		await page.getByRole('button', { name: 'Sort', exact: true }).click();
		await expect.element(page.getByRole('menuitemradio', { name: 'Title' })).toBeVisible();
		await expect.element(page.getByRole('menuitem', { name: 'Genre' })).not.toBeInTheDocument();
	});

	it('is not there where the list is wide', async () => {
		await page.viewport(1280, 800);
		render(TrackList, {
			list: 'all',
			tracks,
			onsort: () => {},
			filter: none,
			onfilter: () => {}
		});

		await expect.element(heading('Title')).toBeVisible();
		await expect.element(narrow).not.toBeInTheDocument();
	});
});

describe('TrackList.svelte filtered to nothing', () => {
	it('keeps its headings, says no songs match, and clears the filter from the note', async () => {
		const onfilter = vi.fn();
		render(TrackList, {
			list: 'all',
			tracks: [],
			empty: 'No songs carry these tags.',
			filter: { all: [], any: ['30'] },
			onfilter,
			onsort: () => {}
		});

		await expect.element(page.getByText('No songs carry these tags.')).toBeVisible();
		await expect.element(heading('Title')).toBeVisible();
		await page.getByRole('button', { name: 'Clear filters' }).click();
		expect(onfilter).toHaveBeenCalledWith({ all: [], any: [] });
	});

	it('offers no way to clear a filter that is not on', async () => {
		render(TrackList, {
			list: 'all',
			tracks: [],
			empty: 'No songs.',
			filter: none,
			onfilter: () => {},
			onsort: () => {}
		});

		await expect.element(page.getByText('No songs.')).toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Clear filters' }))
			.not.toBeInTheDocument();
	});
});
