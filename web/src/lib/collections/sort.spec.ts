import { describe, expect, it, vi } from 'vitest';
import { goto } from '$app/navigation';
import { COLLECTIONS } from './kinds';
import { chooseSort, readCollectionSort, showCollectionSorted, withCollectionSort } from './sort';

const at = vi.hoisted(() => ({ url: new URL('https://jewelcase.test/albums?tagAny=3') }));
vi.mock('$app/state', () => ({ page: at }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));

const spec = COLLECTIONS.album;
const params = (query: string) => new URLSearchParams(query);

describe('readCollectionSort', () => {
	it('reads the key and order', () => {
		expect(readCollectionSort(params('sort=dateAdded&order=desc'), spec)).toEqual({
			key: 'dateAdded',
			order: 'desc'
		});
	});

	it('is ascending unless the order says descending', () => {
		expect(readCollectionSort(params('sort=artist'), spec).order).toBe('asc');
		expect(readCollectionSort(params('sort=artist&order=sideways'), spec).order).toBe('asc');
	});

	it('reads as the start sort for none, or one the kind does not offer', () => {
		expect(readCollectionSort(params(''), spec)).toEqual(spec.start);
		expect(readCollectionSort(params('sort=bogus&order=desc'), spec)).toEqual(spec.start);
		// Songs are a tag's to sort by, not an album's.
		expect(readCollectionSort(params('sort=trackCount'), spec)).toEqual(spec.start);
		expect(readCollectionSort(params('sort=trackCount'), COLLECTIONS.tag).key).toBe('trackCount');
	});
});

describe('withCollectionSort', () => {
	const url = new URL('https://jewelcase.test/albums?tagAny=3&sort=artist&order=desc#top');

	it('replaces the sort and keeps the rest', () => {
		const next = withCollectionSort(url, { key: 'duration', order: 'asc' }, spec);
		expect(next.search).toBe('?tagAny=3&sort=duration&order=asc');
		expect(next.hash).toBe('#top');
	});

	it('leaves no parameter for the start sort', () => {
		expect(withCollectionSort(url, spec.start, spec).search).toBe('?tagAny=3');
	});
});

describe('chooseSort', () => {
	it('starts another option in the order it says', () => {
		const current = { key: 'name', order: 'asc' as const };
		expect(chooseSort(spec, current, 'dateAdded')).toEqual({ key: 'dateAdded', order: 'desc' });
		expect(chooseSort(spec, { key: 'dateAdded', order: 'desc' }, 'artist')).toEqual({
			key: 'artist',
			order: 'asc'
		});
	});

	it('flips the current option', () => {
		expect(chooseSort(spec, { key: 'name', order: 'asc' }, 'name')).toEqual({
			key: 'name',
			order: 'desc'
		});
		expect(chooseSort(spec, { key: 'dateAdded', order: 'desc' }, 'dateAdded').order).toBe('asc');
	});
});

it('shows the page sorted, replacing its history entry', async () => {
	await showCollectionSorted({ key: 'artist', order: 'asc' }, spec);
	expect(vi.mocked(goto).mock.calls[0][0]).toEqual(
		new URL('https://jewelcase.test/albums?tagAny=3&sort=artist&order=asc')
	);
	expect(vi.mocked(goto).mock.calls[0][1]).toMatchObject({ replaceState: true });
});

it('shows the start sort as none, so the address is the plain one', async () => {
	vi.mocked(goto).mockClear();
	at.url = new URL('https://jewelcase.test/albums?tagAny=3&sort=artist&order=desc');
	await showCollectionSorted(spec.start, spec);
	expect(vi.mocked(goto).mock.calls[0][0]).toEqual(
		new URL('https://jewelcase.test/albums?tagAny=3')
	);
	at.url = new URL('https://jewelcase.test/albums?tagAny=3');
});
