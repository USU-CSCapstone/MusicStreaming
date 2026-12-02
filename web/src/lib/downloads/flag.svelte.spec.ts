import { afterEach, expect, it, vi } from 'vitest';
import { downloadsEnabled } from './flag';

afterEach(() => {
	localStorage.clear();
	vi.restoreAllMocks();
});

it('is on for any value but nothing, 0 and false, and off without one', () => {
	expect(downloadsEnabled()).toBe(false);
	for (const value of ['1', 'true', 'yes']) {
		localStorage.setItem('jewelcase.downloads', value);
		expect(downloadsEnabled()).toBe(true);
	}
	for (const value of ['', '0', 'false']) {
		localStorage.setItem('jewelcase.downloads', value);
		expect(downloadsEnabled()).toBe(false);
	}
});

it('is off where storage throws', () => {
	vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
		throw new DOMException('denied', 'SecurityError');
	});
	expect(downloadsEnabled()).toBe(false);
});
