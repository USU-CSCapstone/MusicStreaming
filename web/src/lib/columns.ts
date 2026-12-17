// The columns of a table of items (`requirements/conventions.md` §4.1): which a list can show, which it
// shows until the user chooses, and how the shown ones sit in a row's grid. Title always shows,
// and is not one of these.

import type { TagType } from './api/types';
import { FIELD_LABELS, type SortField } from './sorting';
import { tagTypeName } from './tags';

/**
 * A column the user can show: the key of a sort other than the name's, or a tag type's column
 * (`tagColumn`).
 */
export type ColumnId = string;

/** A column the user can show, and for a tag type's column, the type. */
export type ColumnOption = { id: ColumnId; label: string; tagType?: TagType };

/** The column of tag type `key`. */
export const tagColumn = (key: string): ColumnId => `tag:${key}`;

/** The tag type a column lists, `undefined` for any other. */
export const columnTagType = (id: ColumnId): string | undefined =>
	id.startsWith('tag:') ? id.slice(4) : undefined;

/** `columns`, then a column for each of `tagTypes`. */
export function withTagColumns(
	columns: readonly ColumnOption[],
	tagTypes: readonly TagType[]
): ColumnOption[] {
	return [
		...columns,
		...tagTypes.map((type) => ({
			id: tagColumn(type.key),
			label: tagTypeName(type.key, tagTypes),
			tagType: type
		}))
	];
}

/** What a song list can show: its sort fields but Title, then a column for each tag type. */
export function columnOptions(
	fields: readonly SortField[],
	tagTypes: readonly TagType[]
): ColumnOption[] {
	return withTagColumns(
		fields.flatMap((field) =>
			field === 'title' ? [] : [{ id: field, label: FIELD_LABELS[field] }]
		),
		tagTypes
	);
}

/**
 * The columns that stay shown whatever was chosen, and why: those of the tag types `filtered`,
 * so the filter has its heading, and the sort's, so the list shows how it is sorted and the
 * heading steps it back to unsorted (`requirements/conventions.md` §4.1).
 */
export function lockedColumns(
	filtered: readonly string[],
	sorted: ColumnId | undefined
): Map<ColumnId, string> {
	const locked = new Map<ColumnId, string>(filtered.map((key) => [tagColumn(key), 'Filtered']));
	if (sorted !== undefined) locked.set(sorted, 'Sorted');
	return locked;
}

/** What a list shows until the user chooses: every column it showed before they were chosen. */
export function defaultColumns(fields: readonly SortField[]): ColumnId[] {
	return fields.flatMap((field) => (field === 'title' || field === 'year' ? [] : [field]));
}

/**
 * The options to show, in the options' order: those `chosen`, and those `locked`, which stay
 * shown whatever was chosen. A chosen column no option names any more, such as a tag type the
 * library lost, is dropped.
 */
export function shownColumns(
	options: readonly ColumnOption[],
	chosen: readonly ColumnId[],
	locked: { has(id: ColumnId): boolean }
): ColumnOption[] {
	return options.filter((option) => chosen.includes(option.id) || locked.has(option.id));
}

/** A row's grid where the list is wide, as CSS the list's custom properties hold. */
export type RowGrid = {
	columns: string;
	/** A song's two lines: its title, and under it its artists. */
	areas: string;
	/** The header's one line. */
	head: string;
};

/** The grid area of the `n`th tag column. */
export const tagArea = (n: number) => `t${n}`;

const WIDTHS: Record<string, string> = {
	album: 'minmax(0, 2fr)',
	year: '56px',
	added: '104px',
	duration: '56px'
};

/**
 * The grid of a wide row showing `shown`, in their order, between the title and the like button:
 * the number, the artwork where there is any, the title, each column, the like button, and the
 * duration if it shows, then the actions button. A tag column's area is `tagArea` of its place
 * among the tag columns.
 */
export function rowGrid(shown: readonly ColumnOption[], artwork: boolean): RowGrid {
	let tags = 0;
	const middle = shown.filter((o) => o.id !== 'duration' && o.id !== 'artist');
	const named = middle.map((o) => ({
		area: o.tagType ? tagArea(tags++) : o.id,
		width: WIDTHS[o.id] ?? 'minmax(0, 1.5fr)'
	}));
	const duration = shown.some((o) => o.id === 'duration');
	const cells = [
		{ area: 'num', width: '32px' },
		...(artwork ? [{ area: 'thumb', width: '40px' }] : []),
		{ area: 'title', width: 'minmax(0, 3fr)' },
		...named,
		{ area: 'heart', width: '32px' },
		...(duration ? [{ area: 'duration', width: WIDTHS.duration }] : []),
		{ area: 'more', width: '36px' }
	];
	const line = (title: string) =>
		cells.map((cell) => (cell.area === 'title' ? title : cell.area)).join(' ');
	const artists = shown.some((o) => o.id === 'artist');
	return {
		columns: cells.map((cell) => cell.width).join(' '),
		areas: `'${line('title')}' '${line(artists ? 'artist' : 'title')}'`,
		head: `'${line('title')}'`
	};
}

/**
 * The grid of a wide row of a collection's list showing `shown`: the artwork, the name, each
 * column in its order, and the download state's fixed track, so no row's columns drift from the
 * heading's. The artwork's and the download state's widths are `app.css`'s card row tokens.
 */
export function collectionGrid(shown: readonly ColumnOption[]): string {
	const widths = shown.map((o) => (o.tagType ? 'minmax(0, 1.5fr)' : 'minmax(0, 1fr)'));
	return ['var(--card-row-art)', 'minmax(0, 2fr)', ...widths, 'var(--card-row-held)'].join(' ');
}
