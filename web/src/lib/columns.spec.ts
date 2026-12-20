import { describe, expect, it } from 'vitest';
import { ALBUM_FIELDS, FIELDS, PLAYLIST_FIELDS } from './sorting';
import {
	collectionGrid,
	columnOptions,
	defaultColumns,
	lockedColumns,
	rowGrid,
	shownColumns,
	tagColumn
} from './columns';

const types = [
	{ key: 'genre', tagCount: 3 },
	{ key: 'mood', tagCount: 2 }
];

describe('columnOptions', () => {
	it("lists a list's fields but Title, then a column for each tag type", () => {
		expect(columnOptions(PLAYLIST_FIELDS, types)).toEqual([
			{ id: 'artist', label: 'Artist' },
			{ id: 'album', label: 'Album' },
			{ id: 'year', label: 'Year' },
			{ id: 'added', label: 'Date added' },
			{ id: 'duration', label: 'Duration' },
			{ id: 'tag:genre', label: 'Genre', tagType: types[0] },
			{ id: 'tag:mood', label: 'Mood', tagType: types[1] }
		]);
		expect(columnOptions(ALBUM_FIELDS, []).map((o) => o.id)).toEqual(['artist', 'duration']);
	});
});

describe('defaultColumns', () => {
	it('is what lists showed before columns were chosen: every field but Title and Year', () => {
		expect(defaultColumns(FIELDS)).toEqual(['artist', 'album', 'duration']);
		expect(defaultColumns(PLAYLIST_FIELDS)).toEqual(['artist', 'album', 'added', 'duration']);
	});
});

describe('shownColumns', () => {
	const options = columnOptions(FIELDS, types);

	it("shows the chosen ones in the options' order, and drops one no option names", () => {
		const chosen = ['tag:mood', 'year', 'tag:gone', 'artist'] as const;
		expect(shownColumns(options, chosen, new Set()).map((o) => o.id)).toEqual([
			'artist',
			'year',
			'tag:mood'
		]);
	});

	it('keeps a locked column shown though it was not chosen', () => {
		const shown = shownColumns(options, ['album'], new Set([tagColumn('genre')]));
		expect(shown.map((o) => o.id)).toEqual(['album', 'tag:genre']);
	});
});

describe('rowGrid', () => {
	const shown = (ids: string[]) => columnOptions(FIELDS, types).filter((o) => ids.includes(o.id));

	it('places each column between the title and the like button, the duration after it, the artists under the title', () => {
		const grid = rowGrid(shown(['artist', 'album', 'tag:mood', 'duration']), true);
		expect(grid.areas).toBe(
			"'num thumb title album t0 heart duration more' 'num thumb artist album t0 heart duration more'"
		);
		expect(grid.head).toBe("'num thumb title album t0 heart duration more'");
	});

	it('lets the title fill both lines without artists, and drops what is not shown', () => {
		const grid = rowGrid(shown(['year']), false);
		expect(grid.areas).toBe("'num title year heart more' 'num title year heart more'");
	});

	it('names tag columns by their place among the tag columns', () => {
		const grid = rowGrid(shown(['tag:genre', 'tag:mood']), true);
		expect(grid.head).toBe("'num thumb title t0 t1 heart more'");
	});
});

describe('lockedColumns', () => {
	it('locks each filtered type’s column and the sort’s, each with its reason', () => {
		expect(lockedColumns(['genre'], 'year')).toEqual(
			new Map([
				['tag:genre', 'Filtered'],
				['year', 'Sorted']
			])
		);
		expect(lockedColumns([], undefined).size).toBe(0);
	});
});

describe('collectionGrid', () => {
	it('gives the artwork, the name, each column, and the download state their tracks', () => {
		const shown = [
			{ id: 'artist', label: 'Artist' },
			{ id: 'tag:genre', label: 'Genre', tagType: types[0] }
		];
		expect(collectionGrid(shown)).toBe(
			'var(--card-row-art) minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1.5fr) var(--card-row-held)'
		);
		expect(collectionGrid([])).toBe('var(--card-row-art) minmax(0, 2fr) var(--card-row-held)');
	});
});
