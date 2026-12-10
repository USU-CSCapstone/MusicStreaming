import { page as view, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { SearchResponse, TrackSummary } from '$lib/api/types';

const at = vi.hoisted(() => ({ route: { id: '/albums' as string }, params: {} as object }));
vi.mock('$app/state', () => ({
	page: {
		data: {
			me: { id: '1', username: 'sam', displayName: 'Sam', role: 'user' },
			library: { id: '1' },
			tagTypes: [{ key: 'genre', tagCount: 3 }]
		},
		url: new URL('http://localhost/albums'),
		get route() {
			return at.route;
		},
		get params() {
			return at.params;
		}
	}
}));
// A navigation asks every `beforeNavigate` first, as SvelteKit does, and then loads the page,
// which `loading` holds off until a test lets it.
const nav = vi.hoisted(() => ({
	before: [] as (() => void)[],
	loading: () => Promise.resolve()
}));
vi.mock('$app/navigation', () => ({
	beforeNavigate: (callback: () => void) => nav.before.push(callback),
	goto: vi.fn(async () => {
		nav.before.forEach((callback) => callback());
		await nav.loading();
	})
}));
vi.mock('$lib/api/client', async (original) => ({
	...(await original<object>()),
	search: vi.fn(),
	listRecentSearches: vi.fn()
}));
// The palette's searches, shown over the one on screen.
const overlay = vi.hoisted(() => ({ shown: vi.fn(), settle: vi.fn(), end: vi.fn() }));
vi.mock('$lib/search/settler', () => ({
	settler: { over: vi.fn(() => overlay) },
	searchesReadable: () => Promise.resolve(),
	searchChanges: () => 0,
	changeSearches: vi.fn(() => true)
}));
// The recent searches follow the device's copy, which no test here changes.
vi.mock('$lib/catalog/client.svelte', () => ({
	catalog: { changes: 0, changedSince: () => false, onChanged: () => () => {} }
}));
vi.mock('$lib/player.svelte', () => ({ player: { play: vi.fn() } }));
vi.mock('$lib/queueing.svelte', () => ({
	addToQueue: vi.fn(async () => true),
	startPlacing: vi.fn()
}));
vi.mock('$lib/marks.svelte', () => ({
	marks: {
		unhidden: (_library: string, tracks: unknown[]) => tracks,
		hidden: () => false,
		liked: () => false
	}
}));

const { goto } = await import('$app/navigation');
const { listRecentSearches, search } = await import('$lib/api/client');
const { settler } = await import('$lib/search/settler');
const { player } = await import('$lib/player.svelte');
const { addToQueue } = await import('$lib/queueing.svelte');
const { palette } = await import('$lib/search/palette.svelte');
const { default: SearchPalette } = await import('./SearchPalette.svelte');
const { default: TopBar } = await import('../shell/TopBar.svelte');

const track = (id: string, title: string) =>
	({
		id,
		title,
		artists: [{ id: '21', name: 'Weezer' }],
		album: { id: '31', title: 'Blue Album', image: null },
		durationUs: 200_000_000,
		availability: 'available'
	}) as unknown as TrackSummary;
const undone = track('11', 'Undone');
const holiday = track('12', 'Holiday');
const album = (id: string, title: string) => ({
	id,
	title,
	artists: [{ id: '21', name: 'Weezer' }],
	releaseDate: '1994-05-10',
	trackCount: 2,
	image: null
});

/** The answer to `query`: an album on top, two songs, the album again and its artist. */
function answer(query: string, top = album('31', 'Blue Album')): SearchResponse {
	return {
		query,
		top: { type: 'album', album: top },
		sections: [
			{ type: 'albums', items: [{ type: 'album', album: top }], total: 1 },
			{
				type: 'tracks',
				items: [undone, holiday].map((t) => ({ type: 'track', track: t })),
				total: 2
			},
			{
				type: 'artists',
				items: [
					{
						type: 'artist',
						artist: { id: '21', name: 'Weezer', albumCount: 1, trackCount: 2, image: null }
					}
				],
				total: 1
			}
		],
		nearMisses: [],
		libraryEmpty: false
	} as unknown as SearchResponse;
}

const dialog = () => view.getByRole('dialog', { name: 'Search' });
const box = () => view.getByRole('combobox', { name: 'Search the library' });
const option = (name: string | RegExp) => view.getByRole('option', { name });

beforeEach(() => {
	vi.clearAllMocks();
	nav.before.length = 0;
	nav.loading = () => Promise.resolve();
	at.route = { id: '/albums' };
	at.params = {};
	vi.mocked(search).mockImplementation(async (_f, _l, q) => answer(q));
	vi.mocked(listRecentSearches).mockResolvedValue({
		items: [{ id: '1', query: 'weezer' }]
	} as never);
});

afterEach(() => palette.hide());

/** Opens the palette and types `query`, waiting for its top result. */
async function searchFor(query: string) {
	render(SearchPalette);
	palette.show();
	await userEvent.type(box(), query);
	await expect.element(option(/Blue Album/).first()).toBeVisible();
}

it.each([
	['/', '/'],
	['Ctrl+K', '{Control>}k{/Control}'],
	['Cmd+K', '{Meta>}k{/Meta}']
])('%s opens it, and Escape closes it, focus going back', async (_, keys) => {
	render(SearchPalette);
	const before = document.body.appendChild(document.createElement('button'));
	before.focus();
	await userEvent.keyboard(keys);
	await expect.element(dialog()).toBeVisible();
	await expect.element(box()).toHaveFocus();
	await expect.element(box()).toHaveValue('');
	await userEvent.keyboard('{Escape}');
	await expect.element(dialog()).not.toBeInTheDocument();
	expect(palette.open).toBe(false);
	expect(document.activeElement).toBe(before);
	before.remove();
});

it('types "/" into a field rather than opening', async () => {
	render(SearchPalette);
	const field = document.body.appendChild(document.createElement('input'));
	field.focus();
	await userEvent.keyboard('/');
	expect(field.value).toBe('/');
	expect(palette.open).toBe(false);
	field.remove();
});

it('prints no keys, in the palette or on the top bar’s button', async () => {
	render(SearchPalette);
	render(TopBar);
	await view.getByRole('button', { name: 'Search the library' }).click();
	await expect.element(dialog()).toBeVisible();
	const keys = /\b(ctrl|cmd|esc|escape|enter|shift|alt|tab)\b|[⌘⌥⇧↵↑↓]/i;
	const empty = dialog().element().textContent ?? '';
	expect(empty).toContain('Recent searches');
	expect(empty).not.toMatch(keys);
	await userEvent.type(box(), 'blue');
	await expect.element(view.getByRole('link', { name: 'All 4 results' })).toBeVisible();
	expect(dialog().element().textContent).not.toMatch(keys);
	expect(view.getByRole('banner').element().textContent).not.toMatch(keys);
});

it('Enter opens the active result, and keeps the search with it', async () => {
	await searchFor('blue');
	await expect.element(box()).toHaveAttribute(
		'aria-activedescendant',
		option(/Blue Album/)
			.first()
			.element().id
	);
	await expect.element(option(/Blue Album/).first()).toHaveAttribute('aria-selected', 'true');
	await userEvent.keyboard('{Enter}');
	expect(goto).toHaveBeenCalledWith('/albums/31');
	expect(overlay.shown).toHaveBeenLastCalledWith('1', 'blue');
	expect(overlay.settle).toHaveBeenCalledWith({ type: 'album', id: '31' });
	await expect.poll(() => palette.open).toBe(false);
});

it('closes as soon as Enter opens a result, not once its page has loaded', async () => {
	nav.loading = () => new Promise(() => {});
	await searchFor('blue');
	await userEvent.keyboard('{Enter}');
	expect(goto).toHaveBeenCalledWith('/albums/31');
	expect(palette.open).toBe(false);
});

it.each([
	['Shift+Enter plays', '{Shift>}{Enter}{/Shift}'],
	['Enter on a song plays', '{Enter}']
])('%s the active song, from the search’s songs', async (_, keys) => {
	await searchFor('blue');
	await userEvent.keyboard('{ArrowDown}{ArrowDown}');
	await expect.element(option(/Holiday/)).toHaveAttribute('aria-selected', 'true');
	await userEvent.keyboard(keys);
	expect(player.play).toHaveBeenCalledExactlyOnceWith(
		[undone, holiday],
		1,
		{ type: 'search', query: 'blue', section: 'tracks' },
		{ recipe: { type: 'search', q: 'blue' }, total: 2 }
	);
	expect(overlay.settle).toHaveBeenCalledWith({ type: 'track', id: '12' });
	expect(goto).not.toHaveBeenCalled();
	expect(palette.open).toBe(false);
});

it('draws each result’s artwork at its size, beside its title', async () => {
	await searchFor('blue');
	for (const [name, size] of [
		[/Blue Album/, 112],
		[/Holiday/, 40],
		[/^Weezer/, 44]
	] as const) {
		const row = option(name).first().element();
		expect(row.querySelector('.art')!.getBoundingClientRect().width).toBe(size);
		expect(row.querySelector('.title')!.getBoundingClientRect().width).toBeGreaterThan(0);
	}
});

it('Alt+Enter queues the active result next and stays open for more', async () => {
	await searchFor('blue');
	await userEvent.keyboard('{ArrowDown}{Alt>}{Enter}{/Alt}');
	expect(addToQueue).toHaveBeenCalledOnce();
	const [what, library, before] = vi.mocked(addToQueue).mock.calls[0];
	expect(await what.tracks()).toEqual([undone]);
	expect([library, before]).toEqual(['1', { type: 'manualStart' }]);
	expect(overlay.settle).toHaveBeenCalledWith({ type: 'track', id: '11' });
	expect(player.play).not.toHaveBeenCalled();
	expect(palette.open).toBe(true);
});

it('acts on the newest query’s results when an older answer comes last', async () => {
	const pending: Record<string, (r: SearchResponse) => void> = {};
	vi.mocked(search).mockImplementation(
		(_f, _l, q) => new Promise((resolve) => (pending[q] = resolve))
	);
	render(SearchPalette);
	palette.show();
	await userEvent.type(box(), 'h');
	await expect.poll(() => Object.keys(pending)).toEqual(['h']);
	await userEvent.type(box(), 'e');
	await expect.poll(() => Object.keys(pending)).toEqual(['h', 'he']);
	pending.he(answer('he', album('32', 'Hearth')));
	await expect.element(option(/Hearth/).first()).toBeVisible();
	// The older answer lands, a frame for it to be drawn if it were taken.
	pending.h(answer('h'));
	await new Promise(requestAnimationFrame);
	await userEvent.keyboard('{Enter}');
	expect(goto).toHaveBeenCalledExactlyOnceWith('/albums/32');
});

it('records the query its results answered when Enter comes while a newer one is asked', async () => {
	vi.mocked(search).mockImplementation((_f, _l, q) =>
		q === 'blu' ? Promise.resolve(answer(q)) : new Promise(() => {})
	);
	await searchFor('blu');
	await userEvent.type(box(), 'e');
	await expect.poll(() => vi.mocked(search).mock.calls.at(-1)?.[2]).toBe('blue');
	await userEvent.keyboard('{Enter}');
	expect(overlay.shown).toHaveBeenLastCalledWith('1', 'blu');
	expect(overlay.settle).toHaveBeenCalledWith({ type: 'album', id: '31' });
});

it('shows its searches over the one on screen from its first, and ends them however it closes', async () => {
	render(SearchPalette);
	palette.show();
	await expect.element(box()).toHaveFocus();
	await userEvent.keyboard('{Escape}');
	await expect.poll(() => palette.open).toBe(false);
	expect(settler.over).not.toHaveBeenCalled();

	for (const close of [
		() => userEvent.keyboard('{Escape}'),
		async () =>
			dialog()
				.element()
				.dispatchEvent(new MouseEvent('click', { bubbles: true })),
		async () => nav.before.forEach((callback) => callback())
	]) {
		vi.clearAllMocks();
		palette.show();
		await userEvent.type(box(), 'blue');
		await expect.element(option(/Blue Album/).first()).toBeVisible();
		expect(settler.over).toHaveBeenCalledOnce();
		expect(overlay.end).not.toHaveBeenCalled();
		await close();
		await expect.poll(() => overlay.end.mock.calls.length).toBe(1);
	}
});

it('keeps a typed Space in the box, from the page’s keys', async () => {
	const seen = vi.fn();
	addEventListener('keydown', seen);
	render(SearchPalette);
	palette.show();
	await userEvent.type(box(), 'blue album');
	await expect.element(box()).toHaveValue('blue album');
	expect(seen).not.toHaveBeenCalled();
	removeEventListener('keydown', seen);
});

it('offers all its results on the search page, kept to the page it was opened over if asked', async () => {
	at.route = { id: '/albums/[id]' };
	at.params = { id: '31' };
	await searchFor('blue');
	await expect
		.element(view.getByRole('link', { name: 'All 4 results' }))
		.toHaveAttribute('href', '/search?q=blue&from=album%3A31');
});

it('empty, offers the recent searches, which run again here, and the tag types to browse', async () => {
	render(SearchPalette);
	palette.show();
	await expect
		.element(view.getByRole('link', { name: 'Genres' }))
		.toHaveAttribute('href', '/tags?type=genre');
	await view.getByRole('button', { name: 'weezer', exact: true }).click();
	await expect.element(box()).toHaveValue('weezer');
	await expect.element(box()).toHaveFocus();
	await expect.poll(() => vi.mocked(search).mock.calls.at(-1)?.[2]).toBe('weezer');
});
