import { page } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { DownloadStatus } from '$lib/catalog/protocol';
import { connectivity } from '$lib/connectivity.svelte';
import type {
	AlbumSummary,
	ArtistSummary,
	PlayContext,
	Playlist,
	Tag,
	TrackSummary
} from '$lib/api/types';

vi.mock('$app/state', () => ({
	page: {
		data: { library: { id: '1' }, tagTypes: [{ key: 'genre', tagCount: 3 }] },
		url: new URL('https://jewelcase.test/search')
	}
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
		mutate: async () => {},
		download: async (ask: { ids: string[] }) =>
			JSON.stringify(ask.ids.filter((id) => said[id]).map((id) => said[id]))
	}
}));
const fake = vi.hoisted(() => ({
	plays: [] as unknown[][],
	listed: [] as Record<string, unknown>[],
	tracks: (async () => ({ items: [], nextCursor: null, total: 0 })) as () => Promise<unknown>,
	items: (async () => ({ items: [], nextCursor: null, total: 0 })) as () => Promise<unknown>
}));
vi.mock('$lib/player.svelte', () => ({
	player: { play: (...args: unknown[]) => void fake.plays.push(args) }
}));
vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	listTracks: (_f: unknown, _l: string, query: Record<string, unknown>) => {
		fake.listed.push(query);
		return fake.tracks();
	},
	listPlaylists: async () => ({ items: [], nextCursor: null, total: 0 }),
	hideTrack: async () => {},
	unhideTrack: async () => {},
	listPlaylistItems: (_f: unknown, _l: string, id: string) => {
		fake.listed.push({ playlistId: id });
		return fake.items();
	}
}));

const { marks } = await import('$lib/marks.svelte');
const { sender } = await import('$lib/sync/sender');
const { memoryEnv } = await import('$lib/sync/store');
const { toaster } = await import('$lib/toast.svelte');
const { default: TopResult } = await import('./TopResult.svelte');
const { default: ActionMenu } = await import('./menu/ActionMenu.svelte');

const track = (id: string, title: string) =>
	({
		id,
		title,
		artists: [{ id: '21', name: 'Weezer' }],
		album: { id: '31', title: 'Blue Album', artists: [], image: null },
		availability: 'available',
		liked: false
	}) as unknown as TrackSummary;
const album = {
	id: '31',
	title: 'Blue Album',
	artists: [{ id: '21', name: 'Weezer' }],
	releaseDate: '1994-05-10',
	image: null,
	trackCount: 10
} as unknown as AlbumSummary;
const artist = {
	id: '21',
	name: 'Weezer',
	image: null,
	albumCount: 3,
	trackCount: 30
} as unknown as ArtistSummary;

const context: PlayContext = { type: 'search', query: 'say it', section: 'tracks' };
const from = { recipe: { type: 'search' as const, q: 'say it' }, total: 4 };

beforeEach(() => {
	marks.clear();
	fake.plays.length = 0;
	fake.listed.length = 0;
	fake.tracks = async () => ({ items: [], nextCursor: null, total: 0 });
	fake.items = async () => ({ items: [], nextCursor: null, total: 0 });
});

afterEach(() => {
	toaster.dismiss();
	connectivity.setWorkOffline(false);
	connectivity.reach();
	for (const id of Object.keys(said)) delete said[id];
});

const status = (id: string, held: boolean): DownloadStatus => ({
	id,
	pinned: false,
	total: 1,
	wanted: held ? 1 : 0,
	done: held ? 1 : 0,
	active: 0,
	unplayable: 0
});
const NOT_HERE = 'Not on this device';
const GONE = 'No longer in the library';
const lost = (id: string, title: string) =>
	({ ...track(id, title), availability: 'missing' }) as TrackSummary;
const lyricOf = (song: TrackSummary) => ({
	track: song,
	line: { text: "Say it ain't so", startMs: 0 },
	before: [],
	after: []
});

