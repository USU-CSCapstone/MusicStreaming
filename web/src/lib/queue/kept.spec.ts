import { describe, expect, it } from 'vitest';
import { ago, contextLabel, leftOf, namedBy, since } from './kept';

describe('kept queues', () => {
	it('names a context, by its name when it has one', () => {
		expect(contextLabel({ type: 'album', id: '1' }, 'Signal')).toBe('Signal');
		expect(contextLabel({ type: 'album', id: '1' })).toBe('An album');
		expect(contextLabel({ type: 'search', query: 'x', section: 'tracks' })).toBe('Search “x”');
		expect(contextLabel({ type: 'library' })).toBe('Your library');
		expect(namedBy({ type: 'playlist', id: '4' })).toEqual({ kind: 'playlist', id: '4' });
		expect(namedBy({ type: 'library' })).toBeNull();
	});

	it('names a tag, once looked up', () => {
		expect(namedBy({ type: 'tag', id: '8' })).toEqual({ kind: 'tag', id: '8' });
		expect(contextLabel({ type: 'tag', id: '8' }, 'Ska')).toBe('Ska');
	});

	it('says how much is left, and the song it is on where that is known', () => {
		expect(leftOf(1200, 'Brain Stew')).toBe(`${(1200).toLocaleString()} up next · Brain Stew`);
		expect(leftOf(0)).toBe('0 up next');
	});

	it('parts a list by the days of whoever reads it, not by hours', () => {
		const now = new Date(2026, 10, 2, 0, 30);
		expect(since(new Date(2026, 10, 2, 0, 5).toISOString(), now)).toBe('Today');
		expect(since(new Date(2026, 10, 1, 23, 55).toISOString(), now)).toBe('Yesterday');
		expect(since(new Date(2026, 9, 31, 23, 55).toISOString(), now)).toBe('Earlier');
	});

	it('says how long ago a queue was last active', () => {
		const now = Date.parse('2026-11-02T12:00:00Z');
		expect(ago('2026-11-02T11:59:40Z', now)).toBe('just now');
		expect(ago('2026-11-02T11:15:00Z', now)).toBe('45 minutes ago');
		expect(ago('2026-10-30T12:00:00Z', now)).toBe('3 days ago');
	});
});
