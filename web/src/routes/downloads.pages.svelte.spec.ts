import { page } from 'vitest/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Playlist, TrackSummary } from '$lib/api/types';
import type { LibraryState } from '$lib/catalog/protocol';

// A detail page's ⋯ menu hands Download the page's own entity.

const at = vi.hoisted(() => ({
	data: { library: { id: '11' }, tagTypes: [] },
	url: new URL('https://jewelcase.test/')
}));
vi.mock('$app/state', () => ({ page: at }));
vi.mock('$app/navigation', () => ({ goto: async () => {} }));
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
		onDevice: () => true,
		onChanged: () => () => {},
		changes: 0,
		changedSince: () => false,
		query: async () => '{}',
		mutate: async () => {},
		waitForDevice: async () => true,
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
const queued = vi.hoisted(() =>
	vi.fn<(what: { tracks: () => Promise<{ id: string }[]> }) => void>()
);
vi.mock('$lib/queueing.svelte', async (actual) => ({
	...(await actual<typeof import('$lib/queueing.svelte')>()),
	addToQueue: async (what: Parameters<typeof queued>[0]) => queued(what)
}));
vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	listPlaylists: async () => ({ items: [], nextCursor: null, total: 0 })
}));

const { sender } = await import('$lib/sync/sender');
const { memoryEnv } = await import('$lib/sync/store');
const { connectivity } = await import('$lib/connectivity.svelte');
const { default: Album } = await import('./albums/[id]/+page.svelte');
const { default: Artist } = await import('./artists/[id]/+page.svelte');
const { default: Playlist } = await import('./playlists/[id]/+page.svelte');
const { default: Songs } = await import('./songs/+page.svelte');
const { player } = await import('$lib/player.svelte');
const { default: ActionMenu } = await import('$lib/components/menu/ActionMenu.svelte');

const track = (id: string, title: string) => ({
	id,
	title,
	artists: [{ id: '21', name: 'Aurora Lane' }],
	album: { id: '31', title: 'Signal', artists: [], image: null },
	discNumber: 1,
	trackNumber: Number(id),
	durationUs: 2_000_000,
	releaseDate: null,
	tags: {},
	explicit: false,
	audio: { codec: 'flac', lossless: true },
	availability: 'available',
	sortKeys: { title: title.toLowerCase(), artist: '', album: 'signal' },
	liked: false
});
const tracks = [track('1', 'Signal Part 1'), track('2', 'Signal Part 2')] as TrackSummary[];
const list = <T>(items: T[]) => ({ items, nextCursor: null, total: items.length });
const album = {
	id: '31',
	title: 'Signal',
	type: 'album',
	artists: [{ id: '21', name: 'Aurora Lane' }],
	image: null,
	releaseDate: '2023',
	tags: {},
	trackCount: 2,
	trackTotal: null,
	discCount: 1,
	discTotal: null,
	durationUs: 4_000_000
};
const artist = {
	id: '21',
	name: 'Aurora Lane',
	image: null,
	tags: {},
	trackCount: 2,
	albumCount: 1,
	appearanceCount: 1
};
const playlist = {
	id: 'p1',
	libraryId: '11',
	title: 'Road Trip',
	description: null,
	image: null,
	kind: 'saved',
	trackCount: 2,
	durationUs: 4_000_000,
	pinned: false,
	version: 1
} as unknown as Playlist;
const sorted = { sort: 'album', order: 'asc' };

/** Each page, rendered with the data its load gives it. */
const pages = [
	[
		'album',
		'album',
		'31',
		() => render(Album, { data: { lib: '11', since: 0, album, tracks } } as never)
	],
	[
		'artist',
		'artist',
		'21',
		() =>
			render(Artist, {
				data: {
					lib: '11',
					since: 0,
					artist,
					appearances: list([]),
					albums: list([]),
					songs: sorted,
					tracks: list(tracks)
				}
			} as never)
	],
	[
		'playlist',
		'playlist',
		'p1',
		() =>
			render(Playlist, {
				data: {
					lib: '11',
					since: 0,
					loaded: {
						playlist,
						items: tracks.map((t) => ({ track: t, addedAt: '2026-01-01T00:00:00Z' }))
					}
				}
			} as never)
	]
] as const;

