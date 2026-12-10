// What an action applies to: a song, a selection, a card (album, artist, playlist or tag), a view
// of songs, or a row of the queue. It says what to queue, what to name and what can be
// downloaded; `registry.ts` says what can be done with it.

import { type Adding, cardAdding, songs } from '$lib/adding.svelte';
import type { TrackSummary } from '$lib/api/types';
import { type Card } from '$lib/cards';
import type { PinKind } from '$lib/catalog/protocol';
import type { Action } from './registry';
import { plural } from '$lib/format';

type Fetch = typeof fetch;

/** An entity that can be kept on the device. */
export type Pin = { kind: PinKind; id: string };

/**
 * What an action applies to. A `card` is an album, artist, playlist or tag by `card.type`;
 * `adding` and `pin` override what it would be by default, for a page that lists it filtered or
 * sorted. `play` is supplied by whoever knows how to start it, and `own` by the page that shows it.
 * A song or a selection in a list the user edits, a playlist, carries `remove`, which takes it out. A `queued` row is one of the
 * queue's, whose list supplies what removing it does, what moving it to the top does if it is an
 * Up Next row with songs above it (`toTop`), and what putting it next does if it is a History row
 * (`requeue`), as it keeps its own focus and selection.
 */
export type Target =
	| { kind: 'track'; track: TrackSummary; play?: () => void; remove?: () => void }
	| { kind: 'tracks'; tracks: TrackSummary[]; remove?: () => void }
	| {
			kind: 'card';
			card: Card;
			adding?: Adding;
			pin?: Pin | null;
			play?: () => void;
			/** The page's own actions on it, last, such as a playlist's Edit details and Delete. */
			own?: Action[];
	  }
	| { kind: 'view'; adding: Adding; pin?: Pin }
	| {
			kind: 'queued';
			track: TrackSummary;
			remove: () => void;
			toTop?: () => void;
			requeue?: () => void;
	  };

/** The target of a card, with its defaults. */
export const cardTarget = (card: Card): Target => ({ kind: 'card', card });

/**
 * The target of a song, which has a Play item if `play` says how to start it and Remove from
 * playlist if `remove` says how to take its row out.
 */
export const trackTarget = (
	track: TrackSummary,
	play?: () => void,
	remove?: () => void
): Target => ({ kind: 'track', track, play, remove });

/** What names the target: a song's bare title, a card's quoted, a selection's size, a view's label. */
export function labelOf(target: Target): string {
	switch (target.kind) {
		case 'track':
		case 'queued':
			return target.track.title;
		case 'tracks':
			return plural(target.tracks.length, 'song');
		case 'card':
			return `“${target.card.title}”`;
		case 'view':
			return target.adding.label;
	}
}

/** The songs the target stands for, as they are queued and added to playlists. */
export function addingOf(target: Target, fetch: Fetch, libraryId: string): Adding {
	switch (target.kind) {
		case 'track':
		case 'queued':
			return songs([target.track]);
		case 'tracks':
			return songs(target.tracks);
		case 'card':
			return target.adding ?? cardAdding(fetch, libraryId, target.card);
		case 'view':
			return target.adding;
	}
}

/** What can be downloaded for the target, if anything: a song, or an album, artist or playlist. */
export function pinOf(target: Target): Pin | null {
	switch (target.kind) {
		case 'track':
			return { kind: 'track', id: target.track.id };
		case 'card':
			if (target.pin !== undefined) return target.pin;
			return target.card.type === 'tag' ? null : { kind: target.card.type, id: target.card.id };
		case 'view':
			return target.pin ?? null;
		case 'tracks':
		case 'queued':
			return null;
	}
}
