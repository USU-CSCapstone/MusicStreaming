import { page } from 'vitest/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { LyricMatch, TrackSummary } from '$lib/api/types';

// What a device's answer says of the lyrics it did not search, as the page shows it, and what the
// page asks while lyrics are being made ready.

const fake = vi.hoisted(() => ({
	/** The listeners the page gave `catalog.onChanged`. */
	listeners: new Set<(library: string, kinds: readonly string[]) => void>(),
	/** The dependencies the page asked to run its search again by. */
	invalidated: [] as string[],
	/** Whether the page is mid-navigation, as `navigating.to` says. */
	navigating: false,
	/** What `catalog.changedSince` answers. */
	changed: false
}));

vi.mock('$app/state', async (original) => ({
	...(await original<object>()),
	navigating: {
		get to() {
			return fake.navigating ? {} : null;
		}
	}
}));

vi.mock('$app/navigation', async (original) => ({
	...(await original<object>()),
	beforeNavigate: () => {},
	invalidate: async (what: string) => void fake.invalidated.push(what)
}));
vi.mock('$lib/catalog/client.svelte', () => ({
	catalog: {
		changes: 0,
		setStreaming: () => {},
		changedSince: (count: number) => fake.changed && count === 7,
		onChanged: (listener: (library: string, kinds: readonly string[]) => void) => {
			fake.listeners.add(listener);
			return () => fake.listeners.delete(listener);
		}
	}
}));

const { default: Search } = await import('./+page.svelte');
const { RELOAD_MS } = await import('$lib/live.svelte');

const partial = 'Some lyrics were not searched on this device.';
const indexing = 'Lyrics are being made ready to search.';

const track = {
	id: '5',
	title: 'Signal Part 1',
	artists: [{ id: '21', name: 'Aurora Lane' }],
	album: { id: '31', title: 'Signal', artists: [], image: null },
	discNumber: 1,
	trackNumber: 1,
	durationUs: 200_000_000,
	releaseDate: null,
	tags: {},
	explicit: false,
	audio: { codec: 'flac', lossless: true },
	availability: 'available',
	sortKeys: { title: 'signal part 1', artist: 'aurora lane', album: 'signal' },
	liked: false
} as TrackSummary;
const match: LyricMatch = {
	track,
	line: { text: 'Second line of the song', startMs: 1000 },
	before: ['First line of the song'],
	after: []
};

/** The data of a search on All, whose answer carries `coverage` and finds `lyrics`. */
const all = (coverage?: string, lyrics: LyricMatch[] = [], songs: TrackSummary[] = []) => ({
	lib: '1',
	library: { id: '1', trackCount: 4 },
	tagTypes: [],
	q: 'second line',
	tab: null,
	container: null,
	within: false,
	since: 7,
	section: null,
	results: {
		query: 'second line',
		top: null,
		libraryEmpty: false,
		nearMisses: [],
		sections: [
			...(songs.length
				? [
						{
							type: 'tracks',
							total: songs.length,
							items: songs.map((t) => ({ type: 'tracks', track: t }))
						}
					]
				: []),
			...(lyrics.length
				? [
						{
							type: 'lyrics',
							total: lyrics.length,
							items: lyrics.map((lyric) => ({ type: 'lyrics', lyric }))
						}
					]
				: [])
		],
		...(coverage && { lyricCoverage: coverage })
	}
});

/** The data of a search on the Lyrics tab. */
const tab = (coverage?: string, lyrics: LyricMatch[] = []) => ({
	...all(),
	results: null,
	tab: { type: 'lyrics' },
	section: {
		query: {},
		first: {
			items: lyrics.map((lyric) => ({ type: 'lyrics', lyric })),
			total: lyrics.length,
			nextCursor: null,
			nearMisses: [],
			...(coverage && { lyricCoverage: coverage })
		}
	}
});

/**
 * Announces a change of `kinds` in library 1 `times` over, then lets the page's wait for a burst
 * pass.
 */
async function announce(kinds: string[], times = 1) {
	for (let i = 0; i < times; i++) for (const listener of fake.listeners) listener('1', kinds);
	await vi.advanceTimersByTimeAsync(RELOAD_MS);
}

