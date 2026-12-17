// The columns of a table of items (`requirements/conventions.md` §4.1): which a list can show, which it
// shows until the user chooses, and how the shown ones sit in a row's grid. Title always shows,
// and is not one of these.

import type { TagType } from './api/types';
import { FIELD_LABELS, type SortField } from './sorting';
import { tagTypeName } from './tags';

/** A column the user can show: a sort field other than Title, or a tag type's column. */
export type ColumnId = Exclude<SortField, 'title'> | `tag:${string}`;

export type ColumnOption = { id: ColumnId; label: string };

/** The column of tag type `key`. */
export const tagColumn = (key: string): ColumnId => `tag:${key}`;

/** The tag type a column lists, `undefined` for any other. */
export const columnTagType = (id: ColumnId): string | undefined =>
	id.startsWith('tag:') ? id.slice(4) : undefined;

/** What a list can show: its sort fields but Title, then a column for each tag type. */
export function columnOptions(
	fields: readonly SortField[],
	tagTypes: readonly TagType[]
): ColumnOption[] {
	return [
		...fields.flatMap((field) =>
			field === 'title' ? [] : [{ id: field, label: FIELD_LABELS[field] }]
		),
		...tagTypes.map((type) => ({
			id: tagColumn(type.key),
			label: tagTypeName(type.key, tagTypes)
		}))
	];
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
	locked: ReadonlySet<ColumnId>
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
		area: columnTagType(o.id) === undefined ? o.id : tagArea(tags++),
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
