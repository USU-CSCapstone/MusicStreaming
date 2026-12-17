import { describe, expect, it } from 'vitest';
import type { AlbumSummary, Tag } from '$lib/api/types';
import { COLLECTIONS, collectionRows } from './kinds';

const album = {
	id: 'a',
	title: 'Signal',
	artists: [
		{ id: '1', name: 'Aurora Lane' },
		{ id: '2', name: 'Kit' }
	],
	releaseDate: '2023-05',
	durationUs: 125_000_000,
	trackCount: 1,
	image: null,
	tags: {
		genre: [
			{ id: '30', name: 'Rock' },
			{ id: '31', name: 'Folk' }
		]
	}
} as unknown as AlbumSummary;
const tag = { id: 't', type: 'genre', name: 'Rock', trackCount: 1200 } as Tag;

describe('collectionRows', () => {
	it("says what an album's row shows in each column, from its sort or its tag type", () => {
		const row = collectionRows(COLLECTIONS.album)(album);
		expect(
			['artist', 'releaseDate', 'duration', 'tag:genre', 'tag:mood', 'dateAdded'].map(row.cell)
		).toEqual(['Aurora Lane, Kit', '2023', '2:05', 'Rock, Folk', '', '']);
	});

	it('says a tag’s songs, and nothing for a column its kind has not', () => {
		const row = collectionRows(COLLECTIONS.tag)(tag);
		expect([row.cell('trackCount'), row.cell('created')]).toEqual([(1200).toLocaleString(), '']);
	});

	it("leaves out of a row's second line what its columns show", () => {
		const albumRow = collectionRows(COLLECTIONS.album)(album);
		expect(albumRow.beside(['artist', 'releaseDate'])).toBe('');
		expect(albumRow.beside(['releaseDate'])).toBe('Aurora Lane, Kit');
		expect(albumRow.beside([])).toBe(albumRow.card.subtitle);
		const tagRow = collectionRows(COLLECTIONS.tag)(tag);
		expect([tagRow.beside(['trackCount']), tagRow.beside([])]).toEqual(['', tagRow.card.subtitle]);
	});

	it('makes each item’s row once, and a new one for a new item', () => {
		const rowOf = collectionRows(COLLECTIONS.album);
		expect(rowOf(album)).toBe(rowOf(album));
		expect(rowOf({ ...album })).not.toBe(rowOf(album));
	});
});
