import { page } from 'vitest/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { TrackSummary } from '$lib/api/types';
import type { DownloadStatus } from '$lib/catalog/protocol';
import { connectivity } from '$lib/connectivity.svelte';

// What a row says of a song the device cannot play from the server, and which rows play.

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
/** What the device says of each song, by ID. */
const said = vi.hoisted(() => ({}) as Record<string, DownloadStatus>);
vi.mock('$lib/catalog/client.svelte', () => ({
	catalog: {
		libraries: {},
		changes: 0,
		progress: null,
		onChanged: () => () => {},
		changedSince: () => false,
		setStreaming: () => {},
		download: async (ask: { ids: string[] }) =>
			JSON.stringify(ask.ids.filter((id) => said[id]).map((id) => said[id]))
	}
}));

const { player } = await import('$lib/player.svelte');
const { default: TrackList } = await import('./TrackList.svelte');

const track = (id: string, availability: 'available' | 'missing' = 'available'): TrackSummary =>
	({
		id,
		title: `Song ${id}`,
		artists: [{ id: '21', name: 'Aurora Lane' }],
		album: { id: '31', title: 'Signal', artists: [], image: null },
		discNumber: 1,
		trackNumber: 1,
		durationUs: 2_000_000,
		releaseDate: '2023',
		tags: {},
		explicit: false,
		audio: { codec: 'flac', lossless: true },
		availability,
		sortKeys: { title: `song ${id}`, artist: 'aurora lane', album: 'signal' },
		liked: false
	}) as TrackSummary;
const status = (id: string, held: boolean): DownloadStatus => ({
	id,
	pinned: false,
	total: 1,
	wanted: held ? 1 : 0,
	done: held ? 1 : 0,
	active: 0,
	unplayable: 0
});
/** The row of song `id`, read afresh as it changes. */
const row = (id: string) =>
	[...document.querySelectorAll<HTMLElement>('li.track')].find((li) =>
		li.textContent?.includes(`Song ${id}`)
	)!;
const words = (id: string) => row(id)?.textContent ?? '';
/** Whether song `id`'s row offers to play it. */
const playable = (id: string) => row(id).querySelector('button.play') !== null;
/** A double click on song `id`'s row, which plays it if it can. */
const dblclick = (id: string) =>
	row(id).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
const NOT_HERE = 'Not on this device';
const GONE = 'No longer in the library';

beforeEach(async () => {
	await page.viewport(1280, 600);
	connectivity.setWorkOffline(true);
	vi.spyOn(player, 'play').mockImplementation(() => {});
});

afterEach(() => {
	connectivity.setWorkOffline(false);
	connectivity.reach();
	for (const id of Object.keys(said)) delete said[id];
	vi.restoreAllMocks();
});

/** Draws songs `a` to `d`: the device holds `a` and `c`, and `c` and `d` are lost to the server. */
async function mixed(ids: [string, string, string, string]) {
	const [a, b, c, d] = ids;
	for (const [id, held] of [
		[a, true],
		[b, false],
		[c, true],
		[d, false]
	] as const)
		said[id] = status(id, held);
	render(TrackList, {
		list: 'songs',
		tracks: [track(a), track(b), track(c, 'missing'), track(d, 'missing')]
	});
	// Every answer is in once the held song the server lost no longer looks lost.
	await expect.poll(() => row(c).className).not.toContain('missing');
}

it('says offline that a song is not on this device, and that one the server lost is no longer in the library, and plays neither', async () => {
	await mixed(['a1', 'b1', 'c1', 'd1']);
	await expect.poll(() => words('b1')).toContain(NOT_HERE);
	expect(words('b1')).not.toContain(GONE);
	expect(words('d1')).toContain(GONE);
	expect(words('d1')).not.toContain(NOT_HERE);
	expect(row('b1').className).toContain('absent');
	expect(row('d1').className).toContain('missing');
	expect(playable('b1')).toBe(false);
	expect(playable('d1')).toBe(false);

	dblclick('b1');
	dblclick('d1');
	expect(player.play).not.toHaveBeenCalled();
});

it('keeps playable a song the server lost whose file the device holds, and says it is no longer in the library', async () => {
	await mixed(['a2', 'b2', 'c2', 'd2']);
	expect(words('c2')).toContain(GONE);
	expect(playable('c2')).toBe(true);
	expect(words('a2')).not.toContain(NOT_HERE);

	dblclick('c2');
	expect(player.play).toHaveBeenCalledExactlyOnceWith(
		expect.anything(),
		2,
		expect.anything(),
		undefined,
		true
	);
});

it('says a song the server lost is downloaded only while the device holds its file, pinned or not', async () => {
	said.e1 = { ...status('e1', false), pinned: true, total: 0 };
	said.f1 = status('f1', true);
	render(TrackList, { list: 'songs', tracks: [track('e1', 'missing'), track('f1', 'missing')] });
	await expect.poll(() => row('f1').className).not.toContain('missing');

	expect(words('f1')).toContain('Downloaded');
	expect(words('e1')).toContain(GONE);
	expect(words('e1')).not.toContain('Downloaded');
});

it('plays an absent row again once the device is no longer blocked, with no reload', async () => {
	await mixed(['a3', 'b3', 'c3', 'd3']);
	await expect.poll(() => words('b3')).toContain(NOT_HERE);

	connectivity.setWorkOffline(false);
	await expect.poll(() => words('b3')).not.toContain(NOT_HERE);
	expect(playable('b3')).toBe(true);
	dblclick('b3');
	expect(player.play).toHaveBeenCalledExactlyOnceWith(
		expect.anything(),
		1,
		expect.anything(),
		undefined,
		false
	);
});

it('does not say a song is not on this device while the server is unreachable and the browser is online, until the player’s third try finds it gone, and again once it answers', async () => {
	connectivity.setWorkOffline(false);
	connectivity.lose();
	connectivity.miss();
	connectivity.miss();
	await mixed(['a4', 'b4', 'c4', 'd4']);
	expect(words('b4')).not.toContain(NOT_HERE);
	expect(playable('b4')).toBe(true);

	connectivity.miss();
	await expect.poll(() => words('b4')).toContain(NOT_HERE);
	expect(playable('b4')).toBe(false);
	expect(words('a4')).not.toContain(NOT_HERE);

	connectivity.reach();
	await expect.poll(() => words('b4')).not.toContain(NOT_HERE);
	expect(playable('b4')).toBe(true);
});
