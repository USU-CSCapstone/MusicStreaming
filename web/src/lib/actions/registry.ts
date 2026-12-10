// The actions each kind of target offers, as plain descriptions for a menu, a sheet, a shortcut
// or a palette to present: what each is called, which group it sits in, and what it does.

import { resolve } from '$app/paths';
import { type Adding, cardFirst } from '$lib/adding.svelte';
import type { ArtistRef, TrackSummary } from '$lib/api/types';
import type { Card } from '$lib/cards';
import type { IconName } from '$lib/components/Icon.svelte';
import { artistName } from '$lib/format';
import { marks } from '$lib/marks.svelte';
import { player } from '$lib/player.svelte';
import { addToQueue, startPlacing } from '$lib/queueing.svelte';
import { toast } from '$lib/toast.svelte';
import { addingOf, pinOf, type Pin, type Target } from './target';

type Fetch = typeof fetch;

export type ActionId =
	| 'play'
	| 'queueNext'
	| 'queueLast'
	| 'placeInQueue'
	| 'like'
	| 'unlike'
	| 'hide'
	| 'download'
	| 'goToAlbum'
	| 'goToArtist'
	| 'copyLink'
	| 'addToPlaylist'
	| 'moveToTop'
	| 'removeFromQueue'
	| 'removeFromHistory'
	| 'requeue'
	| 'editDetails'
	| 'deletePlaylist'
	| 'removeFromPlaylist';

export type Action = {
	/** Which action it is; one target can offer several of the same id, such as Go to artist. */
	id: ActionId;
	label: string;
	icon: IconName;
	group: 'play' | 'queue' | 'mark' | 'keep' | 'go' | 'playlist' | 'manage';
	/** What it does when chosen; none for one that is a link, a download or a step of its own. */
	run?: () => void | Promise<void>;
	/** Why it cannot be chosen, when it cannot. */
	disabled?: string;
	/** Download: the entity to keep, which a download button draws. */
	pin?: Pin;
	/** Add to playlist: what to add, for the playlist step to choose where. */
	playlists?: Adding;
	/** Go to album, Go to artist: where it leads, as a real link. */
	href?: string;
};

/** Where and what the actions run against. `path` is the page shown. */
export type ActionContext = { fetch: Fetch; libraryId: string; path: string };

/** The actions `target` offers, in group order. */
export function actionsFor(target: Target, ctx: ActionContext): Action[] {
	switch (target.kind) {
		case 'track':
			return trackActions(target, ctx);
		case 'queued':
			return queuedActions(target);
		case 'tracks':
		case 'view':
		case 'card':
			return collectionActions(target, ctx);
	}
}

function trackActions(target: Extract<Target, { kind: 'track' }>, ctx: ActionContext): Action[] {
	const { track, play } = target;
	const albumHref = resolve('/albums/[id]', { id: track.album.id });
	return [
		...(play ? [playAction(play)] : []),
		...queueActions(target, ctx),
		marks.liked(ctx.libraryId, track) ? unlike(track, ctx.libraryId) : like(track, ctx.libraryId),
		hide(track, ctx.libraryId),
		download({ kind: 'track', id: track.id }),
		...(albumHref === ctx.path ? [] : [goToAlbum(albumHref)]),
		...goToArtists(track.artists, ctx),
		copyLink(albumHref, 'Copy album link'),
		addToPlaylist(addingOf(target, ctx.fetch, ctx.libraryId)),
		...removeFrom(target.remove)
	];
}

function collectionActions(
	target: Exclude<Target, { kind: 'track' | 'queued' }>,
	ctx: ActionContext
): Action[] {
	const adding = addingOf(target, ctx.fetch, ctx.libraryId);
	const pin = pinOf(target);
	const download_ = pin ? [download(pin)] : [];
	if (target.kind === 'tracks')
		return [...queueActions(target, ctx), addToPlaylist(adding), ...removeFrom(target.remove)];
	if (target.kind === 'view') return [...queueActions(target, ctx), ...download_];
	const { card, own = [] } = target;
	// An empty playlist has nothing to play, queue, download or add; only the page's own actions.
	// A filtered one showing no songs still has them, as the rows may yet show.
	if (own.length && card.count === 0) return own;
	return [
		playAction(target.play ?? (() => void playCard(card, ctx))),
		...queueActions(target, ctx),
		...download_,
		...goToArtists(card.artists ?? [], ctx),
		copyLink(card.href),
		...(adding.refs.length ? [addToPlaylist(adding)] : []),
		...own
	];
}

/**
 * An Up Next row can be moved to the top, unless it is there, and taken out of the queue; a
 * History row put next, or removed.
 */
export function queuedActions(target: Extract<Target, { kind: 'queued' }>): Action[] {
	const { remove, toTop, requeue } = target;
	if (!requeue) {
		const top: Action[] = toTop
			? [{ id: 'moveToTop', label: 'Move to top', icon: 'up', group: 'queue', run: toTop }]
			: [];
		return [
			...top,
			{
				id: 'removeFromQueue',
				label: 'Remove from queue',
				icon: 'close',
				group: 'queue',
				run: remove
			}
		];
	}
	return [
		{ id: 'requeue', label: 'Queue next', icon: 'queueNext', group: 'queue', run: requeue },
		{
			id: 'removeFromHistory',
			label: 'Remove from history',
			icon: 'close',
			group: 'queue',
			run: remove
		}
	];
}