beforeEach(async () => {
	await page.viewport(1280, 800);
	render(ActionMenu);
	connectivity.setWorkOffline(true);
	sender.start('1', { env: memoryEnv() });
	pin.mockResolvedValue();
	unpin.mockResolvedValue();
});

afterEach(() => {
	sender.stop();
	connectivity.setWorkOffline(false);
	vi.resetAllMocks();
	libraries['11'] = { onDevice: true, applying: false, indexed: true, downloads: 'ok' };
});

for (const [name, kind, id, show] of pages) {
	it(`the ${name} page's ⋯ menu downloads its ${kind} and removes the download, and its header has no Download`, async () => {
		show();
		const menu = page.getByRole('button', { name: /^Actions for / }).first();
		expect(page.getByRole('button', { name: 'Download' }).elements()).toHaveLength(0);
		await menu.click();
		await page.getByRole('menuitem', { name: 'Download', exact: true }).click();
		expect(pin).toHaveBeenCalledExactlyOnceWith(kind, '11', id);

		await menu.click();
		await page.getByRole('menuitem', { name: 'Remove download' }).click();
		expect(unpin).toHaveBeenCalledExactlyOnceWith(kind, '11', id);
	});

	it(`the ${name} page's Download is disabled, with the reason said, for a library the device cannot keep`, async () => {
		libraries['11'] = { ...libraries['11'], onDevice: false, noRoom: { need: 9, free: 1 } };
		show();
		await page
			.getByRole('button', { name: /^Actions for / })
			.first()
			.click();
		const item = page.getByRole('menuitem', { name: 'Download', exact: true });
		await expect.element(item).toHaveAttribute('aria-disabled', 'true');
		await expect.element(item).toHaveAccessibleDescription(/no room on this device/);
	});
}

it('the artist page’s Albums and Appears On follow one Cards/List toggle', async () => {
	const { prefs } = await import('$lib/prefs.svelte');
	prefs.setView('album', 'grid');
	render(Artist, {
		data: {
			lib: '11',
			since: 0,
			artist,
			appearances: list([{ ...album, id: '32', title: 'Guest Spot' }]),
			albums: list([album]),
			songs: sorted,
			tracks: list(tracks)
		}
	} as never);
	const appears = page.getByRole('region', { name: 'Appears On' });
	await expect.element(appears.getByRole('list')).toHaveClass(/grid/);
	await page
		.getByRole('region', { name: 'Albums' })
		.getByRole('button', { name: 'List view' })
		.click();
	await expect.element(appears.getByRole('list')).toHaveClass(/list/);
	prefs.setView('album', 'grid');
});

it('the Songs page, filtered, is a view of the library and offers no download of it', async () => {
	render(Songs, {
		data: {
			lib: '11',
			since: 0,
			sort: null,
			filter: { all: ['genre:Ambient'], any: [] },
			query: { sort: 'dateAdded', order: 'desc' },
			tracks: list(tracks)
		}
	} as never);
	await page
		.getByRole('button', { name: /^Actions for / })
		.first()
		.click();
	await expect.element(page.getByRole('menuitem', { name: 'Queue next' })).toBeVisible();
	expect(page.getByRole('button', { name: 'Download' }).elements()).toHaveLength(0);
	expect(page.getByRole('menuitem', { name: /Download/ }).elements()).toHaveLength(0);
});

it('a filtered album still downloads the album, not the songs shown', async () => {
	at.url = new URL('https://jewelcase.test/albums/31?tag=genre:Ambient');
	render(Album, { data: { lib: '11', since: 0, album, tracks } } as never);
	await page.getByRole('button', { name: /^Actions for “Signal”/ }).click();
	await page.getByRole('menuitem', { name: 'Download', exact: true }).click();
	expect(pin).toHaveBeenCalledExactlyOnceWith('album', '11', '31');
	at.url = new URL('https://jewelcase.test/');
});

it("a filtered album's ⋯ queues only the songs shown", async () => {
	at.url = new URL('https://jewelcase.test/albums/31?tagAll=30');
	const calm = { ...tracks[1], tags: { genre: [{ id: '30', name: 'Ambient' }] } };
	render(Album, { data: { lib: '11', since: 0, album, tracks: [tracks[0], calm] } } as never);
	await page.getByRole('button', { name: /^Actions for “Signal”/ }).click();
	await page.getByRole('menuitem', { name: 'Queue next' }).click();
	expect((await queued.mock.calls[0][0].tracks()).map((t) => t.id)).toEqual(['2']);
	at.url = new URL('https://jewelcase.test/');
});

