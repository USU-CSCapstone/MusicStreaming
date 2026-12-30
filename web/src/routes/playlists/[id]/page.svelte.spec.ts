import { page } from 'vitest/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Playlist, PlaylistItem, TrackSummary } from '$lib/api/types';

vi.mock('$app/state', () => ({
	page: {
		url: new URL('https://jewelcase.test/playlists/p1'),
		data: { library: { id: '11' }, tagTypes: [] }
	}
}));
vi.mock('$app/navigation', () => ({ goto: async () => {} }));
vi.mock('$lib/catalog/client.svelte', () => ({
	catalog: {
		libraries: { '11': { onDevice: true, applying: false, indexed: true, downloads: 'ok' } },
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

const { sender } = await import('$lib/sync/sender');
const { memoryEnv } = await import('$lib/sync/store');
const { connectivity } = await import('$lib/connectivity.svelte');
const { EditablePlaylist } = await import('$lib/playlist.svelte');
const { deleted } = await import('$lib/deletions.svelte');
const { default: ActionMenu } = await import('$lib/components/menu/ActionMenu.svelte');
const { default: Playlist } = await import('./+page.svelte');

/** Track number `n` of the album Signal. */
const track = (n: number): TrackSummary =>
	({
		id: String(n),
		title: `Track ${n}`,
		artists: [{ id: '21', name: 'Aurora Lane' }],
		album: { id: '31', title: 'Signal', artists: [], image: null },
		discNumber: 1,
		trackNumber: n,
		durationUs: 2_000_000,
		releaseDate: null,
		tags: {},
		explicit: false,
		audio: { codec: 'flac', lossless: true },
		availability: 'available',
		sortKeys: { title: `track ${n}`, artist: '', album: 'signal' },
		liked: false
	}) as TrackSummary;
/** Track `n` as a playlist item. */
const item = (n: number): PlaylistItem => ({
	track: track(n),
	addedAt: '2026-01-01T00:00:00.000Z'
});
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

beforeEach(() => {
	connectivity.setWorkOffline(true);
	deleted.clear();
});
afterEach(() => {
	sender.stop();
	connectivity.setWorkOffline(false);
});

it('shows the playlist as the device has it, an edit made offline once, not again over it', async () => {
	const device = { apply: async () => {}, rebase: async () => {}, confirmed: async () => {} };
	sender.start('1', { env: memoryEnv(), device });
	// An edit made on an earlier visit, which the device's copy holds, still to be sent.
	const before = new EditablePlaylist(fetch, { playlist, items: [item(1), item(2)] });
	before.edit({ ops: [{ op: 'add', items: [{ type: 'track', id: '9' }] }] }, [track(9)]);
	await sender.idle();

	render(Playlist, {
		data: {
			lib: '11',
			loaded: {
				playlist: { ...playlist, version: 2, trackCount: 3 },
				items: [item(1), item(2), item(9)]
			}
		}
	} as never);
	await expect.element(page.getByText('Track 9')).toBeVisible();
	await expect.element(page.getByText('3 songs')).toBeVisible();
	expect(page.getByText('Track 9').elements()).toHaveLength(1);
});

/** The playlist page, rendered as `playlist` with `count` songs, and its ⋯ menu opened. */
async function openPlaylistMenu(overrides: Partial<Playlist>, count = 2) {
	const shown = { ...playlist, ...overrides, trackCount: count };
	sender.start('1', { env: memoryEnv() });
	render(ActionMenu);
	render(Playlist, {
		data: {
			lib: '11',
			since: 0,
			loaded: {
				playlist: shown,
				items: [item(1), item(2)].slice(0, count)
			}
		}
	} as never);
	await page
		.getByRole('button', { name: /^Actions for / })
		.first()
		.click();
}

it('a playlist’s ⋯ menu ends with Edit details and Delete playlist, and Delete leaves it with Undo', async () => {
	await openPlaylistMenu({});
	const items = page.getByRole('menuitem').elements();
	expect(items.at(-2)?.textContent).toContain('Edit details');
	expect(items.at(-1)?.textContent).toContain('Delete playlist');

	await page.getByRole('menuitem', { name: 'Delete playlist' }).click();
	expect(deleted.has('p1')).toBe(true);
	expect(page.getByRole('dialog').elements()).toHaveLength(0);
});

it('Liked Songs offers no Edit details, and Delete asks before unliking the songs in it', async () => {
	await openPlaylistMenu({ kind: 'liked' });
	expect(page.getByRole('menuitem', { name: 'Edit details' }).elements()).toHaveLength(0);

	await page.getByRole('menuitem', { name: 'Delete playlist' }).click();
	await expect.element(page.getByRole('dialog', { name: 'Delete Liked Songs?' })).toBeVisible();
	expect(deleted.has('p1')).toBe(false);

	await page.getByRole('button', { name: 'Delete', exact: true }).click();
	expect(deleted.has('p1')).toBe(true);
});

it('an empty Liked Songs is deleted without asking, its menu holding only Delete playlist', async () => {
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

it.each([
	['a saved playlist’s title is pressed to rename it in place', {}, 1],
	['Liked Songs’ title is plain text, as it cannot be renamed', { kind: 'liked' }, 0]
] as const)('%s', async (_, overrides, buttons) => {
	render(Playlist, {
		data: {
			lib: '11',
			since: 0,
			loaded: { playlist: { ...playlist, ...overrides }, items: [item(1), item(2)] }
		}
	} as never);
	const heading = page.getByRole('heading', { level: 1 });
	await expect.element(heading).toBeVisible();
	expect(heading.getByRole('button').elements()).toHaveLength(buttons);
	expect(heading.getByRole('textbox').elements()).toHaveLength(0);
});
