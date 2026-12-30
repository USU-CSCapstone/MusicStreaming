import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Adding } from '$lib/adding.svelte';
import type { ArtistRef, TrackSummary } from '$lib/api/types';
import type { Card } from '$lib/cards';
import type { Target } from './target';

const fake = vi.hoisted(() => ({
	queued: [] as { what: unknown; before: unknown }[],
	placed: [] as unknown[],
	played: [] as unknown[][],
	first: { id: 'first' },
	firstFails: false,
	marked: [] as unknown[]
}));
vi.mock('$lib/queueing.svelte', () => ({
	addToQueue: async (what: unknown, _library: string, before: unknown) => {
		fake.queued.push({ what, before });
		return true;
	},
	startPlacing: (what: unknown) => fake.placed.push(what)
}));
vi.mock('$lib/adding.svelte', async (original) => ({
	...(await original<typeof import('$lib/adding.svelte')>()),
	cardFirst: async () => {
		if (fake.firstFails) throw new Error('down');
		return {
			tracks: [fake.first],
			context: { type: 'album', id: 'c1' },
			from: undefined
		};
	}
}));
vi.mock('$lib/marks.svelte', () => ({
	marks: {
		liked: (_library: string, track: { liked?: boolean }) => track.liked ?? false,
		like: async (_library: string, _track: unknown, liked: boolean) =>
			fake.marked.push(['like', liked]),
		hide: async (_library: string, _track: unknown, hidden: boolean) =>
			fake.marked.push(['hide', hidden])
	}
}));
vi.mock('$lib/player.svelte', () => ({
	player: { play: (...args: unknown[]) => fake.played.push(args) }
}));

const { actionsFor, deletePlaylist, editDetails } = await import('./registry');
const { cardTarget, trackTarget } = await import('./target');
const { songs, view } = await import('$lib/adding.svelte');
const { toaster } = await import('$lib/toast.svelte');

const artist = (id: string, name = id): ArtistRef => ({ id, name }) as ArtistRef;
const track = {
	id: 't1',
	title: 'Signal',
	album: { id: 'a1', title: 'Static' },
	artists: [artist('r1', 'Ra'), artist('r2', 'Sol')]
} as unknown as TrackSummary;
const card = (type: Card['type'], extra: Partial<Card> = {}): Card => ({
	type,
	count: 3,
	id: 'c1',
	href: `/${type}s/c1`,
	title: 'Static',
	subtitle: '',
	image: null,
	icon: 'album',
	shape: 'square',
	...extra
});

const ctx = { fetch: fetch, libraryId: 'L', path: '/songs' };
const ids = (target: Parameters<typeof actionsFor>[0], path = '/songs') =>
	actionsFor(target, { ...ctx, path }).map((a) => a.id);
const find = (target: Parameters<typeof actionsFor>[0], id: string, path = '/songs') =>
	actionsFor(target, { ...ctx, path }).find((a) => a.id === id)!;

const queueIds = ['queueNext', 'queueLast', 'placeInQueue'];
const viewTarget = (pin?: { kind: 'library'; id: string }) =>
	({
		kind: 'view',
		adding: view('all songs', 5, { type: 'library' } as never),
		pin
	}) as const;

beforeEach(() => {
	fake.queued = [];
	fake.placed = [];
	fake.played = [];
	fake.firstFails = false;
	fake.marked = [];
	toaster.dismiss();
});

