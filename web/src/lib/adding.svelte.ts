// What can be added to a playlist (`requirements/playlists.md` §4) or the queue
// (`requirements/queue.md` §1) from anywhere: songs, or a whole album, artist, or playlist. Any
// songs already in a playlist are warned about first (§3).

import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import {
	ApiError,
	all,
	checkPlaylistDuplicates,
	listPlaylistItems,
	listTracks
} from './api/client';
import type { PlayContext, Playable, Playlist, QueueRecipe, TrackSummary } from './api/types';
import type { Card } from './cards';
import { connectivity } from './connectivity.svelte';
import { plural } from './format';
import { marks } from './marks.svelte';
import { albumRecipe, artistRecipe, playlistRecipe, tagRecipe, type PlayFrom } from './queue';
import { catalog } from './catalog/client.svelte';
import { mintId } from './sync/mutations/marks';
import { sender } from './sync/sender';
import type { EditablePlaylist } from './playlist.svelte';
import { toast } from './toast.svelte';

type Fetch = typeof fetch;

/**
 * What is being added. `refs` is what the server is sent, which expands an album, artist, or
 * playlist itself (`api/openapi.yaml`, `PlaylistCreate`). `tracks` gives the songs themselves,
 * in that same order, for when they are needed here: adding to the playlist open on screen,
 * which shows them at once, and leaving out those already there.
 */
export type Adding = {
	/** "“Signal”", or "3 songs". */
	label: string;
	/** How many songs, so a warning can say how many are already there. */
	count: number;
	/** Empty for a view that is no entity, such as all the songs, which only queues. */
	refs: Playable[];
	tracks: () => Promise<TrackSummary[]>;
	/**
	 * How the server makes the list, when it can: queueing it sends this, so the device need not
	 * fetch the songs, and the rows show once the server has resolved it.
	 */
	recipe?: QueueRecipe;
};

/**
 * The playlist open on screen, if any. Adding to it goes through its store, so it shows at once
 * and its next edit is not refused as if another device had changed it.
 */
export const opened = $state<{ list: EditablePlaylist | null }>({ list: null });

export const playables = (tracks: TrackSummary[]): Playable[] =>
	tracks.map((t) => ({ type: 'track', id: t.id }));

/** Songs, by name when there is one. */
export function songs(tracks: TrackSummary[]): Adding {
	return {
		label: tracks.length === 1 ? `“${tracks[0].title}”` : plural(tracks.length, 'song'),
		count: tracks.length,
		refs: playables(tracks),
		tracks: async () => tracks
	};
}

/**
 * An album, artist, or playlist, named `title`, with `tracks` as the server expands it. Give
 * its `recipe` if the server can resolve one for it.
 */
export function collection(
	type: 'album' | 'artist' | 'playlist',
	id: string,
	title: string,
	count: number,
	tracks: () => Promise<TrackSummary[]>,
	recipe?: QueueRecipe
): Adding {
	return { label: `“${title}”`, count, refs: [{ type, id }], tracks, recipe };
}

/** The songs of a view that is no entity, such as the library or a search, as `recipe` resolves them: only queued. */
export function view(label: string, count: number, recipe: QueueRecipe): Adding {
	return { label, count, refs: [], tracks: async () => [], recipe };
}

/**
 * What a card's songs are, once for each type, so that queueing a card and playing it mean the
 * same songs: a page of them after `cursor`, in the order the card's own page lists them and the
 * server expands it; what they are played in; and how the server resolves them.
 */
type CardSongs = {
	page: (
		cursor?: string,
		limit?: number
	) => Promise<{
		items: TrackSummary[];
		nextCursor: string | null;
		total: number;
	}>;
	context: PlayContext;
	recipe: QueueRecipe;
};

