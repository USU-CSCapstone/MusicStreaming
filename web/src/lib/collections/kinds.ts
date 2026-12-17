// What differs between albums, artists, playlists and tags as collections: one entry each, so a
// kind is data and the page that shows it is the same component (`design/web.md`, Interface).

import { listAlbums, listArtists, listPlaylists, listTags, type Query } from '$lib/api/client';
import type { AlbumSummary, ArtistSummary, Page, Playlist, Tag, TagType } from '$lib/api/types';
import type { Kind } from '$lib/catalog/kinds';
import { albumCard, artistCard, playlistCard, tagCard, type Card } from '$lib/cards';
import { deleted } from '$lib/deletions.svelte';
import { DEPENDS } from '$lib/live.svelte';
import { marks } from '$lib/marks.svelte';
import { tagTypeName, tagTypePlural } from '$lib/tags';
import type { SortOrder } from '$lib/sorting';

export type CollectionKind = 'album' | 'artist' | 'playlist' | 'tag';

/** A sort a collection offers, by the API's name, and the order choosing it first gives. */
export type SortOption = { key: string; label: string; first: SortOrder };

/** A collection's sort: one of its options' keys, and which way. */
export type CollectionSort = { key: string; order: SortOrder };

export type CollectionSpec<T> = {
	kind: CollectionKind;
	/** What its items are called, for one and for more, in lower case. */
	noun: (query: Query, tagTypes: readonly TagType[]) => [one: string, many: string];
	sorts: readonly SortOption[];
	/** The sort a collection has when its URL names none. */
	start: CollectionSort;
	/** Whether the collection can be narrowed by tags. */
	filters: boolean;
	/** Whether its items carry tags, so that a tag type can be a column of its list. */
	tagged: boolean;
	list: (f: typeof fetch, lib: string, query: Query) => Promise<Page<T>>;
	card: (item: T) => Card;
	/** The kinds of change that make the list read again. */
	depends: readonly Kind[];
	empty: string;
	/** The items to show of those loaded, where some are left out for now. */
	shown?: (items: T[]) => T[];
	/** Told the items loaded, as they come. */
	noted?: (items: T[]) => void;
};

const NAME: SortOption = { key: 'name', label: 'Name', first: 'asc' };
const START: CollectionSort = { key: 'name', order: 'asc' };

const album: CollectionSpec<AlbumSummary> = {
	kind: 'album',
	noun: () => ['album', 'albums'],
	sorts: [
		NAME,
		{ key: 'artist', label: 'Artist', first: 'asc' },
		{ key: 'dateAdded', label: 'Date added', first: 'desc' },
		{ key: 'releaseDate', label: 'Release date', first: 'desc' },
		{ key: 'duration', label: 'Duration', first: 'desc' }
	],
	start: START,
	filters: true,
	tagged: true,
	list: listAlbums,
	card: albumCard,
	depends: DEPENDS.albums,
	empty: 'No albums yet. They appear here as the library is scanned.'
};

const artist: CollectionSpec<ArtistSummary> = {
	kind: 'artist',
	noun: () => ['artist', 'artists'],
	sorts: [NAME, { key: 'dateAdded', label: 'Date added', first: 'desc' }],
	start: START,
	filters: true,
	tagged: false,
	list: listArtists,
	card: artistCard,
	depends: DEPENDS.artists,
	empty: 'No artists yet. They appear here as the library is scanned.'
};

const playlist: CollectionSpec<Playlist> = {
	kind: 'playlist',
	noun: () => ['playlist', 'playlists'],
	sorts: [
		NAME,
		{ key: 'created', label: 'Created', first: 'desc' },
		{ key: 'modified', label: 'Modified', first: 'desc' }
	],
	start: START,
	filters: false,
	tagged: false,
	list: listPlaylists,
	card: playlistCard,
	depends: DEPENDS.playlists,
	empty: 'No playlists yet.',
	// Deleted ones go at once, while their Undo is still on offer.
	shown: (items) => items.filter((p) => !deleted.has(p.id)),
	// How likes learn which playlist is Liked Songs.
	noted: (items) => marks.note(items)
};

const tag: CollectionSpec<Tag> = {
	kind: 'tag',
	// A plugin gives its type one name, for one tag and for more.
	noun: (query, types) => [
		tagTypeName(String(query.type), types).toLowerCase(),
		tagTypePlural(String(query.type), types).toLowerCase()
	],
	sorts: [NAME, { key: 'trackCount', label: 'Songs', first: 'desc' }],
	start: START,
	filters: false,
	tagged: false,
	list: listTags,
	card: tagCard,
	depends: DEPENDS.tags,
	empty: 'Nothing here yet. It appears as the library’s files are scanned.'
};

export const COLLECTIONS = { album, artist, playlist, tag };

/** `kind`'s description, for code that handles every kind alike and so sees its items as unknown. */
export const collectionOf = (kind: CollectionKind) =>
	COLLECTIONS[kind] as unknown as CollectionSpec<unknown>;
