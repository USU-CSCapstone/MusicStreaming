import { page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { TrackSummary } from '$lib/api/types';
import type { Card } from '$lib/cards';
import type { LibraryState } from '$lib/catalog/protocol';
import type { Target } from '$lib/actions/target';

// The actions menu and the surfaces that open it hand Download the entity they stand for.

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
vi.mock('$lib/catalog/client.svelte', () => ({
	catalog: {
		libraries,
		changes: 0,
		onChanged: () => () => {},
		changedSince: () => false,
		setStreaming: () => {}
	}
}));
const pin = vi.hoisted(() => vi.fn<(...args: string[]) => Promise<void>>());
const unpin = vi.hoisted(() => vi.fn<(...args: string[]) => Promise<void>>());
vi.mock('$lib/downloads/downloads.svelte', async (actual) => ({
	...(await actual<typeof import('$lib/downloads/downloads.svelte')>()),
	pin,
	unpin
}));
vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	listPlaylists: async () => ({ items: [], nextCursor: null, total: 0 })
}));

const { view } = await import('$lib/adding.svelte');
const { actionMenu } = await import('$lib/actions/menu.svelte');
const { default: CollectionView } = await import('./CollectionView.svelte');
const { default: TrackList } = await import('./TrackList.svelte');
const { default: ActionMenu } = await import('./menu/ActionMenu.svelte');

const track = (id: string, title: string): TrackSummary =>
	({
		id,
		title,
		artists: [{ id: '21', name: 'Aurora Lane' }],
		album: { id: '31', title: 'Signal', artists: [], image: null },
		discNumber: 1,
		trackNumber: Number(id),
		durationUs: 2_000_000,
		releaseDate: '2023',
		tags: {},
		explicit: false,
		audio: { codec: 'flac', lossless: true },
		availability: 'available',
		sortKeys: { title: title.toLowerCase(), artist: 'aurora lane', album: 'signal' },
		liked: false
	}) as TrackSummary;
const rows = [track('1', 'Signal Part 1'), track('2', 'Signal Part 2')];
const card = (type: Card['type'], id: string, title: string): Card => ({
	type,
	count: 3,
	id,
	href: `/${type}s/${id}`,
	title,
	subtitle: '',
	image: null,
	icon: type === 'artist' ? 'artist' : type === 'album' ? 'album' : 'playlist',
	shape: type === 'artist' ? 'circle' : 'square'
});

const download = () => page.getByRole('menuitem', { name: /^Download/ });
const remove = () => page.getByRole('menuitem', { name: 'Remove download' });

beforeEach(async () => {
	await page.viewport(1280, 800);
	render(ActionMenu);
	pin.mockResolvedValue();
	unpin.mockResolvedValue();
});

afterEach(() => {
	vi.resetAllMocks();
});

/** Opens `target`'s menu beside a button, in the shell's one menu. */
function menu(target: Target) {
	actionMenu.open(target, document.body.appendChild(document.createElement('button')));
}

it('offers Download and Remove download for one song, reached by the arrow keys and used with Enter', async () => {
	const song = { kind: 'track', track: rows[1] } as const;
	menu(song);
	await expect.element(page.getByRole('menuitem').first()).toHaveFocus();
	const items = page.getByRole('menuitem');
	const names = items.elements().map((el) => el.textContent?.trim());
	expect(names.some((n) => n?.startsWith('Download'))).toBe(true);

	// Walk down to Download with the arrow keys, as a keyboard user would.
	for (
		let i = 0;
		i < names.length && !document.activeElement?.textContent?.includes('Download');
		i++
	)
		await userEvent.keyboard('{ArrowDown}');
	await expect.element(download()).toHaveFocus();
	await userEvent.keyboard('{Enter}');
	expect(pin).toHaveBeenCalledWith('track', '11', '2');
	expect(actionMenu.current).toBeNull();

	menu(song);
	await remove().click();
	expect(unpin).toHaveBeenCalledWith('track', '11', '2');
});

it('offers the entity it is given, and nothing for a selection or a view that is no entity', async () => {
	menu({
		kind: 'view',
		label: 'all songs',
		adding: view('all songs', 4, { type: 'library' } as never),
		pin: { kind: 'library', id: '11' }
	});
	await download().click();
	expect(pin).toHaveBeenLastCalledWith('library', '11', '11');

	menu({ kind: 'tracks', tracks: rows });
	await expect.element(page.getByRole('menuitem', { name: 'Queue next' })).toBeVisible();
	expect(download().elements()).toHaveLength(0);
	expect(remove().elements()).toHaveLength(0);
});

it('shows Download disabled with the reason in the menu of a library the device cannot keep', async () => {
	libraries['11'] = { ...libraries['11'], downloads: 'unavailable' };
	menu({ kind: 'track', track: rows[0] });
	await expect.element(download()).toHaveAttribute('aria-disabled', 'true');
	await expect.element(download()).toHaveAccessibleDescription(/can’t be kept/);
	libraries['11'] = { ...libraries['11'], downloads: 'ok' };
});

it('opens the menu of a song row with the song as the entity', async () => {
	render(TrackList, { tracks: rows });
	await page.getByRole('button', { name: 'Actions for Signal Part 2' }).click();
	await download().click();
	expect(pin).toHaveBeenLastCalledWith('track', '11', '2');
});

/** A row's ⋯, or a right-click on a tile, which has none. */
const openMenu = (view_: 'grid' | 'list', name: string) =>
	view_ === 'list'
		? page.getByRole('button', { name: `Actions for “${name}”` }).click()
		: page.getByRole('link', { name: new RegExp(name) }).click({ button: 'right' });

for (const view_ of ['grid', 'list'] as const) {
	it(`opens the menu of a ${view_} card with the album, artist or playlist as the entity`, async () => {
		render(CollectionView, {
			view: view_,
			cards: [
				card('album', '31', 'Signal'),
				card('artist', '21', 'Aurora Lane'),
				card('playlist', 'p1', 'Road Trip')
			]
		});
		for (const [name, kind, id] of [
			['Signal', 'album', '31'],
			['Aurora Lane', 'artist', '21'],
			['Road Trip', 'playlist', 'p1']
		]) {
			await openMenu(view_, name);
			await download().click();
			expect(pin).toHaveBeenLastCalledWith(kind, '11', id);
			await openMenu(view_, name);
			await remove().click();
			expect(unpin).toHaveBeenLastCalledWith(kind, '11', id);
		}
	});
}
