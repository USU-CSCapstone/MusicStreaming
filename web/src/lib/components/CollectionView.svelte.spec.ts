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
