import { page, userEvent } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
	prefs.setColumns('songs', ['artist', 'album', 'duration']);
});

describe('TrackList.svelte column chooser', () => {
	it('lists the sort fields but Title and each tag type, checking what shows', async () => {
		render(TrackList, { list: 'songs', tracks, onsort: () => {} });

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
		const list = render(TrackList, { list: 'songs', tracks, onsort: () => {} });
		await expect.element(page.getByText('2023').first()).not.toBeInTheDocument();

		await columns.click();
		await choice('Year').click();
		await choice('Album').click();

		await expect.element(heading('Year')).toBeVisible();
		await expect.element(page.getByText('2023').first()).toBeVisible();
		await expect.element(heading('Album')).not.toBeInTheDocument();
		expect(prefs.columnsOf('songs')).toEqual(['artist', 'year', 'duration']);

		// Another list of songs keeps its own.
		await list.unmount();
		render(TrackList, { list: 'songs', tracks, onsort: () => {} });
		await expect.element(heading('Year')).toBeVisible();
		await expect.element(heading('Album')).not.toBeInTheDocument();
	});

	it('hides the artists under the titles when Artist is unchecked', async () => {
		render(TrackList, { list: 'songs', tracks, onsort: () => {} });
		await expect.element(page.getByText('Aurora Lane').first()).toBeVisible();

		await columns.click();
		await choice('Artist').click();

		await expect.element(heading('Artist')).not.toBeInTheDocument();
		await expect.element(page.getByText('Aurora Lane').first()).not.toBeVisible();
	});

	it('hides the duration cells when Duration is unchecked', async () => {
		render(TrackList, { list: 'songs', tracks, onsort: () => {} });
		await expect.element(page.getByText('0:02').first()).toBeVisible();

		await columns.click();
		await choice('Duration').click();

		await expect.element(page.getByText('0:02').first()).not.toBeVisible();
	});

	it('keeps the column of the sort shown, whatever was chosen, with the heading that steps it', async () => {
		render(TrackList, {
			list: 'songs',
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
		expect(prefs.columnsOf('songs')).toEqual(['artist', 'album', 'duration']);
	});

	it('does not keep a column as chosen that shows only because it is locked', async () => {
		prefs.setColumns('songs', ['album']);
		render(TrackList, {
			list: 'songs',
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

		expect(prefs.columnsOf('songs')).toEqual(['album', 'year']);
	});

	it("sorts by artist from the title's heading, as the Sort pill did", async () => {
		const onsort = vi.fn<(sort: TrackSort) => void>();
		render(TrackList, { list: 'songs', tracks, onsort });

		await heading('Artist').click();

		expect(onsort).toHaveBeenLastCalledWith({ field: 'artist', order: 'asc' });
	});
});

describe('TrackList.svelte tag columns', () => {
	it("lists each song's tags of the type, as links to their pages", async () => {
		prefs.setColumns('songs', ['tag:genre']);
		render(TrackList, { list: 'songs', tracks, onsort: () => {} });

		const rock = page.getByRole('link', { name: 'Rock' }).first();
		await expect.element(rock).toBeVisible();
		await expect.element(rock).toHaveAttribute('href', '/tags/30');
	});

	it('heads a tag column with no sort, but a filter button that opens its tags', async () => {
		prefs.setColumns('songs', ['tag:genre']);
		const onfilter = vi.fn();
		render(TrackList, { list: 'songs', tracks, onsort: () => {}, filter: none, onfilter });

		await expect.element(page.getByText('Genre', { exact: true })).toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Genre', exact: true }))
			.not.toBeInTheDocument();
		await page.getByRole('button', { name: 'Filter by genre' }).click();
		await expect.element(page.getByRole('group', { name: 'Genre filter' })).toBeVisible();
	});

	it('shows the tags chosen on the heading, and keeps the column while they are', async () => {
		prefs.setColumns('songs', ['album']);
		render(TrackList, {
			list: 'songs',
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

	it("counts only the tags of the heading's own type", async () => {
		prefs.setColumns('songs', ['tag:genre', 'tag:mood']);
		render(TrackList, {
			list: 'songs',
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
		prefs.setColumns('songs', ['tag:genre']);
		render(TrackList, { list: 'songs', tracks, onsort: () => {} });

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
		render(TrackList, { list: 'songs', tracks, onsort, filter: none, onfilter: () => {} });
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
			list: 'songs',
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
			list: 'songs',
			tracks,
			onsort: () => {},
			filter: { all: [], any: ['30'] },
			onfilter: () => {}
		});

		await expect
			.element(page.getByRole('button', { name: 'Sort and filter, filtered', exact: true }))
			.toBeVisible();
	});

	it('is not there where the list is wide', async () => {
		await page.viewport(1280, 800);
		render(TrackList, {
			list: 'songs',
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
			list: 'songs',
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
			list: 'songs',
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
