// What a list of kept queues says about one (`requirements/queue.md` §6): the context's name, and
// when it was last active.

import type { PlayContext } from '$lib/api/types';

/**
 * What names a context, or null for one whose name needs no lookup: an album, artist, playlist or
 * tag is named by its `id` in a library.
 */
export function namedBy(
	context: PlayContext
): { kind: 'album' | 'artist' | 'playlist' | 'tag'; id: string } | null {
	return context.type === 'album' ||
		context.type === 'artist' ||
		context.type === 'playlist' ||
		context.type === 'tag'
		? { kind: context.type, id: context.id }
		: null;
}

/** What a queue started from, in words: `name` is the album's, artist's, playlist's or tag's, if known. */
export function contextLabel(context: PlayContext, name?: string): string {
	switch (context.type) {
		case 'album':
			return name ?? 'An album';
		case 'artist':
			return name ?? 'An artist';
		case 'playlist':
			return name ?? 'A playlist';
		case 'search':
			return `Search “${context.query}”`;
		case 'track':
			return 'A song';
		case 'tag':
			return name ?? 'A tag';
		case 'mix':
			return 'A mix';
		case 'radio':
			return 'Radio';
		case 'external':
			return 'Another service';
		default:
			return 'Your library';
	}
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
	['day', 86_400_000],
	['hour', 3_600_000],
	['minute', 60_000]
];
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

/** How long before `now` the ISO time `iso` was, such as "3 days ago", or "just now" inside a minute. */
export function ago(iso: string, now = Date.now()): string {
	const elapsed = now - new Date(iso).getTime();
	for (const [unit, ms] of UNITS) {
		if (elapsed >= ms) return relative.format(-Math.floor(elapsed / ms), unit);
	}
	return 'just now';
}

/** The line under a queue's name: how much is left of it, and the song it is on, if known. */
export function leftOf(upNext: number, title?: string): string {
	const left = `${upNext.toLocaleString()} up next`;
	return title ? `${left} · ${title}` : left;
}

/** The parts a list of kept queues is read in, newest first: when each was last active. */
export type Since = 'Today' | 'Yesterday' | 'Earlier';

/** Which part of the list a queue last active at the ISO time `iso` is in, by the days of `now`. */
export function since(iso: string, now = new Date()): Since {
	const at = new Date(iso);
	const dayStart = (back: number) =>
		new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
	if (at >= dayStart(0)) return 'Today';
	return at >= dayStart(1) ? 'Yesterday' : 'Earlier';
}
