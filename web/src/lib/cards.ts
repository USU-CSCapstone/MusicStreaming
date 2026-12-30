// Albums, artists, playlists, and tags as the one shape collection views render.

import { resolve } from '$app/paths';
import type {
	AlbumSummary,
	ArtistRef,
	ArtistSummary,
	ImageRef,
	Playlist,
	SearchResult,
	Tag
} from './api/types';
import type { IconName } from './components/Icon.svelte';
import { albumTitle, artistName, plural, releaseYear } from './format';

/** How a kind's artwork is drawn: albums and songs square, artists round, playlists stacked, tags a plain tile of their own colour. */
export type Shape = 'square' | 'circle' | 'stack' | 'tile';

export type Card = {
	/** What it is, and how many songs it holds, for queueing and dragging it. */
	type: 'album' | 'artist' | 'playlist' | 'tag';
	count: number;
	id: string;
	href: string;
	title: string;
	subtitle: string;
	image: ImageRef | null;
	icon: IconName;
	shape: Shape;
	/** An album's credited artists, for a link to each. */
	artists?: ArtistRef[];
	/** The stand-in's colour, where it is fixed rather than picked by the ID. */
	hue?: number;
};

/** The hue of Liked Songs' artwork, the accent's: always a heart, never a mosaic of its songs. */
export const LIKED_HUE = 252;

/**
 * A playlist's artwork: a mosaic of its songs' albums, or for Liked Songs a heart
 * (`requirements/playlists.md` §11).
 */
export function playlistArt(p: Playlist): { image: ImageRef | null; icon: IconName; hue?: number } {
	return p.kind === 'liked'
		? { image: null, icon: 'liked', hue: LIKED_HUE }
		: { image: p.image, icon: 'playlist' };
}

/** The card for an album, with its song count for queueing and dragging. */
export function albumCard(a: AlbumSummary): Card {
	const artists = a.artists.map((x) => artistName(x.name)).join(', ');
	const year = releaseYear(a.releaseDate);
	return {
		type: 'album',
		count: a.trackCount,
		id: a.id,
		href: resolve('/albums/[id]', { id: a.id }),
		title: albumTitle(a.title),
		subtitle: [artists, year].filter(Boolean).join(' · '),
		image: a.image,
		icon: 'album',
		shape: 'square',
		artists: a.artists
	};
}

/** The card for an artist, with its song count for queueing and dragging. */
export function artistCard(a: ArtistSummary): Card {
	return {
		type: 'artist',
		count: a.trackCount,
		id: a.id,
		href: resolve('/artists/[id]', { id: a.id }),
		title: artistName(a.name),
		subtitle: a.albumCount > 0 ? plural(a.albumCount, 'album') : plural(a.trackCount, 'song'),
		image: a.image,
		icon: 'artist',
		shape: 'circle'
	};
}

/** The card for a tag, which leads to its page, with its song count for queueing and dragging. */
export function tagCard(t: Tag): Card {
	return {
		type: 'tag',
		count: t.trackCount,
		id: t.id,
		href: resolve('/tags/[id]', { id: t.id }),
		title: t.name,
		subtitle: plural(t.trackCount, 'song'),
		image: null,
		icon: 'tag',
		shape: 'tile'
	};
}

/** The card for a playlist, with its song count for queueing and dragging. */
export function playlistCard(p: Playlist): Card {
	return {
		type: 'playlist',
		count: p.trackCount,
		id: p.id,
		href: resolve('/playlists/[id]', { id: p.id }),
		title: p.title,
		subtitle: plural(p.trackCount, 'song'),
		...playlistArt(p),
		shape: 'stack'
	};
}

/** The card for a search's result, where it is an album, artist, playlist or tag; a song has none. */
export function resultCard(r: SearchResult): Card | null {
	if (r.album) return albumCard(r.album);
	if (r.artist) return artistCard(r.artist);
	if (r.playlist) return playlistCard(r.playlist);
	if (r.tag) return tagCard(r.tag);
	return null;
}
