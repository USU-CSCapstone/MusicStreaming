import { page as view, userEvent } from 'vitest/browser';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { BeforeNavigate } from '@sveltejs/kit';
import type { SearchResponse } from '$lib/api/types';

// The search page and the search palette over it share the one recent-search settler, which
// follows one search at a time: the palette takes it over and hands it back.

const fake = vi.hoisted(() => ({
	now: 0,
	recorded: [] as unknown[][],
	/** The queries the palette has searched, in order. */
	asked: [] as string[],
	leaving: [] as ((navigation: BeforeNavigate) => void)[],
	/** Where a navigation under way goes, as `navigating.to` says. */
	navigating: null as object | null
}));

/** The navigation to album `id`'s page, as `beforeNavigate` is told of it. */
const toAlbum = (id: string) =>
	({
		to: { route: { id: '/albums/[id]' }, params: { id } },
		willUnload: false
	}) as unknown as BeforeNavigate;

vi.mock('$app/state', async (original) => ({
	...(await original<object>()),
	navigating: {
		get to() {
			return fake.navigating;
		}
	},
	page: {
		data: { library: { id: '1' }, tagTypes: [] },
		url: new URL('http://localhost/search?q=foo'),
		route: { id: '/search' },
		params: {},
		state: {}
	}
}));
vi.mock('$app/navigation', async (original) => ({
	...(await original<object>()),
	// As SvelteKit does: after a moment, every `beforeNavigate`, then the navigation is under way.
	goto: async (url: string) => {
		await new Promise((resolve) => setTimeout(resolve));
		const nav = toAlbum(url.split('/').at(-1)!);
		fake.leaving.forEach((leave) => leave(nav));
		fake.navigating = nav.to!;
	},
	invalidate: async () => {},
	beforeNavigate: (callback: (navigation: BeforeNavigate) => void) => fake.leaving.push(callback)
}));
vi.mock('$lib/catalog/client.svelte', () => ({
	catalog: {
		changes: 0,
		setStreaming: () => {},
		changedSince: () => false,
		onChanged: () => () => {}
	}
}));
vi.mock('$lib/search/settler', async () => {
	const { SearchSettler } = await import('$lib/recent');
	return {
		settler: new SearchSettler(
			(...args) => void fake.recorded.push(args.slice(0, 3)),
			() => fake.now
		),
		searchesReadable: () => Promise.resolve(),
		searchChanges: () => 0,
		changeSearches: () => true
	};
});
vi.mock('$lib/api/client', async (original) => ({
	...(await original<object>()),
	search: async (_f: unknown, _l: string, query: string) => {
		fake.asked.push(query);
		return {
			query,
			top: { type: 'album', album: blue },
			sections: [{ type: 'albums', items: [{ type: 'album', album: blue }], total: 1 }],
			nearMisses: [],
			libraryEmpty: false
		} as unknown as SearchResponse;
	},
	listRecentSearches: async () => ({ items: [] })
}));

const blue = vi.hoisted(() => ({
	id: '99',
	title: 'Blue Album',
	artists: [{ id: '21', name: 'Weezer' }],
	releaseDate: null,
	trackCount: 2,
	image: null
}));

const { palette } = await import('$lib/search/palette.svelte');
const { settler } = await import('$lib/search/settler');
const { default: Search } = await import('./+page.svelte');
const { default: SearchPalette } = await import('$lib/components/search/SearchPalette.svelte');

beforeEach(() => {
	fake.now = 0;
	fake.navigating = null;
	fake.leaving.length = 0;
	// Off whatever search the last test left, with nothing followed.
	settler.shown('1', '');
	fake.recorded.length = 0;
	fake.asked.length = 0;
});

/**
 * A navigation to the search page showing `q`: the box's own typing or clearing (`goto`), or a
 * link or Back to another query.
 */
const toSearch = (q = '', type: BeforeNavigate['type'] = 'goto') =>
	({
		to: { route: { id: '/search' }, url: new URL(`http://localhost/search?q=${q}`) },
		type,
		willUnload: false
	}) as unknown as BeforeNavigate;

/** The search page's props, showing `q`, which finds the album `blue`. */
function props(q: string) {
	return {
		data: {
			lib: '1',
			library: { id: '1', trackCount: 2 },
			tagTypes: [],
			q,
			tab: null,
			container: null,
			within: false,
			since: 0,
			section: null,
			results: {
				query: q,
				top: null,
				libraryEmpty: false,
				nearMisses: [],
				sections: [{ type: 'albums', items: [{ type: 'album', album: blue }], total: 1 }]
			}
		}
	} as never;
}

/** The search page, showing "foo", and the palette over it. */
function renderSearch() {
	const shown = render(Search, props('foo'));
	render(SearchPalette);
	return shown;
}

/** Types `more` into the palette's box, and waits until the query it makes has been answered. */
async function typeMore(more: string) {
	const box = view.getByRole('combobox', { name: 'Search the library' });
	await userEvent.type(box, more);
	const query = (box.element() as HTMLInputElement).value;
	await expect.poll(() => fake.asked.at(-1)).toBe(query);
	await new Promise(requestAnimationFrame);
}

