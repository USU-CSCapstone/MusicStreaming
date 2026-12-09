import { page } from 'vitest/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { TrackSummary } from '$lib/api/types';
import type { Card } from '$lib/cards';
import type { DownloadRequest, DownloadStatus, LibraryState } from '$lib/catalog/protocol';

// What is asked of the device, and what is shown, for the rows, cards and headers on screen.

const at = vi.hoisted(() => ({
	data: { library: { id: '11' }, tagTypes: [] },
	url: new URL('https://jewelcase.test/songs')
}));
vi.mock('$app/state', () => ({ page: at }));
vi.mock('$app/paths', () => ({
	base: '',
	assets: '',
	asset: (file: string) => file,
	resolve: (path: string) => path,
	resolveRoute: (path: string) => path,
	match: async () => null
}));
const libraries = vi.hoisted(() => ({
	'11': { onDevice: true, applying: false, indexed: true, downloads: 'ok' } as LibraryState
}));
/** Every ask for download states, and what the device says of each ID. */
const asks = vi.hoisted(() => [] as { kind: string; ids: string[] }[]);
const said = vi.hoisted(() => ({}) as Record<string, DownloadStatus>);
/** What follows the library's changes, as the store registers it. */
const changed = vi.hoisted(() => new Set<(library: string, kinds: string[]) => void>());
vi.mock('$lib/catalog/client.svelte', () => ({
	catalog: {
		libraries,
		changes: 0,
		progress: null,
		onChanged: (listener: (library: string, kinds: string[]) => void) => {
			changed.add(listener);
			return () => changed.delete(listener);
		},
		changedSince: () => false,
		setStreaming: () => {},
		download: async (ask: DownloadRequest & { type: 'downloadStatus' }) => {
			asks.push({ kind: ask.kind, ids: ask.ids });
			return JSON.stringify(ask.ids.filter((id) => said[id]).map((id) => said[id]));
		}
	}
}));

const { RELOAD_MS } = await import('$lib/live.svelte');
const { prefs } = await import('$lib/prefs.svelte');
const { default: CollectionView } = await import('./CollectionView.svelte');
const { default: DetailHeader } = await import('./DetailHeader.svelte');
const { default: PageHeader } = await import('./PageHeader.svelte');
const { default: TrackList } = await import('./TrackList.svelte');

const track = (n: number): TrackSummary =>
	({
		id: String(n),
		title: `Song ${n}`,
		artists: [{ id: '21', name: 'Aurora Lane' }],
		album: { id: '31', title: 'Signal', artists: [], image: null },
		discNumber: 1,
		trackNumber: n,
		durationUs: 2_000_000,
		releaseDate: '2023',
		tags: {},
		explicit: false,
		audio: { codec: 'flac', lossless: true },
		availability: 'available',
		sortKeys: { title: `song ${n}`, artist: 'aurora lane', album: 'signal' },
		liked: false
	}) as TrackSummary;
const card = (type: Card['type'], id: string): Card => ({
	type,
	count: 3,
	id,
	href: `/${type}s/${id}`,
	title: `Title ${id}`,
	subtitle: '',
	image: null,
	icon: type === 'artist' ? 'artist' : 'album',
	shape: type === 'artist' ? 'circle' : 'square'
});
/** The status of an entity that is downloaded, whole. */
const downloaded = (id: string): DownloadStatus => ({
	id,
	pinned: true,
	total: 3,
	wanted: 3,
	done: 3,
	active: 0,
	unplayable: 0
});
/** The IDs asked for so far, of one kind. */
const asked = (kind: string) => asks.filter((a) => a.kind === kind).flatMap((a) => a.ids);

beforeEach(async () => {
	await page.viewport(1280, 600);
	prefs.view = 'grid';
});

afterEach(async () => {
	// The store keeps its answers for `RELOAD_MS` after nothing is shown; the next test starts without them.
	await new Promise((resolve) => setTimeout(resolve, RELOAD_MS + 50));
	localStorage.clear();
	asks.length = 0;
	for (const id of Object.keys(said)) delete said[id];
	scrollTo(0, 0);
});