it("a filtered album's ⋯ plays only the songs shown", async () => {
	at.url = new URL('https://jewelcase.test/albums/31?tagAll=30');
	const play = vi.spyOn(player, 'play').mockResolvedValue(undefined as never);
	const calm = { ...tracks[1], tags: { genre: [{ id: '30', name: 'Ambient' }] } };
	render(Album, { data: { lib: '11', since: 0, album, tracks: [tracks[0], calm] } } as never);
	await page.getByRole('button', { name: /^Actions for “Signal”/ }).click();
	await page.getByRole('menuitem', { name: 'Play', exact: true }).click();
	expect(play.mock.calls[0][0].map((t) => t.id)).toEqual(['2']);
	play.mockRestore();
	at.url = new URL('https://jewelcase.test/');
});

it('the Songs page downloads the library from its ⋯ menu, and has no Download button', async () => {
	render(Songs, {
		data: {
			lib: '11',
			since: 0,
			sort: null,
			filter: { all: [], any: [] },
			query: { sort: 'dateAdded', order: 'desc' },
			tracks: list(tracks)
		}
	} as never);
	const menu = page.getByRole('button', { name: /^Actions for / }).first();
	expect(page.getByRole('button', { name: 'Download' }).elements()).toHaveLength(0);
	await menu.click();
	await page.getByRole('menuitem', { name: 'Download', exact: true }).click();
	expect(pin).toHaveBeenCalledExactlyOnceWith('library', '11', '11');

	await menu.click();
	await page.getByRole('menuitem', { name: 'Remove download' }).click();
	expect(unpin).toHaveBeenCalledExactlyOnceWith('library', '11', '11');
});

/** The playlist page, rendered as `playlist` with `count` songs, and its ⋯ menu opened. */
async function openPlaylistMenu(overrides: Partial<Playlist>, count = tracks.length) {
	const shown = { ...playlist, ...overrides, trackCount: count };
	render(Playlist, {
		data: {
			lib: '11',
			since: 0,
			loaded: {
				playlist: shown,
				items: tracks.slice(0, count).map((t) => ({ track: t, addedAt: '2026-01-01T00:00:00Z' }))
			}
		}
	} as never);
	await page
		.getByRole('button', { name: /^Actions for / })
		.first()
		.click();
}

it('a playlist’s ⋯ menu ends with Edit details and Delete playlist, and Delete leaves it with Undo', async () => {
	const { deleted } = await import('$lib/deletions.svelte');
	deleted.clear();
	await openPlaylistMenu({});
	const items = page.getByRole('menuitem').elements();
	expect(items.at(-2)?.textContent).toContain('Edit details');
	expect(items.at(-1)?.textContent).toContain('Delete playlist');

	await page.getByRole('menuitem', { name: 'Delete playlist' }).click();
	expect(deleted.has('p1')).toBe(true);
	expect(page.getByRole('dialog').elements()).toHaveLength(0);
});

it('Liked Songs offers no Edit details, and Delete asks before unliking the songs in it', async () => {
	const { deleted } = await import('$lib/deletions.svelte');
	deleted.clear();
	await openPlaylistMenu({ kind: 'liked' });
	expect(page.getByRole('menuitem', { name: 'Edit details' }).elements()).toHaveLength(0);

	await page.getByRole('menuitem', { name: 'Delete playlist' }).click();
	await expect.element(page.getByRole('dialog', { name: 'Delete Liked Songs?' })).toBeVisible();
	expect(deleted.has('p1')).toBe(false);

	await page.getByRole('button', { name: 'Delete', exact: true }).click();
	expect(deleted.has('p1')).toBe(true);
});

it('an empty Liked Songs is deleted without asking, its menu holding only Delete playlist', async () => {
	const { deleted } = await import('$lib/deletions.svelte');
	deleted.clear();
	await openPlaylistMenu({ kind: 'liked' }, 0);
	expect(
		page
			.getByRole('menuitem')
			.elements()
			.map((el) => el.textContent?.trim())
	).toEqual(['Delete playlist']);

	await page.getByRole('menuitem', { name: 'Delete playlist' }).click();
	expect(deleted.has('p1')).toBe(true);
	expect(page.getByRole('dialog').elements()).toHaveLength(0);
});