beforeEach(() => {
	fake.listeners.clear();
	fake.invalidated.length = 0;
	fake.navigating = false;
	fake.changed = false;
	vi.useFakeTimers({ toFake: ['setTimeout'] });
});
afterEach(() => vi.useRealTimers());

it('has one level-1 heading, Search', async () => {
	render(Search, { data: all(undefined, [match]) } as never);
	await expect.element(page.getByRole('heading', { level: 1 })).toHaveTextContent('Search');
});

it('says some lyrics were not searched where the lyric matches are, when the answer says partial', async () => {
	render(Search, { data: all('partial', [match]) } as never);
	await expect.element(page.getByText(partial)).toBeVisible();
	await expect.element(page.getByText(indexing)).not.toBeInTheDocument();
	await expect.element(page.getByText('Second line of the song')).toBeVisible();
});

it('says lyrics are being made ready, in other words, in a Lyrics section of its own, when the answer says indexing', async () => {
	render(Search, { data: all('indexing', [], [track]) } as never);
	await expect.element(page.getByRole('heading', { name: 'Lyrics' })).toBeVisible();
	await expect.element(page.getByText(indexing)).toBeVisible();
	await expect.element(page.getByText(partial)).not.toBeInTheDocument();
});

it('says it too when nothing at all was found and the answer says indexing', async () => {
	render(Search, { data: all('indexing') } as never);
	await expect.element(page.getByText(indexing)).toBeVisible();
});

it('says nothing of lyrics when the answer carries no coverage', async () => {
	render(Search, { data: all(undefined, [match]) } as never);
	await expect.element(page.getByText('Second line of the song')).toBeVisible();
	await expect.element(page.getByText(partial)).not.toBeInTheDocument();
	await expect.element(page.getByText(indexing)).not.toBeInTheDocument();
});

it('does not say no lyrics match on the Lyrics tab while the lyrics are being made ready', async () => {
	render(Search, { data: tab('indexing') } as never);
	await expect.element(page.getByText(indexing)).toBeVisible();
	await expect
		.element(page.getByRole('heading', { name: /No lyrics match/ }))
		.not.toBeInTheDocument();
});

it('says no lyrics match, and that some were not searched, on the Lyrics tab when the answer says partial', async () => {
	render(Search, { data: tab('partial') } as never);
	await expect
		.element(page.getByRole('heading', { name: 'No lyrics match “second line”' }))
		.toBeVisible();
	await expect.element(page.getByText(partial)).toBeVisible();
});

it('asks its search again once a build ends, while the answer says indexing', async () => {
	render(Search, { data: tab('indexing') } as never);
	await announce(['downloads']);
	expect(fake.invalidated).toEqual(['app:search']);
});

it('asks its search again once for a burst of announcements', async () => {
	render(Search, { data: tab('indexing') } as never);
	await announce(['downloads'], 4);
	expect(fake.invalidated).toEqual(['app:search']);
});

it('asks its search again once, with no announcement, for a change since its answer was read', async () => {
	fake.changed = true;
	render(Search, { data: tab('indexing') } as never);
	await vi.advanceTimersByTimeAsync(RELOAD_MS);
	expect(fake.invalidated).toEqual(['app:search']);
});

it('asks nothing while a navigation is pending, and asks once it is not', async () => {
	render(Search, { data: tab('indexing') } as never);
	fake.navigating = true;
	await announce(['downloads']);
	expect(fake.invalidated).toEqual([]);
	fake.navigating = false;
	await announce(['downloads']);
	expect(fake.invalidated).toEqual(['app:search']);
});

it('asks its search again on All too, once a build ends, while the answer says indexing', async () => {
	render(Search, { data: all('indexing') } as never);
	await announce(['downloads']);
	expect(fake.invalidated).toEqual(['app:search']);
});

it('asks nothing when a download pass is announced and the answer does not say indexing', async () => {
	render(Search, { data: tab('partial') } as never);
	await announce(['downloads']);
	expect(fake.invalidated).toEqual([]);
});

it('asks nothing of the device of an answer with no coverage, whatever is announced', async () => {
	render(Search, { data: all(undefined, [match]) } as never);
	expect(fake.listeners.size).toBe(0);
	await announce(['downloads']);
	expect(fake.invalidated).toEqual([]);
});