/** Opens the palette and types `query`, waiting for its results. */
async function type(query: string) {
	palette.show();
	await userEvent.type(view.getByRole('combobox', { name: 'Search the library' }), query);
	await expect.element(view.getByRole('option', { name: /Blue Album/ }).first()).toBeVisible();
}

/** Closes the palette, and lets the page show its search again. */
async function close() {
	await userEvent.keyboard('{Escape}');
	await expect.poll(() => palette.open).toBe(false);
	await new Promise(requestAnimationFrame);
}

it('keeps the page’s search that stood at each opening, and its result opened after the palette closed', async () => {
	renderSearch();
	fake.now = 5_000;

	// The palette takes the settler over, which leaves the page's search, kept as it stood.
	await type('bar');
	expect(fake.recorded).toEqual([['1', 'foo', undefined]]);
	await close();

	// Closed, it hands the page's search back, which another opening takes over again.
	fake.now = 10_000;
	await type('baz');
	expect(fake.recorded).toEqual([
		['1', 'foo', undefined],
		['1', 'foo', undefined]
	]);
	await close();

	// Opening a result of the page's search keeps it with the result.
	fake.leaving.forEach((leave) => leave(toAlbum('99')));
	expect(fake.recorded.at(-1)).toEqual(['1', 'foo', { type: 'album', id: '99' }]);
});

it('keeps a result opened from the palette with the palette’s search alone, and leaves the page’s behind', async () => {
	renderSearch();
	fake.now = 5_000;
	await type('bar');
	await userEvent.keyboard('{Enter}');
	await expect.poll(() => fake.navigating).not.toBeNull();
	await new Promise(requestAnimationFrame);
	// The album is among the page's results too, but the page, being left, does not take it.
	expect(fake.recorded).toEqual([
		['1', 'foo', undefined],
		['1', 'bar', { type: 'album', id: '99' }]
	]);

	// Nor does the page, being left, show its search again for the next opening to keep.
	fake.now = 10_000;
	await type('baz');
	expect(fake.recorded).toHaveLength(2);
});

it('keeps the page’s search that stood when its box is cleared', async () => {
	const { rerender } = render(Search, props('foo'));
	fake.now = 5_000;
	fake.leaving.forEach((leave) => leave(toSearch()));
	await rerender(props(''));
	expect(fake.recorded).toEqual([['1', 'foo', undefined]]);
});

it('keeps the palette’s search that stood when a navigation closes it, Back to the search page included', async () => {
	renderSearch();
	fake.now = 5_000;
	await type('bar');
	fake.now = 10_000;
	fake.leaving.forEach((leave) => leave(toSearch()));
	await expect.poll(() => palette.open).toBe(false);
	await expect
		.poll(() => fake.recorded)
		.toEqual([
			['1', 'foo', undefined],
			['1', 'bar', undefined]
		]);
});

it('keeps the page’s search that stood when Back or a link goes to another query, and not when the box types on', async () => {
	const { rerender } = render(Search, props('bar'));
	fake.now = 5_000;
	// The box typing on is the same search.
	fake.leaving.forEach((leave) => leave(toSearch('barb')));
	expect(fake.recorded).toEqual([]);
	// Back to the query under it leaves this one, kept as it stood.
	fake.leaving.forEach((leave) => leave(toSearch('foo', 'popstate')));
	await rerender(props('foo'));
	expect(fake.recorded).toEqual([['1', 'bar', undefined]]);
});

it('keeps the palette’s search that stood when its field is cleared for another', async () => {
	renderSearch();
	fake.now = 5_000;
	await type('bar');
	fake.now = 10_000;
	await view
		.getByRole('dialog', { name: 'Search' })
		.getByRole('button', { name: 'Clear search' })
		.click();
	await typeMore('baz');
	await close();
	expect(fake.recorded).toEqual([
		['1', 'foo', undefined],
		['1', 'bar', undefined]
	]);
});

it('follows one search through an opening as it is typed, and the page’s again once it closes', async () => {
	renderSearch();
	fake.now = 5_000;
	await type('bar');
	fake.now = 10_000;
	await typeMore('baz');
	fake.now = 15_000;
	await close();
	fake.now = 20_000;
	fake.leaving.forEach((leave) => leave(toAlbum('5')));
	expect(fake.recorded).toEqual([
		['1', 'foo', undefined],
		['1', 'barbaz', undefined],
		['1', 'foo', undefined]
	]);
});

it('keeps a search that stood once when All results carries it on to the search page', async () => {
	const stay = (e: Event) => e.preventDefault();
	document.addEventListener('click', stay);
	onTestFinished(() => document.removeEventListener('click', stay));
	const { rerender } = renderSearch();
	fake.now = 5_000;
	await type('bar');
	fake.now = 10_000;
	await view.getByRole('link', { name: /^All \d+ results/ }).click();
	await expect.poll(() => palette.open).toBe(false);
	// The search page, now showing what the palette did.
	await rerender(props('bar'));
	fake.now = 15_000;
	fake.leaving.forEach((leave) => leave(toAlbum('5')));
	expect(fake.recorded).toEqual([
		['1', 'foo', undefined],
		['1', 'bar', undefined]
	]);
});