describe('actionsFor', () => {
	const albumCardWithArtists = card('album', { artists: [artist('r1')] });
	it.each<[string, Target, string[]]>([
		[
			'a track with a way to play it',
			trackTarget(track, () => {}),
			[
				'play',
				...queueIds,
				'like',
				'hide',
				'download',
				'goToAlbum',
				'goToArtist',
				'goToArtist',
				'copyLink',
				'addToPlaylist'
			]
		],
		[
			'a track with none',
			trackTarget(track),
			[
				...queueIds,
				'like',
				'hide',
				'download',
				'goToAlbum',
				'goToArtist',
				'goToArtist',
				'copyLink',
				'addToPlaylist'
			]
		],
		[
			'a selection',
			{ kind: 'tracks', tracks: [track, track] } as const,
			[...queueIds, 'addToPlaylist']
		],
		[
			'a playlist’s song',
			trackTarget(track, undefined, () => {}),
			[
				...queueIds,
				'like',
				'hide',
				'download',
				'goToAlbum',
				'goToArtist',
				'goToArtist',
				'copyLink',
				'addToPlaylist',
				'removeFromPlaylist'
			]
		],
		[
			'a selection in a playlist',
			{ kind: 'tracks', tracks: [track, track], remove: () => {} } as const,
			[...queueIds, 'addToPlaylist', 'removeFromPlaylist']
		],
		[
			'an album',
			cardTarget(albumCardWithArtists),
			['play', ...queueIds, 'download', 'goToArtist', 'copyLink', 'addToPlaylist']
		],
		[
			'an artist',
			cardTarget(card('artist')),
			['play', ...queueIds, 'download', 'copyLink', 'addToPlaylist']
		],
		[
			'a playlist',
			cardTarget(card('playlist')),
			['play', ...queueIds, 'download', 'copyLink', 'addToPlaylist']
		],
		['a tag', cardTarget(card('tag')), ['play', ...queueIds, 'copyLink']],
		[
			'a card with its download turned off',
			{ kind: 'card', card: card('album'), pin: null } as const,
			['play', ...queueIds, 'copyLink', 'addToPlaylist']
		],
		['a view', viewTarget(), queueIds],
		['an Up Next row', { kind: 'queued', track, remove: () => {} } as const, ['removeFromQueue']],
		[
			'an Up Next row with songs above it',
			{ kind: 'queued', track, remove: () => {}, toTop: () => {} } as const,
			['moveToTop', 'removeFromQueue']
		],
		[
			'a History row',
			{ kind: 'queued', track, remove: () => {}, requeue: () => {} } as const,
			['requeue', 'removeFromHistory']
		]
	])('lists exactly what %s offers, in group order', (_name, target, expected) => {
		expect(ids(target)).toEqual(expected);
	});

	it('runs a row’s own removal from its playlist', () => {
		const remove = vi.fn();
		const item = actionsFor({ kind: 'tracks', tracks: [track], remove }, ctx).find(
			(a) => a.id === 'removeFromPlaylist'
		);
		expect(item).toMatchObject({ label: 'Remove from playlist', group: 'manage' });
		item?.run?.();
		expect(remove).toHaveBeenCalledOnce();
	});

	it('offers a liked song its unliking', () => {
		expect(ids(trackTarget({ ...track, liked: true }))).toContain('unlike');
	});

	it('offers a view with a library pin its Download', () => {
		const pin = { kind: 'library', id: 'L' } as const;
		expect(ids(viewTarget(pin))).toEqual([...queueIds, 'download']);
		expect(find(viewTarget(pin), 'download').pin).toEqual(pin);
	});

	it('leaves out Go to artist on that artist’s page', () => {
		const target = trackTarget(track);
		const here = actionsFor(target, { ...ctx, path: '/artists/r1' }).filter(
			(a) => a.id === 'goToArtist'
		);
		expect(here.map((a) => a.href)).toEqual(['/artists/r2']);
	});

	it('leaves out Go to album on that album’s own page', () => {
		const target = trackTarget(track);
		expect(ids(target, '/albums/a1')).not.toContain('goToAlbum');
		expect(ids(target, '/albums/other')).toContain('goToAlbum');
	});

	it('runs Queue next and Queue last as manualStart and manualEnd', async () => {
		const target = trackTarget(track);
		await find(target, 'queueNext').run!();
		await find(target, 'queueLast').run!();
		expect(fake.queued.map((q) => q.before)).toEqual([
			{ type: 'manualStart' },
			{ type: 'manualEnd' }
		]);
	});

	it('a filtered album queues what shows', async () => {
		const shown: Adding = songs([track]);
		await find({ kind: 'card', card: card('album'), adding: shown }, 'queueNext').run!();
		expect(fake.queued[0].what).toBe(shown);
		expect(
			find({ kind: 'card', card: card('album'), adding: shown }, 'addToPlaylist').playlists
		).toBe(shown);
	});

	it('places a track chosen in Up Next', () => {
		find(trackTarget(track), 'placeInQueue').run!();
		expect(fake.placed).toHaveLength(1);
	});

	it('runs a queue row’s own callbacks', () => {
		const remove = vi.fn();
		const requeue = vi.fn();
		const toTop = vi.fn();
		find({ kind: 'queued', track, remove, toTop }, 'removeFromQueue').run!();
		expect([remove.mock.calls.length, requeue.mock.calls.length]).toEqual([1, 0]);
		find({ kind: 'queued', track, remove, toTop }, 'moveToTop').run!();
		expect([remove.mock.calls.length, toTop.mock.calls.length]).toEqual([1, 1]);
		const history = { kind: 'queued', track, remove, requeue } as const;
		find(history, 'requeue').run!();
		find(history, 'removeFromHistory').run!();
		expect([remove.mock.calls.length, requeue.mock.calls.length]).toEqual([2, 1]);
	});

	it('names and links a track’s items', () => {
		const items = actionsFor(trackTarget(track), ctx).map((a) => [a.id, a.label, a.href]);
		expect(items).toEqual([
			['queueNext', 'Queue next', undefined],
			['queueLast', 'Queue last', undefined],
			['placeInQueue', 'Add to Up Next…', undefined],
			['like', 'Add to Liked Songs', undefined],
			['hide', 'Hide song', undefined],
			['download', 'Download', undefined],
			['goToAlbum', 'Go to album', '/albums/a1'],
			['goToArtist', 'Go to Ra', '/artists/r1'],
			['goToArtist', 'Go to Sol', '/artists/r2'],
			['copyLink', 'Copy album link', undefined],
			['addToPlaylist', 'Add to playlist', undefined]
		]);
		const names = (target: Target) => actionsFor(target, ctx).map((a) => a.label);
		expect(names({ kind: 'queued', track, remove: () => {} })).toEqual(['Remove from queue']);
		expect(names({ kind: 'queued', track, remove: () => {}, toTop: () => {} })).toEqual([
			'Move to top',
			'Remove from queue'
		]);
		expect(names({ kind: 'queued', track, remove: () => {}, requeue: () => {} })).toEqual([
			'Queue next',
			'Remove from history'
		]);
		const solo = { ...track, artists: [artist('r1')] };
		expect(find(trackTarget(solo), 'goToArtist').label).toBe('Go to artist');
	});

	it('likes, unlikes and hides with Undo', async () => {
		await find(trackTarget(track), 'like').run!();
		expect(fake.marked).toEqual([['like', true]]);
		await find(trackTarget({ ...track, liked: true }), 'unlike').run!();
		expect(fake.marked.at(-1)).toEqual(['like', false]);
		find(trackTarget(track), 'hide').run!();
		expect(fake.marked.at(-1)).toEqual(['hide', true]);
		toaster.current!.action!.run();
		expect(fake.marked.at(-1)).toEqual(['hide', false]);
	});

	it('says a card could not be played when its first page cannot be read', async () => {
		fake.firstFails = true;
		await find(cardTarget(card('album')), 'play').run!();
		expect(fake.played).toEqual([]);
		expect(toaster.current?.message).toBe('Couldn’t play Static.');
	});

	it('plays a card from its first page unless told otherwise', async () => {
		await find(cardTarget(card('album')), 'play').run!();
		expect(fake.played).toEqual([[[fake.first], 0, { type: 'album', id: 'c1' }, undefined]]);
		const play = vi.fn();
		await find({ kind: 'card', card: card('album'), play }, 'play').run!();
		expect(play).toHaveBeenCalledOnce();
	});

	it('plays a track as it was told to', () => {
		const play = vi.fn();
		find(trackTarget(track, play), 'play').run!();
		expect(play).toHaveBeenCalledOnce();
	});

	describe('Copy link', () => {
		const origin = 'https://jewelcase.example';
		beforeEach(() => vi.stubGlobal('location', { origin }));
		afterEach(() => vi.unstubAllGlobals());
		const copy = () => find(cardTarget(card('album')), 'copyLink').run!();

		it('copies the absolute URL and says so', async () => {
			const writeText = vi.fn().mockResolvedValue(undefined);
			vi.stubGlobal('navigator', { clipboard: { writeText } });
			await copy();
			expect(writeText).toHaveBeenCalledWith(`${origin}/albums/c1`);
			expect(toaster.current?.message).toBe('Link copied');
		});

		it('copies a song’s album page', async () => {
			const writeText = vi.fn().mockResolvedValue(undefined);
			vi.stubGlobal('navigator', { clipboard: { writeText } });
			await find(trackTarget(track), 'copyLink').run!();
			expect(writeText).toHaveBeenCalledWith(`${origin}/albums/a1`);
		});

		it('says the link to copy when there is no clipboard', async () => {
			vi.stubGlobal('navigator', {});
			await copy();
			expect(toaster.current?.message).toBe(`Copy this link: ${origin}/albums/c1`);
		});
	});
});

describe('a page’s own actions', () => {
	const own = [editDetails(() => {}), deletePlaylist(() => {})];
	const playlist = (count: number, shown = count): Target => ({
		kind: 'card',
		card: card('playlist', { count }),
		adding: {
			label: '“Static”',
			count: shown,
			refs: [{ type: 'playlist', id: 'c1' }],
			tracks: async () => []
		},
		own
	});

	it('come last, after what any playlist’s menu has', () => {
		expect(ids(playlist(3))).toEqual([
			'play',
			...queueIds,
			'download',
			'copyLink',
			'addToPlaylist',
			'editDetails',
			'deletePlaylist'
		]);
	});

	it('are all an empty playlist’s menu has, as there is nothing in it to play, queue or keep', () => {
		expect(ids(playlist(0))).toEqual(['editDetails', 'deletePlaylist']);
	});

	it('come after the rest for a playlist whose filter shows none of its songs', () => {
		expect(ids(playlist(3, 0))).toContain('queueLast');
		expect(ids(playlist(3, 0)).slice(-2)).toEqual(['editDetails', 'deletePlaylist']);
	});
});
