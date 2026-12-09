import { page } from 'vitest/browser';
import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Card } from '$lib/cards';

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

const { actionMenu } = await import('$lib/actions/menu.svelte');
const { default: CollectionView } = await import('./CollectionView.svelte');

const album = {
	type: 'album',
	id: '31',
	href: '/albums/31',
	title: 'Signal',
	subtitle: 'Aurora Lane',
	image: null
} as Card;

afterEach(() => {
	actionMenu.close();
});

for (const view of ['grid', 'list'] as const) {
	it(`opens a ${view} card’s menu on a right-click`, async () => {
		render(CollectionView, { cards: [album], view });
		await page.getByRole('link', { name: /Signal/ }).click({ button: 'right' });
		expect(actionMenu.current?.target).toEqual({ kind: 'card', card: album });
	});
}

const playlist = {
	...album,
	type: 'playlist',
	id: '7',
	title: 'Road Trip',
	shape: 'stack'
} as Card;

for (const view of ['grid', 'list'] as const) {
	it(`shows the outlines of a stacked ${view} card above its cover`, async () => {
		const { container } = render(CollectionView, { cards: [playlist], view });
		const art = container.querySelector('.art') as HTMLElement;
		// Each shadow is `color x y blur spread`; one that shows above the cover reaches higher
		// than it is spread inwards.
		const outlines = getComputedStyle(art)
			.boxShadow.split(/,\s*(?![^(]*\))/)
			.map((shadow) => (shadow.match(/-?\d+(?:\.\d+)?px/g) ?? []).map(parseFloat))
			.filter(([, y, , spread]) => y < 0 && -y > -spread);
		expect(outlines.length).toBe(2);
	});
}

it('gives a row a ⋯ and a tile none', async () => {
	const { container, rerender } = render(CollectionView, { cards: [album], view: 'list' });
	await expect.element(page.getByRole('button', { name: 'Actions for “Signal”' })).toBeVisible();
	await rerender({ cards: [album], view: 'grid' });
	expect(container.querySelectorAll('button.more')).toHaveLength(0);
	expect(page.getByRole('button', { name: /Actions for/ }).elements()).toHaveLength(0);
});
