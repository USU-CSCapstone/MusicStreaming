import { page } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { goto } from '$app/navigation';
import type { Adding } from '$lib/adding.svelte';
import type { Playlist, TrackSummary } from '$lib/api/types';

// Choosing a playlist for songs, with the server's playlists and the adding itself faked.

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
vi.mock('$app/paths', () => ({
	base: '',
	assets: '',
	asset: (file: string) => file,
	resolve: (path: string, params: Record<string, string> = {}) =>
		path.replace(/\[(\w+)\]/g, (_, key) => params[key]),
	resolveRoute: (path: string) => path,
	match: async () => null
}));
const fake = vi.hoisted(() => ({
	repeated: [] as string[],
	added: [] as { playlist: string; only?: string[] }[],
	created: [] as { title: string; label: string }[]
}));
vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	listPlaylists: async () => ({
		items: [
			{ id: 'liked', libraryId: '11', kind: 'liked', title: 'Liked Songs', trackCount: 4 },
			{ id: 'p1', libraryId: '11', kind: 'user', title: 'Road Trip', trackCount: 2 }
		],
		nextCursor: null,
		total: 2
	})
}));
vi.mock('$lib/adding.svelte', async (actual) => ({
	...(await actual<typeof import('$lib/adding.svelte')>()),
	alreadyIn: async () => fake.repeated,
	addTo: async (_f: unknown, playlist: Playlist, _what: Adding, only?: TrackSummary[]) =>
		void fake.added.push({ playlist: playlist.title, only: only?.map((t) => t.id) }),
	newPlaylist: async (_l: string, details: { title: string }, what: Adding) => {
		fake.created.push({ title: details.title, label: what.label });
		return { id: 'new', open: true };
	}
}));

const { songs } = await import('$lib/adding.svelte');
const { toaster } = await import('$lib/toast.svelte');
const { default: PlaylistPicker } = await import('./PlaylistPicker.svelte');

const track = (id: string, title: string) => ({ id, title }) as TrackSummary;
const three = [track('1', 'Signal Part 1'), track('2', 'Signal Part 2'), track('3', 'Remix')];
const dialog = () => page.getByRole('dialog', { name: 'Already in this playlist' });

/** The picker for `tracks`, and what it calls when it is done. */
function pick(tracks: TrackSummary[]) {
	const ondone = vi.fn();
	render(PlaylistPicker, { what: songs(tracks), libraryId: '11', ondone });
	return ondone;
}

beforeEach(() => {
	fake.repeated = [];
	fake.added.length = 0;
	fake.created.length = 0;
});

afterEach(() => toaster.dismiss());

describe('PlaylistPicker.svelte', () => {
	it.each([
		['Road Trip', 'holds none of them', []],
		['Liked Songs', 'is Liked Songs, which skips what it holds', ['1']]
	])('adds at once to %s, which %s', async (title, _, repeated) => {
		fake.repeated = repeated;
		const ondone = pick([three[0]]);
		await page.getByRole('menuitem', { name: new RegExp(`^${title}`) }).click();
		expect(fake.added).toEqual([{ playlist: title, only: undefined }]);
		expect(ondone).toHaveBeenCalledOnce();
		await expect.element(dialog()).not.toBeInTheDocument();
	});

	it('warns that a song is already there, and adds it again only if asked', async () => {
		fake.repeated = ['1'];
		const ondone = pick([three[0]]);
		await page.getByRole('menuitem', { name: /^Road Trip/ }).click();
		await expect
			.element(dialog())
			.toHaveTextContent('“Signal Part 1” is already in “Road Trip”. Add it anyway?');
		await expect
			.element(dialog().getByRole('button', { name: 'Skip duplicates' }))
			.not.toBeInTheDocument();
		await dialog().getByRole('button', { name: 'Cancel' }).click();
		expect(fake.added).toEqual([]);
		expect(ondone).toHaveBeenCalledOnce();
	});

	it('adds a song already there when asked to anyway', async () => {
		fake.repeated = ['1'];
		pick([three[0]]);
		await page.getByRole('menuitem', { name: /^Road Trip/ }).click();
		await dialog().getByRole('button', { name: 'Add anyway' }).click();
		expect(fake.added).toEqual([{ playlist: 'Road Trip', only: undefined }]);
	});

	it('skips the songs of a selection already there, if asked', async () => {
		fake.repeated = ['2'];
		const ondone = pick(three);
		await page.getByRole('menuitem', { name: /^Road Trip/ }).click();
		await expect
			.element(dialog())
			.toHaveTextContent('1 of these 3 songs is already in “Road Trip”. Add them anyway?');
		await dialog().getByRole('button', { name: 'Skip duplicates' }).click();
		await vi.waitFor(() =>
			expect(fake.added).toEqual([{ playlist: 'Road Trip', only: ['1', '3'] }])
		);
		expect(ondone).toHaveBeenCalledOnce();
	});

	it('makes a new playlist holding the songs, with the default title and no questions, and opens it for naming', async () => {
		const ondone = pick([three[0]]);
		await page.getByRole('menuitem', { name: 'New playlist' }).click();
		await vi.waitFor(() => expect(ondone).toHaveBeenCalledOnce());
		expect(page.getByRole('dialog').elements()).toHaveLength(0);
		expect(fake.created).toEqual([{ title: 'New playlist', label: '“Signal Part 1”' }]);
		// Opened for naming, as the New playlist buttons do.
		expect(goto).toHaveBeenCalledWith('/playlists/new');
		const { takeNaming } = await import('$lib/new-playlist.svelte');
		expect(takeNaming('new')).toBe(true);
	});
});
