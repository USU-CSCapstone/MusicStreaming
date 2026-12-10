import { describe, expect, it } from 'vitest';
import { readSortParams, writeSortParams } from './sort-params';

describe('writeSortParams', () => {
	const url = new URL('https://jewelcase.test/search?q=signal#top');

	it('sets the sort and keeps the rest of the URL', () => {
		const sorted = writeSortParams(url, { key: 'title', order: 'desc' });
		expect(sorted.href).toBe('https://jewelcase.test/search?q=signal&sort=title&order=desc#top');
		expect(url.href).toBe('https://jewelcase.test/search?q=signal#top');
	});

	it('round-trips through readSortParams', () => {
		const sort = { key: 'duration', order: 'asc' } as const;
		expect(readSortParams(writeSortParams(url, sort).searchParams, () => true)).toEqual(sort);
	});

	it('takes the sort out for none', () => {
		const sorted = writeSortParams(url, { key: 'album', order: 'asc' });
		expect(writeSortParams(sorted, null).href).toBe(url.href);
	});
});
