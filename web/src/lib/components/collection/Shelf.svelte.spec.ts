import { page } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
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
