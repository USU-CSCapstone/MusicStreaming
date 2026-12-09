import { describe, expect, it } from 'vitest';
import type { TrackSummary } from '$lib/api/types';
import { albumCard } from '$lib/cards';
import { cardTarget, labelOf, trackTarget } from './target';

const track = { id: 't1', title: 'Signal' } as TrackSummary;
const album = albumCard({
	id: 'a1',
	title: 'Static',
	artists: [],
	releaseDate: null,
	trackCount: 3,
	image: null
} as unknown as Parameters<typeof albumCard>[0]);

describe('labelOf', () => {
	it('is a track’s bare title and a card’s quoted', () => {
		expect(labelOf(trackTarget(track))).toBe('Signal');
		expect(labelOf(cardTarget(album))).toBe('“Static”');
	});

	it('counts a selection’s songs and names a view', () => {
		expect(labelOf({ kind: 'tracks', tracks: [track, track] })).toBe('2 songs');
		const adding = { label: '', count: 0, refs: [], tracks: async () => [] };
		expect(labelOf({ kind: 'view', label: 'all songs', adding })).toBe('all songs');
	});
});