function cardSongs(fetch: Fetch, libraryId: string, card: Card): CardSongs {
	const { id } = card;
	switch (card.type) {
		case 'tag':
			return {
				page: (cursor, limit) =>
					listTracks(fetch, libraryId, { tagAll: id, sort: 'album', cursor, limit }),
				context: { type: 'tag', id },
				recipe: tagRecipe(id)
			};
		case 'album':
			return {
				page: (cursor, limit) =>
					listTracks(fetch, libraryId, { albumId: id, sort: 'album', cursor, limit }),
				context: { type: 'album', id },
				recipe: albumRecipe(id)
			};
		case 'artist':
			return {
				page: (cursor, limit) =>
					listTracks(fetch, libraryId, { artistId: id, sort: 'album', cursor, limit }),
				context: { type: 'artist', id, scope: 'all' },
				recipe: artistRecipe(id)
			};
		case 'playlist':
			return {
				page: async (cursor, limit) => {
					const page = await listPlaylistItems(fetch, libraryId, id, { cursor, limit });
					// The caller's hide is on the item, so each song carries its item's.
					const items = page.items.flatMap(({ track, hidden }) =>
						!track ? [] : hidden ? [{ ...track, hidden: true as const }] : [track]
					);
					return { ...page, items };
				},
				context: { type: 'playlist', id },
				recipe: playlistRecipe(id)
			};
	}
}

/** The most songs one read of a card's asks for, so all of them take few. */
const ALL_LIMIT = 1000;

/**
 * The album, artist, playlist, or tag a card stands for. It holds no songs: the server reads them
 * when it is queued, and they are fetched only when needed here. A tag is a filtered view, which
 * is no entity, so it only queues: its songs as its page lists them.
 */
export function cardAdding(fetch: Fetch, libraryId: string, card: Card): Adding {
	const { type, id, title, count } = card;
	const { page, recipe } = cardSongs(fetch, libraryId, card);
	if (type === 'tag') return view(`“${title}”`, count, recipe);
	const tracks = () => all((cursor) => page(cursor, ALL_LIMIT));
	return collection(type, id, title, count, tracks, recipe);
}

/**
 * The first page of `card`'s songs, as its Play starts it, as its page's Play does: the songs,
 * what they are played in, and how the server resolves the rest, as queueing it would. The songs
 * lead what the server resolves, so they leave out those the caller hid, as it does, and those
 * hidden since they were read: a playlist's items still carry them.
 */
export async function cardFirst(
	fetch: Fetch,
	libraryId: string,
	card: Card
): Promise<{ tracks: TrackSummary[]; context: PlayContext; from: PlayFrom }> {
	const { page, context, recipe } = cardSongs(fetch, libraryId, card);
	const first = await page();
	const tracks = first.items.filter(
		(track) => !marks.hidden(libraryId, track.id, track.hidden ?? false)
	);
	return { tracks, context, from: { recipe, total: first.total } };
}

/** Every song by an artist, in the order the server expands an artist: album, disc, track. */
export const artistTracks = (fetch: Fetch, libraryId: string, artistId: string) => () =>
	all((cursor) =>
		listTracks(fetch, libraryId, { artistId, sort: 'album', limit: ALL_LIMIT, cursor })
	);

/**
 * The IDs of the songs in `what` the playlist already has, once each. Read from what is on screen
 * for the playlist open, else from the device where it holds the library, so it works offline;
 * else asked of the server, and none where it cannot be asked.
 */
export async function alreadyIn(fetch: Fetch, playlist: Playlist, what: Adding): Promise<string[]> {
	const list = opened.list;
	const here = list?.playlist.id === playlist.id;
	if (here || catalog.onDevice(playlist.libraryId)) {
		// What shows here, pending edits and all, rather than what the server has so far.
		const items = here
			? list.items
			: await all((cursor) =>
					listPlaylistItems(fetch, playlist.libraryId, playlist.id, { cursor })
				);
		const have = items.flatMap((i) => (i.track ? [i.track.id] : []));
		return (await what.tracks())
			.map((t) => t.id)
			.filter((id, k, ids) => have.includes(id) && ids.indexOf(id) === k);
	}
	try {
		const { trackIds } = await checkPlaylistDuplicates(
			fetch,
			playlist.libraryId,
			playlist.id,
			what.refs
		);
		return trackIds;
	} catch (e) {
		// A server that cannot be asked gives no warning, which is only a nicety: the add is kept
		// and goes when it can.
		if (e instanceof ApiError && e.code === 'unavailable_offline') return [];
		throw e;
	}
}

/** How long a new playlist waits for the server to have it, where the device cannot show it. */
const SERVER_WAIT_MS = 3000;

