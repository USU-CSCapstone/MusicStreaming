import { page } from 'vitest/browser';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createRawSnippet } from 'svelte';
import { render } from 'vitest-browser-svelte';
import type { Card } from '$lib/cards';
import '../../../app.css';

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

const { default: Shelf } = await import('./Shelf.svelte');

const cards = ['Signal', 'Hearth', 'Aurora'].map(
	(title, i) =>
		({
			type: 'album',
			id: `${i}`,
			href: `/albums/${i}`,
			title,
			subtitle: 'Artist',
			image: null
		}) as Card
);

it('is a region named by its title, with its tiles in one scrolling row', async () => {
	render(Shelf, { title: 'Recent', cards });
	const region = page.getByRole('region', { name: 'Recent' });
	await expect.element(region).toBeVisible();
	const list = region.getByRole('list').element();
	expect(region.getByRole('listitem').elements()).toHaveLength(3);
	expect(getComputedStyle(list).display).toBe('flex');
	expect(getComputedStyle(list).overflowX).toBe('auto');
	// It scrolls with no bar of its own.
	expect(getComputedStyle(list).scrollbarWidth).toBe('none');
});

it('draws every tile the same width, however long its title or subtitle', async () => {
	const long = 'when autumn leaves fall, and the apology club, giving a butterfly a skeleton';
	render(Shelf, {
		title: 'Recent',
		// First, so it is on screen and drawn: a tile out of view is skipped, and sized as none.
		cards: [{ ...cards[0], id: '9', title: long, subtitle: long }, ...cards]
	});
	const tiles = page.getByRole('region', { name: 'Recent' }).getByRole('listitem').elements();
	expect(tiles).toHaveLength(4);
	// A tile in view is drawn a frame after it mounts, when its text first counts.
	await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)));
	// The width it is laid out at: a tile under the pointer is drawn scaled up, which the box it
	// is drawn in would count.
	const widths = tiles.map((tile) => parseFloat(getComputedStyle(tile).width));
	expect(widths).toEqual([160, 160, 160, 160]);
});

it('links to all of them only when it is told where they are', async () => {
	const { rerender } = render(Shelf, { title: 'Recent', cards });
	expect(page.getByRole('link', { name: 'Show all' }).elements()).toHaveLength(0);
	await rerender({ title: 'Recent', cards, more: '/albums' });
	await expect
		.element(page.getByRole('link', { name: 'Show all' }))
		.toHaveAttribute('href', '/albums');
});

it('draws the tiles its children bring after those of its cards', async () => {
	render(Shelf, {
		title: 'Mixed',
		cards: cards.slice(0, 1),
		children: createRawSnippet(() => ({ render: () => '<li>Kept</li>' }))
	});
	const region = page.getByRole('region', { name: 'Mixed' });
	await expect.element(region.getByRole('listitem').nth(1)).toHaveTextContent('Kept');
	expect(region.getByRole('listitem').elements()).toHaveLength(2);
});

it('draws only its children when it has no cards', async () => {
	render(Shelf, {
		title: 'Mine',
		children: createRawSnippet(() => ({ render: () => '<li>Only</li>' }))
	});
	expect(page.getByRole('region', { name: 'Mine' }).getByRole('listitem').elements()).toHaveLength(
		1
	);
});

it('bleeds to the page’s edges, and scrolls its last tile out from under what the page runs under', async () => {
	const body = document.body.style;
	body.setProperty('--bleed-start', '120px');
	body.setProperty('--bleed-end', '300px');
	onTestFinished(() => {
		body.removeProperty('--bleed-start');
		body.removeProperty('--bleed-end');
	});
	await page.viewport(900, 600);
	render(Shelf, {
		title: 'Recent',
		more: '/albums',
		cards: Array.from({ length: 12 }, (_, i) => ({ ...cards[0], id: `${i}`, title: `Album ${i}` }))
	});
	const list = page.getByRole('region', { name: 'Recent' }).getByRole('list').element();
	const style = getComputedStyle(list);
	expect(style.scrollPaddingLeft).toBe('120px');
	expect(style.scrollPaddingRight).toBe('300px');

	// The first tile starts where the page's content does.
	const edge = list.getBoundingClientRect();
	const first = list.querySelector('li')!.getBoundingClientRect();
	expect(first.left - edge.left).toBe(120);

	// The last scrolls to the end of the visible area, not under the panel.
	list.scrollLeft = list.scrollWidth;
	const last = list.querySelector('li:last-child')!.getBoundingClientRect();
	expect(last.right).toBe(list.getBoundingClientRect().right - 300);

	// The heading and Show all stay in the visible area.
	const room = list.getBoundingClientRect();
	const heading = page.getByRole('heading', { name: 'Recent' }).element().getBoundingClientRect();
	const showAll = page.getByRole('link', { name: 'Show all' }).element().getBoundingClientRect();
	expect(heading.left).toBeGreaterThanOrEqual(room.left + 120);
	expect(showAll.right).toBeLessThanOrEqual(room.right - 300);
});

it('leaves a wheel over it to the page, though a tile grows as it is pointed at', async () => {
	render(Shelf, { title: 'Recent', cards });
	const list = page.getByRole('region', { name: 'Recent' }).getByRole('list').element();
	await page.getByRole('listitem').first().hover();
	// Drawn grown, past the transition's end.
	await expect
		.poll(() => getComputedStyle(list.querySelector('li')!).transform)
		.toMatch(/^matrix\(1\.03,/);
	expect(getComputedStyle(list).overflowY).toBe('hidden');
	expect(list.scrollHeight).toBe(list.clientHeight);
});
