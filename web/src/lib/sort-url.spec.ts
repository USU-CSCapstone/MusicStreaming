import { describe, expect, it, vi } from 'vitest';
import { goto } from '$app/navigation';
import { currentSort, readSort, showSorted } from './sort-url';
import { ALBUM_FIELDS, FIELDS, PLAYLIST_FIELDS } from './sorting';

const at = vi.hoisted(() => ({ url: new URL('https://jewelcase.test/songs') }));
vi.mock('$app/state', () => ({ page: at }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));

const params = (query: string) => new URLSearchParams(query);

describe('readSort', () => {
	it('reads the field and order', () => {
		expect(readSort(params('sort=artist&order=desc'), FIELDS)).toEqual({
			field: 'artist',
			order: 'desc'
		});
	});

	it('is ascending unless the order says descending', () => {
		expect(readSort(params('sort=year'), FIELDS)).toEqual({ field: 'year', order: 'asc' });
		expect(readSort(params('sort=year&order=sideways'), FIELDS)?.order).toBe('asc');
	});

	it("is unsorted for a sort this list doesn't offer", () => {
		expect(readSort(params(''), FIELDS)).toBeNull();
		expect(readSort(params('sort=plays'), FIELDS)).toBeNull();
		// Date added is a playlist's alone.
		expect(readSort(params('sort=added'), FIELDS)).toBeNull();
		expect(readSort(params('sort=added'), PLAYLIST_FIELDS)).toEqual({
			field: 'added',
			order: 'asc'
		});
		// An album's own tracks share their album.
		expect(readSort(params('sort=album'), ALBUM_FIELDS)).toBeNull();
	});
});

describe("this page's sort", () => {
	it('is what the URL holds, among the sorts the list offers', () => {
		at.url = new URL('https://jewelcase.test/playlists/7?sort=added&order=desc');
		expect(currentSort(PLAYLIST_FIELDS)).toEqual({ field: 'added', order: 'desc' });
		expect(currentSort(FIELDS)).toBeNull();
	});

	it('changes in place: the same history entry, focus, and scroll', async () => {
		at.url = new URL('https://jewelcase.test/search?q=signal');
		await showSorted({ field: 'artist', order: 'asc' });
		expect(goto).toHaveBeenLastCalledWith(
			new URL('https://jewelcase.test/search?q=signal&sort=artist&order=asc'),
			{ replaceState: true, keepFocus: true, noScroll: true }
		);
	});
});
