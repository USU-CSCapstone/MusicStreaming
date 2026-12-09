import { page } from 'vitest/browser';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { createRawSnippet } from 'svelte';
import type { TrackSort } from '$lib/sorting';

vi.mock('$app/state', () => ({
	page: {
		data: { tagTypes: [{ key: 'genre', tagCount: 3 }] },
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

const { default: TrackToolbar } = await import('./TrackToolbar.svelte');

const button = (name: string) => page.getByRole('button', { name, exact: true });
const item = (name: string) => page.getByRole('menuitemradio', { name: new RegExp(`^${name}`) });

beforeEach(async () => {
	await page.viewport(1280, 800);
});

it("lists the list's fields, and steps a field's sort as its heading does", async () => {
	const onsort = vi.fn<(sort: TrackSort) => void>();
	const bar = render(TrackToolbar, {
		libraryId: '1',
		fields: ['title', 'artist', 'duration'],
		sort: null,
		onsort
	});

	await button('Sort').click();
	expect(
		page
			.getByRole('menuitemradio')
			.elements()
			.map((e) => e.textContent?.trim())
	).toEqual(['Title', 'Artist', 'Duration']);
	await item('Artist').click();
	expect(onsort).toHaveBeenLastCalledWith({ field: 'artist', order: 'asc' });

	await bar.rerender({ sort: { field: 'artist', order: 'asc' } });
	await button('Sort, by artist ascending').click();
	await item('Artist').click();
	expect(onsort).toHaveBeenLastCalledWith({ field: 'artist', order: 'desc' });

	// Then the list's own order, where a collection's sort would flip back.
	await bar.rerender({ sort: { field: 'artist', order: 'desc' } });
	await button('Sort, by artist descending').click();
	await item('Artist').click();
	expect(onsort).toHaveBeenLastCalledWith(null);
});

it('offers the tag filters, with a chip for each tag chosen, only where the list filters', async () => {
	const onfilter = vi.fn();
	const bar = render(TrackToolbar, {
		libraryId: '1',
		fields: ['title'],
		sort: null,
		onsort: () => {}
	});
	await expect.element(button('Sort')).toBeVisible();
	await expect.element(button('Genre')).not.toBeInTheDocument();

	await bar.rerender({ filter: { all: [], any: ['30'] }, onfilter });
	await button('Remove Rock').click();
	expect(onfilter).toHaveBeenCalledWith({ all: [], any: [] });
	await expect.element(button('Genre, 1 chosen')).toBeVisible();
});

it("holds the page's own buttons", async () => {
	render(TrackToolbar, {
		libraryId: '1',
		fields: ['title'],
		sort: null,
		onsort: () => {},
		children: createRawSnippet(() => ({ render: () => '<button type="button">Shuffle</button>' }))
	});
	await expect
		.element(
			page
				.getByRole('toolbar', { name: 'Sort and filter' })
				.getByRole('button', { name: 'Shuffle' })
		)
		.toBeVisible();
});

it('stays in view as the list under it scrolls', async () => {
	const bar = render(TrackToolbar, {
		libraryId: '1',
		fields: ['title'],
		sort: null,
		onsort: () => {}
	});
	const list = document.createElement('div');
	list.style.height = '3000px';
	bar.container.append(list);

	scrollTo(0, 2000);
	await expect.poll(() => scrollY).toBeGreaterThan(1000);
	const { top } = button('Sort').element().getBoundingClientRect();
	expect(top).toBeGreaterThanOrEqual(0);
	expect(top).toBeLessThan(40);
});

it('says what a choice did to a screen reader, down to the list being unsorted', async () => {
	const bar = render(TrackToolbar, {
		libraryId: '1',
		fields: ['title'],
		sort: null,
		onsort: () => {}
	});
	const said = () => document.querySelector('[aria-live="polite"]')?.textContent;
	await button('Sort').click();
	await item('Title').click();
	await expect.poll(said).toBe('Sorted by title, ascending');

	await bar.rerender({ sort: { field: 'title', order: 'asc' } });
	await button('Sort, by title ascending').click();
	await item('Title').click();
	await expect.poll(said).toBe('Sorted by title, descending');

	await bar.rerender({ sort: { field: 'title', order: 'desc' } });
	await button('Sort, by title descending').click();
	await item('Title').click();
	await expect.poll(said).toBe('Unsorted');
});
