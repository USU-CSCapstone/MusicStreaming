import { page } from 'vitest/browser';
import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { TrackSummary } from '$lib/api/types';
import TrackList from './TrackList.svelte';

vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	listPlaylists: async () => ({ items: [], nextCursor: null, total: 0 })
}));

const track = (id: string, title: string): TrackSummary => ({
	id,
	title,
	artists: [{ id: '21', name: 'Aurora Lane' }],
	album: { id: '31', title: 'Signal', artists: [], image: null },
	discNumber: 1,
	trackNumber: Number(id),
	durationUs: 2_000_000,
	releaseDate: '2023',
	tags: {},
	explicit: false,
	audio: { codec: 'flac', lossless: true },
	availability: 'available',
	sortKeys: { title: title.toLowerCase(), artist: 'aurora lane', album: 'signal' },
	liked: false
});

afterEach(() => document.documentElement.style.removeProperty('--accent-wash'));

it('draws a selected row inside the row, not on the element that skips layout off screen', async () => {
	// Restyling thousands of `content-visibility` rows at once is quadratic in Chromium.
	document.documentElement.style.setProperty('--accent-wash', 'rgb(1, 2, 3)');
	render(TrackList, {
		tracks: [track('1', 'Signal Part 1'), track('2', 'Signal Part 2')],
		editable: true
	});
	await page.getByRole('button', { name: 'Signal Part 2', exact: true }).click();
	const li = page.getByRole('listitem').filter({ hasText: 'Signal Part 2' });
	await expect.element(li).toHaveClass(/selected/);
	const item = li.element() as HTMLElement;
	expect(getComputedStyle(item).contentVisibility).toBe('auto');
	expect(getComputedStyle(item).backgroundColor).not.toBe('rgb(1, 2, 3)');
	expect(getComputedStyle(item.querySelector('.row')!).backgroundColor).toBe('rgb(1, 2, 3)');
});
