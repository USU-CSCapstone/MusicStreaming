// Albums, artists, playlists, and tags as the one shape collection views render.

import { resolve } from '$app/paths';
import type {
	AlbumSummary,
	ArtistRef,
	ArtistSummary,
	ImageRef,
	Playlist,
	SearchResult,
	Tag,
	TagType
} from './api/types';
import type { IconName } from './components/Icon.svelte';
import { albumTitle, artistName, plural, releaseYear } from './format';
import { tagTypeName } from './tags';

/** How a kind's artwork is drawn: albums and songs square, artists round, playlists stacked, tags a plain tile of their own colour. */
export type Shape = 'square' | 'circle' | 'stack' | 'tile';

/** The shape each kind of card is drawn in, and its page's artwork too. */
export const SHAPES: Record<Card['type'], Shape> = {
	album: 'square',
	artist: 'circle',
	playlist: 'stack',
	tag: 'tile'
};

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

/** An album's credited artists, by name. */
export const albumArtists = (a: AlbumSummary) =>
	a.artists.map((x) => artistName(x.name)).join(', ');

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
	return {
		type: 'album',
		count: a.trackCount,
		id: a.id,
		href: resolve('/albums/[id]', { id: a.id }),
		title: albumTitle(a.title),
		subtitle: [albumArtists(a), releaseYear(a.releaseDate)].filter(Boolean).join(' · '),
		image: a.image,
		icon: 'album',
		shape: SHAPES.album,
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
		shape: SHAPES.artist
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
		shape: SHAPES.tag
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
		shape: SHAPES.playlist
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

const KINDS: Record<Card['type'], string> = {
	album: 'Album',
	artist: 'Artist',
	playlist: 'Playlist',
	tag: 'Tag'
};

/**
 * What a search's result is called where it is named: its tag's type, or its card's kind; null
 * for a song or lyrics, which have no card.
 */
export function resultKind(r: SearchResult, tagTypes: readonly TagType[]): string | null {
	if (r.tag) return tagTypeName(r.tag.type, tagTypes);
	const card = resultCard(r);
	return card ? KINDS[card.type] : null;
}
