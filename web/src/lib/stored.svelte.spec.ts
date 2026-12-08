import { afterEach, describe, expect, it, vi } from 'vitest';
import { stored } from './stored.svelte';

const KEY = 'jewelcase.test.stored';
const asNumber = (raw: unknown) => (typeof raw === 'number' ? raw : undefined);

afterEach(() => {
	vi.restoreAllMocks();
	localStorage.removeItem(KEY);
});

describe('stored', () => {
	it('keeps what was set, across a reload', () => {
		stored(KEY, 1, asNumber).value = 7;

		expect(stored(KEY, 1, asNumber).value).toBe(7);
	});

	it('starts as the fallback when nothing is stored', () => {
		expect(stored(KEY, 1, asNumber).value).toBe(1);
	});

	it('falls back when the stored text does not parse', () => {
		localStorage.setItem(KEY, '{not json');
		expect(stored(KEY, 1, asNumber).value).toBe(1);

		localStorage.setItem(KEY, '"seven"');
		expect(stored(KEY, 1, asNumber).value).toBe(1);
	});

	it('falls back when storage throws, and still holds what is set', () => {
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new Error('blocked');
		});
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('blocked');
		});
		const value = stored(KEY, 1, asNumber);
		expect(value.value).toBe(1);

		value.value = 3;

		expect(value.value).toBe(3);
	});
});
