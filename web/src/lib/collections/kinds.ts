// What differs between albums, artists, playlists and tags as collections: one entry each, so a
// kind is data and the page that shows it is the same component (`design/web.md`, Interface).

import { listAlbums, listArtists, listPlaylists, listTags, type Query } from '$lib/api/client';
import type {
	AlbumSummary,
	ArtistSummary,
	Page,
	Playlist,
	Tag,
	TagsByType,
	TagType
} from '$lib/api/types';
import type { Kind } from '$lib/catalog/kinds';
import { albumArtists, albumCard, artistCard, playlistCard, tagCard, type Card } from '$lib/cards';
import { type ColumnId, columnTagType } from '$lib/columns';
import { deleted } from '$lib/deletions.svelte';
import { formatDate, formatDuration, plural, releaseYear } from '$lib/format';
import { DEPENDS } from '$lib/live.svelte';
import { marks } from '$lib/marks.svelte';
import { tagTypeName, tagTypePlural } from '$lib/tags';
import type { SortOrder } from '$lib/sorting';

export type CollectionKind = 'album' | 'artist' | 'playlist' | 'tag';

/** A sort a collection offers, by the API's name, and the order choosing it first gives. */
export type SortOption = { key: string; label: string; first: SortOrder };

/** A sort other than the name's, which is also a column of its kind's table: what an item shows in it. */
export type ColumnSort<T> = SortOption & { cell: (item: T) => string };

/** A collection's sort: one of its options' keys, and which way. */
export type CollectionSort = { key: string; order: SortOrder };

export type CollectionSpec<T> = {
	kind: CollectionKind;
	/** What its items are called, for one and for more, in lower case. */
	noun: (query: Query, tagTypes: readonly TagType[]) => [one: string, many: string];
	/** Its sorts: the name's, then the others, each a column of its table. */
	sorts: readonly [SortOption, ...ColumnSort<T>[]];
	/** The sort a collection has when its URL names none. */
	start: CollectionSort;
	/** Whether the collection can be narrowed by tags. */
	filters: boolean;
	/** An item's tags, where its kind's items carry them, so that a tag type can be a column of its table. */
	tags?: (item: T) => TagsByType;
	list: (f: typeof fetch, lib: string, query: Query) => Promise<Page<T>>;
	card: (item: T) => Card;
	/** An item's subtitle less what the table's columns `shown` show; its card's subtitle where omitted. */
	subtitleBeside?: (item: T, shown: readonly ColumnId[]) => string;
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

const day = (iso: string | undefined) => (iso ? formatDate(iso) : '');

const album: CollectionSpec<AlbumSummary> = {
	kind: 'album',
	noun: () => ['album', 'albums'],
	sorts: [
		NAME,
		{ key: 'artist', label: 'Artist', first: 'asc', cell: albumArtists },
		{ key: 'dateAdded', label: 'Date added', first: 'desc', cell: (a) => day(a.addedAt) },
		{
			key: 'releaseDate',
			label: 'Release date',
			first: 'desc',
			cell: (a) => releaseYear(a.releaseDate) ?? ''
		},
		{ key: 'duration', label: 'Duration', first: 'desc', cell: (a) => formatDuration(a.durationUs) }
	],
	start: START,
	filters: true,
	tags: (a) => a.tags,
	list: listAlbums,
	card: albumCard,
	subtitleBeside: (a, shown) =>
		[
			shown.includes('artist') ? '' : albumArtists(a),
			shown.includes('releaseDate') ? '' : releaseYear(a.releaseDate)
		]
			.filter(Boolean)
			.join(' · '),
	depends: DEPENDS.albums,
	empty: 'No albums yet. They appear here as the library is scanned.'
};

const artist: CollectionSpec<ArtistSummary> = {
	kind: 'artist',
	noun: () => ['artist', 'artists'],
	sorts: [
		NAME,
		{ key: 'dateAdded', label: 'Date added', first: 'desc', cell: (a) => day(a.addedAt) }
	],
	start: START,
	filters: true,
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
		{ key: 'created', label: 'Created', first: 'desc', cell: (p) => day(p.createdAt) },
		{ key: 'modified', label: 'Modified', first: 'desc', cell: (p) => day(p.modifiedAt) }
	],
	start: START,
	filters: false,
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
	sorts: [
		NAME,
		{ key: 'trackCount', label: 'Songs', first: 'desc', cell: (t) => t.trackCount.toLocaleString() }
	],
	start: START,
	filters: false,
	list: listTags,
	card: tagCard,
	subtitleBeside: (t, shown) => (shown.includes('trackCount') ? '' : plural(t.trackCount, 'song')),
	depends: DEPENDS.tags,
	empty: 'Nothing here yet. It appears as the library’s files are scanned.'
};

export const COLLECTIONS = { album, artist, playlist, tag };

/** `kind`'s description, for code that handles every kind alike and so sees its items as unknown. */
export const collectionOf = (kind: CollectionKind) =>
	COLLECTIONS[kind] as unknown as CollectionSpec<unknown>;

/** The sorts of `spec` other than the name's: the columns of its table. */
export function columnSorts<T>(spec: CollectionSpec<T>): readonly ColumnSort<T>[] {
	const [, ...columns] = spec.sorts;
	return columns;
}

/** An item as a row of its kind's table: its card, the text of each column, and its second line. */
export type CollectionRow = {
	card: Card;
	/** The text of column `id`: a sort's, or a tag type's tags. */
	cell: (id: ColumnId) => string;
	/** Its card's subtitle less what the columns `shown` show. */
	beside: (shown: readonly ColumnId[]) => string;
};

/**
 * Gives `spec`'s row of each item, made once and kept while the item is, so a page added to the
 * list makes only its own rows and those loaded already draw nothing again.
 */
export function collectionRows<T>(spec: CollectionSpec<T>): (item: T) => CollectionRow {
	const cells = new Map(columnSorts(spec).map((sort) => [sort.key, sort.cell]));
	const rowOf = (item: T): CollectionRow => {
		const card = spec.card(item);
		return {
			card,
			cell: (id) => {
				const type = columnTagType(id);
				if (type === undefined) return cells.get(id)?.(item) ?? '';
				return (spec.tags?.(item)[type] ?? []).map((tag) => tag.name).join(', ');
			},
			beside: (shown) => spec.subtitleBeside?.(item, shown) ?? card.subtitle
		};
	};
	const made = new WeakMap<object, CollectionRow>();
	return (item) => {
		let row = made.get(item as object);
		if (!row) made.set(item as object, (row = rowOf(item)));
		return row;
	};
}