it('asks for about a screenful of 10,000 rows, and for the new rows as the list scrolls', async () => {
	const tracks = Array.from({ length: 10_000 }, (_, i) => track(i + 1));
	render(TrackList, { tracks });
	await expect.poll(() => asked('track').length).toBeGreaterThan(0);
	const first = asked('track').length;
	expect(first).toBeLessThan(100);
	expect(asked('track')).toContain('1');
	expect(asked('track')).not.toContain('9000');

	document.querySelectorAll('li.track')[8999].scrollIntoView();
	await expect.poll(() => asked('track')).toContain('9000');
	expect(asked('track')).not.toContain('5000');
	expect(asked('track').length).toBeLessThan(first + 100);

	// Rows are not laid out until they are near, and take their real height as they come into view,
	// which can move the list after the scroll: the row is brought back until it stays where it is.
	const row = document.querySelectorAll('li.track')[8999];
	const frame = () => new Promise((painted) => requestAnimationFrame(painted));
	await expect
		.poll(
			async () => {
				const top = row.getBoundingClientRect().top;
				await frame();
				await frame();
				const stays = row.getBoundingClientRect().top === top && top >= 0 && top < innerHeight;
				if (!stays) row.scrollIntoView();
				return stays;
			},
			{ timeout: 10_000 }
		)
		.toBe(true);

	// A change refreshes what is shown, which no longer includes the rows scrolled away from.
	const before = asks.length;
	for (const listener of changed) listener('11', ['downloads']);
	// The refresh names every row shown, row 9000 among them. Rows still coming into view after
	// the scroll are asked for on their own first, and are not it.
	const refresh = () => asks.slice(before).find((a) => a.ids.includes('9000'));
	await expect.poll(refresh, { timeout: 5000 }).toBeDefined();
	expect(refresh()!.ids).not.toContain('1');
}, 60_000);

it('shows a row’s state once it is asked for', async () => {
	said['2'] = downloaded('2');
	render(TrackList, { tracks: [track(1), track(2)] });
	await expect.element(page.getByText('Downloaded')).toBeInTheDocument();
	expect(page.getByText('Downloaded').elements()).toHaveLength(1);
});

for (const view of ['grid', 'list'] as const) {
	it(`asks for the cards in view of a ${view} of 400, shows their state, and lets go as they leave`, async () => {
		prefs.view = view;
		said['c3'] = downloaded('c3');
		const cards = Array.from({ length: 400 }, (_, i) => card('artist', `c${i}`));
		render(CollectionView, { cards });
		await expect.poll(() => asked('artist').length).toBeGreaterThan(0);
		expect(asked('artist').length).toBeLessThan(100);
		expect(asked('artist')).not.toContain('c399');
		await expect.element(page.getByText('Downloaded')).toBeInTheDocument();

		const before = asked('artist').length;
		document.querySelectorAll('li')[399].scrollIntoView();
		await expect.poll(() => asked('artist')).toContain('c399');
		expect(asked('artist').length).toBeLessThan(before + 100);
	});
}

it('keeps the cards’ states, and asks nothing, when the same cards are given again as new objects', async () => {
	said['c3'] = downloaded('c3');
	const cards = Array.from({ length: 40 }, (_, i) => card('album', `c${i}`));
	const view = render(CollectionView, { cards });
	await expect.element(page.getByText('Downloaded')).toBeInTheDocument();
	const before = asks.length;

	await view.rerender({ cards: [...cards.map((c) => ({ ...c })), card('album', 'c40')] });
	await new Promise((resolve) => setTimeout(resolve, 200));
	expect(page.getByText('Downloaded').elements()).toHaveLength(1);
	expect(asks.slice(before)).toEqual([]);
});

it('keeps the rows’ states, and asks nothing, when the rows are reordered', async () => {
	const tracks = Array.from({ length: 10 }, (_, i) => track(i + 1));
	for (const { id } of tracks) said[id] = { ...downloaded(id), pinned: false, wanted: 0, done: 0 };
	said['2'] = downloaded('2');
	const view = render(TrackList, { tracks });
	await expect.element(page.getByText('Downloaded')).toBeInTheDocument();
	const before = asks.length;

	await view.rerender({ tracks: [...tracks].reverse() });
	for (let i = 0; i < 10; i++) {
		await new Promise((resolve) => requestAnimationFrame(resolve));
		expect(page.getByText('Downloaded').elements()).toHaveLength(1);
	}
	expect(asks.slice(before)).toEqual([]);
});

it('shows a header’s state with its counts', async () => {
	render(DetailHeader, {
		kind: 'Album',
		title: 'Signal',
		image: null,
		seed: '31',
		icon: 'album',
		held: { ...downloaded('31'), pinned: false, total: 12, wanted: 1, done: 1 }
	});
	await expect.element(page.getByText('Partly downloaded: 1 of 12 songs')).toBeVisible();
	await expect
		.element(page.getByText('Partly downloaded: 1 of 12 songs'))
		.not.toHaveClass('visually-hidden');
	render(PageHeader, { title: 'Songs', held: downloaded('11') });
	await expect.element(page.getByText('Downloaded', { exact: true })).toBeVisible();
});
