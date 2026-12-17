import { describe, expect, it } from 'vitest';
import type { Playlist } from './api/types';
import type { AlbumSummary, ArtistSummary, SearchResult, Tag } from './api/types';
import {
	albumCard,
	artistCard,
	cardCell,
	LIKED_HUE,
	playlistCard,
	resultKind,
	tagCard
} from './cards';

const playlist = {
	id: 'p1',
	libraryId: '1',
	kind: 'saved',
	title: 'Road Trip',
	trackCount: 2,
	image: { id: 'm1-2-3-4', placeholder: null }
} as Playlist;

describe('playlistCard', () => {
	it('shows a playlist’s mosaic, and Liked Songs a heart in the accent', () => {
		expect(playlistCard(playlist)).toMatchObject({ image: playlist.image, icon: 'playlist' });
		expect(playlistCard(playlist).hue).toBeUndefined();
		const liked = playlistCard({ ...playlist, kind: 'liked', title: 'Liked Songs' });
		expect(liked).toMatchObject({ image: null, icon: 'liked', hue: LIKED_HUE });
	});
});

describe('card shapes', () => {
	it('draws each kind in its own shape', () => {
		expect(
			albumCard({ id: 'a', artists: [], trackCount: 1 } as unknown as AlbumSummary).shape
		).toBe('square');
		expect(artistCard({ id: 'a', trackCount: 1, albumCount: 0 } as ArtistSummary).shape).toBe(
			'circle'
		);
		expect(playlistCard(playlist).shape).toBe('stack');
		expect(tagCard({ id: 't', trackCount: 1 } as Tag).shape).toBe('tile');
	});
});

describe('resultKind', () => {
	it.each([
		[{ album: { id: 'a', artists: [], trackCount: 1 } }, 'Album'],
		[{ artist: { id: 'r', trackCount: 1, albumCount: 0 } }, 'Artist'],
		[{ playlist }, 'Playlist'],
		[{ tag: { id: 't', type: 'era', value: 'Nineties' } }, 'Decade'],
		[{ track: { id: 's' } }, null]
	])('names %o as %s', (result, kind) => {
		const tagTypes = [{ key: 'era', name: 'Decade', tagCount: 1 }];
		expect(resultKind(result as unknown as SearchResult, tagTypes as never)).toBe(kind);
	});
});

describe('cardCell', () => {
	const album = {
		id: 'a',
		artists: [
			{ id: '1', name: 'Aurora Lane' },
			{ id: '2', name: 'Kit' }
		],
		releaseDate: '2023-05',
		durationUs: 125_000_000,
		trackCount: 1,
		tags: {
			genre: [
				{ id: '30', name: 'Rock' },
				{ id: '31', name: 'Folk' }
			]
		}
	} as unknown as AlbumSummary;

	it("says what an album's row shows in each column, from its sort's key or its tag type", () => {
		const card = albumCard(album);
		expect(cardCell(card, 'artist')).toBe('Aurora Lane, Kit');
		expect(cardCell(card, 'releaseDate')).toBe('2023-05');
		expect(cardCell(card, 'duration')).toBe('2:05');
		expect(cardCell(card, 'tag:genre')).toBe('Rock, Folk');
		expect(cardCell(card, 'tag:mood')).toBe('');
		expect(cardCell(card, 'dateAdded')).toBe('');
	});

	it('says a tag’s songs, and nothing for a column its kind has not', () => {
		const card = tagCard({ id: 't', type: 'genre', name: 'Rock', trackCount: 1200 } as Tag);
		expect(cardCell(card, 'trackCount')).toBe((1200).toLocaleString());
		expect(cardCell(card, 'created')).toBe('');
	});
});
