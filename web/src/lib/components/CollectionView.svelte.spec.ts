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

const { prefs } = await import('$lib/prefs.svelte');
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
	prefs.view = 'grid';
	actionMenu.close();
});

for (const view of ['grid', 'list'] as const) {
	it(`opens a ${view} card’s menu on a right-click`, async () => {
		prefs.view = view;
		render(CollectionView, { cards: [album] });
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
		prefs.view = view;
		const { container } = render(CollectionView, { cards: [playlist] });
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