const playAction = (run: () => void): Action => ({
	id: 'play',
	label: 'Play',
	icon: 'play',
	group: 'play',
	run
});

/**
 * Plays a card from its first page, as the rest of it is queued by the server, and says so with
 * a toast if it cannot. Whether it started playing.
 */
export async function playCard(card: Card, ctx: ActionContext): Promise<boolean> {
	try {
		const { tracks, context, from } = await cardFirst(ctx.fetch, ctx.libraryId, card);
		if (!tracks.length) return false;
		player.play(tracks, 0, context, from);
		return true;
	} catch {
		toast(`Couldn’t play ${card.title}.`);
		return false;
	}
}

/** What queueing a target does: next, last, or at a place chosen. */
export function queueActions(target: Target, ctx: ActionContext): Action[] {
	const what = addingOf(target, ctx.fetch, ctx.libraryId);
	return [
		{
			id: 'queueNext',
			label: 'Queue next',
			icon: 'queueNext',
			group: 'queue',
			run: () => void addToQueue(what, ctx.libraryId, { type: 'manualStart' })
		},
		{
			id: 'queueLast',
			label: 'Queue last',
			icon: 'queueLast',
			group: 'queue',
			run: () => void addToQueue(what, ctx.libraryId, { type: 'manualEnd' })
		},
		{
			id: 'placeInQueue',
			label: 'Add to Up Next…',
			icon: 'down',
			group: 'queue',
			run: () => startPlacing(what, ctx.libraryId)
		}
	];
}

const like = (track: TrackSummary, library: string): Action => ({
	id: 'like',
	label: 'Add to Liked Songs',
	icon: 'heart',
	group: 'mark',
	run: () => marks.like(library, track, true)
});

const unlike = (track: TrackSummary, library: string): Action => ({
	id: 'unlike',
	label: 'Remove from Liked Songs',
	icon: 'liked',
	group: 'mark',
	run: () => marks.like(library, track, false)
});

/** Hides the song at once, gone from every list, and offers Undo. */
const hide = (track: TrackSummary, library: string): Action => ({
	id: 'hide',
	label: 'Hide song',
	icon: 'hide',
	group: 'mark',
	run: () => {
		void marks.hide(library, track, true);
		const undo = () => void marks.hide(library, track, false);
		toast(`Hid “${track.title}”`, { action: { label: 'Undo', run: undo } });
	}
});

const download = (pin: Pin): Action => ({
	id: 'download',
	label: 'Download',
	icon: 'download',
	group: 'keep',
	pin
});

const goToAlbum = (href: string): Action => ({
	id: 'goToAlbum',
	label: 'Go to album',
	icon: 'album',
	group: 'go',
	href
});

/** One for each credited artist, but not for the artist whose page is shown. */
const goToArtists = (artists: ArtistRef[], ctx: ActionContext): Action[] =>
	artists
		.map((artist) => ({ artist, href: resolve('/artists/[id]', { id: artist.id }) }))
		.filter(({ href }) => href !== ctx.path)
		.map(({ artist, href }) => ({
			id: 'goToArtist',
			label: artists.length > 1 ? `Go to ${artistName(artist.name)}` : 'Go to artist',
			icon: 'artist',
			group: 'go',
			href
		}));

/** Copies the absolute link; with no clipboard, says it for the user to copy. */
const copyLink = (href: string, label = 'Copy link'): Action => ({
	id: 'copyLink',
	label,
	icon: 'link',
	group: 'go',
	run: async () => {
		const url = new URL(href, location.origin).href;
		try {
			await navigator.clipboard.writeText(url);
			toast('Link copied');
		} catch {
			toast(`Copy this link: ${url}`);
		}
	}
});

const addToPlaylist = (playlists: Adding): Action => ({
	id: 'addToPlaylist',
	label: 'Add to playlist',
	icon: 'playlist',
	group: 'playlist',
	playlists
});

/** A playlist's Edit details, which opens its page's dialog. */
export const editDetails = (run: () => void): Action => ({
	id: 'editDetails',
	label: 'Edit details',
	icon: 'edit',
	group: 'manage',
	run
});

/** Deletes a playlist, as its page does it: at once with Undo, or once confirmed. */
export const deletePlaylist = (run: () => void): Action => ({
	id: 'deletePlaylist',
	label: 'Delete playlist',
	icon: 'trash',
	group: 'manage',
	run
});

/** Takes a song, or a selection, out of the playlist it is listed in, where `run` says how. */
const removeFrom = (run?: () => void): Action[] =>
	run
		? [
				{
					id: 'removeFromPlaylist',
					label: 'Remove from playlist',
					icon: 'trash',
					group: 'manage',
					run
				}
			]
		: [];