const playlist = {
	id: '61',
	kind: 'saved',
	title: 'Road Trip',
	image: null,
	trackCount: 3
} as unknown as Playlist;
const tag = {
	id: '30',
	type: 'genre',
	name: 'Rock',
	trackCount: 12,
	albumCount: 2,
	artistCount: 1
} as unknown as Tag;

describe('TopResult.svelte', () => {
	beforeEach(async () => {
		await page.viewport(1280, 800);
		render(ActionMenu);
	});

	it('plays a track first of the search’s songs, and keeps the search', async () => {
		const acted = vi.fn();
		const song = track('5', "Say It Ain't So");
		render(TopResult, {
			props: { result: { type: 'track', track: song }, context, from, onact: acted }
		});

		await expect.element(page.getByText('Song', { exact: true })).toBeVisible();
		await expect.element(page.getByText("Say It Ain't So")).toBeVisible();
		await expect.element(page.getByRole('link', { name: 'Blue Album' })).toBeVisible();
		await page.getByRole('button', { name: "Play Say It Ain't So" }).click();

		expect(fake.plays).toEqual([[[song], 0, context, from, false]]);
		expect(acted).toHaveBeenCalledWith({ type: 'track', id: '5' });
	});

	it('says a song the server lost is no longer in the library, in the row badge, with nothing to play', async () => {
		const song = lost('13', "Say It Ain't So");
		render(TopResult, {
			props: { result: { type: 'track', track: song }, context, from, onact: vi.fn() }
		});

		await expect.element(page.getByText(GONE, { exact: true })).toBeVisible();
		expect(document.body.textContent).not.toContain('Unavailable');
		expect(document.querySelector('.badge')).not.toBeNull();
		await expect.element(page.getByRole('button', { name: "Play Say It Ain't So" })).toBeDisabled();
		expect(document.body.textContent).not.toContain('Downloaded');
	});

	it('says offline that a song is not on this device unless a copy is held', async () => {
		connectivity.setWorkOffline(true);
		said['16'] = status('16', false);
		said['17'] = status('17', true);
		const { unmount } = render(TopResult, {
			props: {
				result: { type: 'track', track: track('16', "Say It Ain't So") },
				context,
				from,
				onact: vi.fn()
			}
		});
		await expect.element(page.getByText(NOT_HERE, { exact: true })).toBeVisible();
		await expect.element(page.getByRole('button', { name: "Play Say It Ain't So" })).toBeDisabled();
		unmount();

		render(TopResult, {
			props: {
				result: { type: 'track', track: track('17', 'Buddy Holly') },
				context,
				from,
				onact: vi.fn()
			}
		});
		await expect.element(page.getByText('Downloaded', { exact: true })).toBeVisible();
		expect(document.body.textContent).not.toContain(NOT_HERE);
		await page.getByRole('button', { name: 'Play Buddy Holly' }).click();
		expect(fake.plays).toHaveLength(1);
	});

	it('plays a song with a stream to be had, and shows no badge', async () => {
		said['19'] = status('19', false);
		render(TopResult, {
			props: {
				result: { type: 'track', track: track('19', "Say It Ain't So") },
				context,
				from,
				onact: vi.fn()
			}
		});
		await page.getByRole('button', { name: "Play Say It Ain't So" }).click();
		expect(document.querySelector('.badge')).toBeNull();
		expect(fake.plays).toHaveLength(1);
	});

	it('plays a lost song the device holds, saying it is held, and shows its state', async () => {
		said['22'] = status('22', true);
		const song = lost('22', "Say It Ain't So");
		render(TopResult, {
			props: { result: { type: 'track', track: song }, context, from, onact: vi.fn() }
		});

		await expect.element(page.getByText('Downloaded', { exact: true })).toBeVisible();
		await expect.element(page.getByText(GONE, { exact: true })).toBeVisible();
		await page.getByRole('button', { name: "Play Say It Ain't So" }).click();
		expect(fake.plays).toEqual([[[song], 0, context, from, true]]);
	});

	it('does not play a lost song the device does not hold, nor say it is pinned or not on the device', async () => {
		connectivity.setWorkOffline(true);
		said['25'] = { ...status('25', false), pinned: true, total: 0 };
		render(TopResult, {
			props: {
				result: { type: 'track', track: lost('25', "Say It Ain't So") },
				context,
				from,
				onact: vi.fn()
			}
		});
		await expect.element(page.getByText(GONE, { exact: true })).toBeVisible();
		await expect.element(page.getByRole('button', { name: "Play Say It Ain't So" })).toBeDisabled();
		expect(document.body.textContent).not.toContain('Downloaded');
		expect(document.body.textContent).not.toContain(NOT_HERE);
		expect(fake.plays).toEqual([]);
	});

	it('plays a lost, held lyric song among the matches, saying it is held', async () => {
		said['28'] = status('28', true);
		const [before, song] = [track('30', 'Buddy Holly'), lost('28', "Say It Ain't So")];
		const lyricContext: PlayContext = { type: 'search', query: 'say it', section: 'lyrics' };
		render(TopResult, {
			props: {
				result: { type: 'lyric', lyric: lyricOf(song) },
				context,
				from,
				lyrics: { tracks: [before, song], context: lyricContext },
				onact: vi.fn()
			}
		});

		await expect.element(page.getByText('Downloaded', { exact: true })).toBeVisible();
		await page.getByRole('button', { name: "Play Say It Ain't So" }).click();
		expect(fake.plays).toEqual([[[before, song], 1, lyricContext, undefined, true]]);
	});

	it('plays a lost, held lyric song alone once it is no longer among the matches', async () => {
		said['40'] = status('40', true);
		const [other, song] = [track('41', 'Buddy Holly'), lost('40', "Say It Ain't So")];
		const lyricContext: PlayContext = { type: 'search', query: 'say it', section: 'lyrics' };
		render(TopResult, {
			props: {
				result: { type: 'lyric', lyric: lyricOf(song) },
				context,
				from,
				lyrics: { tracks: [other], context: lyricContext },
				onact: vi.fn()
			}
		});

		await expect.element(page.getByText('Downloaded', { exact: true })).toBeVisible();
		await page.getByRole('button', { name: "Play Say It Ain't So" }).click();
		expect(fake.plays).toEqual([[[song], 0, lyricContext, undefined, true]]);
	});

	it('does not play a lost lyric song the device does not hold', async () => {
		said['31'] = status('31', false);
		render(TopResult, {
			props: {
				result: { type: 'lyric', lyric: lyricOf(lost('31', "Say It Ain't So")) },
				context,
				from,
				onact: vi.fn()
			}
		});
		await expect.element(page.getByText(GONE, { exact: true })).toBeVisible();
		await expect.element(page.getByRole('button', { name: "Play Say It Ain't So" })).toBeDisabled();
		expect(fake.plays).toEqual([]);
	});

	it('shows a lyric with its line, and plays its song among the lyric matches', async () => {
		const acted = vi.fn();
		const [before, song] = [track('36', 'Buddy Holly'), track('34', "Say It Ain't So")];
		const lyric = {
			track: song,
			line: { text: "Say it ain't so", startMs: 1200 },
			before: [],
			after: []
		};
		const lyricContext: PlayContext = { type: 'search', query: 'say it', section: 'lyrics' };
		const lyrics = { tracks: [before, song], context: lyricContext };
		render(TopResult, {
			props: { result: { type: 'lyric', lyric }, context, from, lyrics, onact: acted }
		});

		await expect.element(page.getByText('Lyrics', { exact: true })).toBeVisible();
		await expect.element(page.getByText("“Say it ain't so”")).toBeVisible();
		await page.getByRole('button', { name: "Play Say It Ain't So" }).click();

		// From the song's start, among the matches, not the search's songs.
		expect(fake.plays).toEqual([[[before, song], 1, lyricContext, undefined, false]]);
		expect(acted).toHaveBeenCalledWith({ type: 'track', id: '34' });
	});

	it('plays a lyric alone once its song is no longer among the matches', async () => {
		const [other, song] = [track('39', 'Buddy Holly'), track('37', "Say It Ain't So")];
		const lyric = {
			track: song,
			line: { text: "Say it ain't so", startMs: 0 },
			before: [],
			after: []
		};
		const lyricContext: PlayContext = { type: 'search', query: 'say it', section: 'lyrics' };
		// Hidden on another device, so the matches no longer hold it.
		const lyrics = { tracks: [other], context: lyricContext };
		render(TopResult, {
			props: { result: { type: 'lyric', lyric }, context, from, lyrics, onact: vi.fn() }
		});

		await page.getByRole('button', { name: "Play Say It Ain't So" }).click();

		expect(fake.plays).toEqual([[[song], 0, lyricContext, undefined, false]]);
	});

	it('plays an album from its first song, the server resolving the rest', async () => {
		const acted = vi.fn();
		const first = [track('7', 'My Name Is Jonas'), track('8', 'No One Else')];
		fake.tracks = async () => ({ items: first, nextCursor: 'next', total: 10 });
		render(TopResult, { props: { result: { type: 'album', album }, context, from, onact: acted } });

		await expect.element(page.getByText('Album', { exact: true })).toBeVisible();
		await expect.element(page.getByRole('link', { name: 'Blue Album' })).toBeVisible();
		await page.getByRole('button', { name: 'Play Blue Album' }).click();

		await vi.waitFor(() => expect(fake.plays).toHaveLength(1));
		expect(fake.listed).toEqual([{ albumId: '31', sort: 'album' }]);
		const [tracks, index, played, by] = fake.plays[0];
		expect([tracks, index, played]).toEqual([first, 0, { type: 'album', id: '31' }]);
		expect(by).toEqual({
			recipe: expect.objectContaining({ type: 'album', albumId: '31' }),
			total: 10
		});
		expect(acted).toHaveBeenCalledWith({ type: 'album', id: '31' });
	});

	it('plays an artist as their page does', async () => {
		const acted = vi.fn();
		fake.tracks = async () => ({ items: [track('7', 'Buddy Holly')], nextCursor: null, total: 1 });
		render(TopResult, {
			props: { result: { type: 'artist', artist }, context, from, onact: acted }
		});

		await expect.element(page.getByText('Artist', { exact: true })).toBeVisible();
		await page.getByRole('button', { name: 'Play Weezer' }).click();

		await vi.waitFor(() => expect(fake.plays).toHaveLength(1));
		expect(fake.listed).toEqual([{ artistId: '21', sort: 'album' }]);
		const [, , played, by] = fake.plays[0];
		expect(played).toEqual({ type: 'artist', id: '21', scope: 'all' });
		expect(by).toEqual({
			recipe: expect.objectContaining({ type: 'artist', artistId: '21', scope: 'all' }),
			total: 1
		});
		expect(acted).toHaveBeenCalledWith({ type: 'artist', id: '21' });
	});

	it('says so when an album’s songs cannot be read, and keeps nothing', async () => {
		const acted = vi.fn();
		fake.tracks = async () => {
			throw new Error('offline');
		};
		render(TopResult, { props: { result: { type: 'album', album }, context, from, onact: acted } });

		await page.getByRole('button', { name: 'Play Blue Album' }).click();

		await vi.waitFor(() => expect(toaster.current?.message).toBe('Couldn’t play Blue Album.'));
		expect(fake.plays).toEqual([]);
		expect(acted).not.toHaveBeenCalled();
	});

	it('offers to like and hide a song, as its row does', async () => {
		const song = track('5', "Say It Ain't So");
		render(TopResult, {
			props: { result: { type: 'track', track: song }, context, from, onact: vi.fn() }
		});

		await page.getByRole('button', { name: "Actions for “Say It Ain't So”" }).click();
		await expect.element(page.getByRole('menuitem', { name: 'Add to Liked Songs' })).toBeVisible();
		await expect.element(page.getByRole('menuitem', { name: 'Hide song' })).toBeVisible();
	});

	it('is gone once its song is hidden, and back with Undo', async () => {
		sender.start('1', { env: memoryEnv() });
		try {
			render(TopResult, {
				props: {
					result: { type: 'track', track: track('5', "Say It Ain't So") },
					context,
					from,
					onact: vi.fn()
				}
			});
			const top = page.getByRole('region', { name: 'Top result' });
			await expect.element(top).toBeVisible();

			await page.getByRole('button', { name: "Actions for “Say It Ain't So”" }).click();
			await page.getByRole('menuitem', { name: 'Hide song' }).click();
			expect(marks.hidden('1', '5')).toBe(true);
			await expect.element(top).not.toBeInTheDocument();

			toaster.current?.action?.run();
			await expect.element(top).toBeVisible();
		} finally {
			sender.stop();
		}
	});

	it('offers the actions for what it is', async () => {
		render(TopResult, {
			props: { result: { type: 'album', album }, context, from, onact: vi.fn() }
		});
		await expect
			.element(page.getByRole('button', { name: 'Actions for “Blue Album”' }))
			.toBeVisible();
	});

	it('plays a playlist from its first song, leaving out what was hidden, and keeps the search', async () => {
		const acted = vi.fn();
		const [one, gone, two] = [track('7', 'One'), track('8', 'Gone'), track('9', 'Two')];
		const later = track('10', 'Later');
		// The caller's hide is on the playlist's item, not its track; `later` was hidden since.
		fake.items = async () => ({
			items: [{ track: one }, { track: gone, hidden: true }, { track: two }, { track: later }],
			nextCursor: null,
			total: 4
		});
		await marks.receive({ type: 'trackHidden', libraryId: '1', trackId: '10', hidden: true });
		render(TopResult, {
			props: { result: { type: 'playlist', playlist }, context, from, onact: acted }
		});

		await expect.element(page.getByText('Playlist', { exact: true })).toBeVisible();
		await page.getByRole('button', { name: 'Play Road Trip' }).click();

		await vi.waitFor(() => expect(fake.plays).toHaveLength(1));
		const [tracks, index, played, by] = fake.plays[0];
		expect([tracks, index, played]).toEqual([[one, two], 0, { type: 'playlist', id: '61' }]);
		expect(by).toEqual({ recipe: { type: 'playlist', playlistId: '61' }, total: 4 });
		// A recent search names a song, an album or an artist, so it is kept with none.
		expect(acted).toHaveBeenCalledWith(undefined);
	});

	it('plays a tag’s songs album by album, named for its type', async () => {
		const acted = vi.fn();
		fake.tracks = async () => ({ items: [track('7', 'Buddy Holly')], nextCursor: null, total: 12 });
		render(TopResult, { props: { result: { type: 'tag', tag }, context, from, onact: acted } });

		await expect.element(page.getByText('Genre', { exact: true })).toBeVisible();
		await expect.element(page.getByRole('link', { name: 'Rock' })).toBeVisible();
		await page.getByRole('button', { name: 'Play Rock' }).click();

		await vi.waitFor(() => expect(fake.plays).toHaveLength(1));
		expect(fake.listed).toEqual([{ tagAll: '30', sort: 'album' }]);
		expect(fake.plays[0].slice(2)).toEqual([
			{ type: 'tag', id: '30' },
			{
				recipe: { type: 'library', filters: { tagAll: ['30'] }, sort: 'album', order: 'asc' },
				total: 12
			}
		]);
		expect(acted).toHaveBeenCalledWith(undefined);
	});
});
