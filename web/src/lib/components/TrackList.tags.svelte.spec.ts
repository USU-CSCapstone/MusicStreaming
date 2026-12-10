import { page } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Tag, TagType, TrackSummary } from '$lib/api/types';

const at = vi.hoisted(() => ({
	data: { library: { id: '1' }, tagTypes: [] as TagType[] },
	url: new URL('https://jewelcase.test/songs')
}));
vi.mock('$app/state', () => ({ page: at }));

const { default: TrackList } = await import('./TrackList.svelte');

const rock: Tag = {
	id: '30',
	type: 'genre',
	name: 'Rock',
	trackCount: 1,
	albumCount: 1,
	artistCount: 1
};
const song: TrackSummary = {
	id: '1',
	title: 'Daybreak',
	artists: [{ id: '21', name: 'Aurora Lane' }],
	album: { id: '31', title: 'Signal', artists: [], image: null },
	discNumber: 1,
	trackNumber: 1,
	durationUs: 2_000_000,
	releaseDate: '2023',
	tags: { genre: [rock] },
	explicit: false,
	audio: { codec: 'flac', lossless: true },
	availability: 'available',
	sortKeys: { title: 'daybreak', artist: 'aurora lane', album: 'signal' },
	liked: false
};

describe('TrackList.svelte tags', () => {
	beforeEach(async () => {
		await page.viewport(1280, 800);
		at.data.tagTypes = [{ key: 'genre', tagCount: 1 }];
	});

	it('draws no column for a tag type, filtered or not', async () => {
		render(TrackList, { tracks: [song], filter: { all: ['30'], any: [] } });
		await expect.element(page.getByText('Daybreak')).toBeVisible();
		await expect.element(page.getByText('Genre', { exact: true })).not.toBeInTheDocument();
		await expect.element(page.getByRole('link', { name: 'Rock' })).not.toBeInTheDocument();
	});

	it('leaves clearing a filter that leaves nothing to the toolbar', async () => {
		render(TrackList, {
			tracks: [],
			empty: 'No songs carry these tags.',
			filter: { all: ['31', '32'], any: [] }
		});
		await expect.element(page.getByText('No songs carry these tags.')).toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Clear filters' }))
			.not.toBeInTheDocument();
	});
});