/**
 * The songs of `found` that adding `items` adds, as the server expands them
 * (`crates/server/src/api/playables.rs`): an album, artist or playlist stands for the songs its
 * page shows, so without those the user hid, one hidden since `found` was read among them; a
 * song named on its own is itself, hidden or not.
 */
const added = (libraryId: string, items: Playable[], found: TrackSummary[]) =>
	items.some((item) => item.type !== 'track') ? marks.unhidden(libraryId, found) : found;

/**
 * The IDs of the songs adding `items` adds, of those `read` gives, where the device holds
 * library `libraryId`, which shows them at once; none where it does not, or they cannot be read,
 * as the server expands what it is sent.
 */
async function deviceTracks(
	libraryId: string,
	items: Playable[],
	read: () => Promise<TrackSummary[]>
) {
	if (!catalog.onDevice(libraryId)) return undefined;
	return read().then(
		(found) => added(libraryId, items, found).map((track) => track.id),
		() => undefined
	);
}

/**
 * Makes a playlist of its own ID, starting with `what` if given, as a mutation: the device has it
 * at once, and the server when it can be reached. Settles once it can be opened: `open` is true
 * where the device holds the library, or the server has made it; false, with the user told, where
 * it is left for when the device is online or the server refused it. Throws where the log is not
 * open.
 */
export async function newPlaylist(
	libraryId: string,
	{ title, description }: { title: string; description: string | null },
	what?: Adding
): Promise<{ id: string; open: boolean }> {
	const id = mintId();
	const refs = what?.refs ?? [];
	const tracks = refs.length
		? await deviceTracks(libraryId, refs, () => what!.tracks())
		: undefined;
	const queued = sender.enqueue('createPlaylist', {
		libraryId,
		id,
		title,
		description: description ?? undefined,
		items: refs,
		tracks
	});
	if (!queued) throw new Error('Couldn’t keep the new playlist. Try signing in again.');
	// Asked at once: the server may answer before the device has taken the change.
	const settled = sender.settled(queued.key);
	await queued.applied;
	if (catalog.onDevice(libraryId)) return { id, open: true };
	// Not on the device, so the server must have it: waited for a moment, if it can be reached.
	/** Tells the user the playlist is left for later; it cannot be opened yet. */
	const later = () => {
		toast(`“${title}” will be created as soon as the server can be reached.`);
		return { id, open: false };
	};
	if (connectivity.state !== 'online') return later();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const outcome = await Promise.race([
		settled,
		new Promise<'slow'>((resolve) => (timer = setTimeout(() => resolve('slow'), SERVER_WAIT_MS)))
	]).finally(() => clearTimeout(timer));
	return outcome === 'slow' ? later() : { id, open: outcome === 'sent' };
}

/**
 * Appends `what`, or only `only` of its songs, saying so at once (`requirements/general.md`
 * §3.4), and again if it fails.
 */
export async function addTo(fetch: Fetch, playlist: Playlist, what: Adding, only?: TrackSummary[]) {
	const { id, libraryId, title } = playlist;
	const list = opened.list;
	const here = list?.playlist.id === id;
	toast(`Added ${only ? songs(only).label : what.label} to “${title}”`, {
		action: here
			? undefined
			: { label: 'Open', run: () => void goto(resolve('/playlists/[id]', { id })) }
	});
	try {
		if (here) {
			// The store shows songs from their summaries, so these are the songs themselves.
			const tracks = only ?? (await what.tracks());
			list!.edit({ ops: [{ op: 'add', items: playables(tracks) }] }, tracks);
			return;
		}
		const items = only ? playables(only) : what.refs;
		// One whose songs cannot be read is sent all the same, and shows once the server has it.
		const tracks = await deviceTracks(libraryId, items, async () => only ?? what.tracks());
		// Kept in the log, so it survives a closed app and goes once the server can be reached.
		// Appending names no positions, so a change made elsewhere meanwhile is no reason to refuse
		// it: it is sent again against the newer version.
		sender.enqueue('appendToPlaylist', {
			libraryId,
			playlistId: id,
			items,
			tracks,
			what: `add to “${title}”`
		});
	} catch (e) {
		toast(`Couldn’t add to “${title}”. ${e instanceof ApiError ? e.message : ''}`.trim());
	}
}
