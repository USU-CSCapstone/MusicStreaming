import { afterEach, expect, it, vi } from 'vitest';
import { DeviceBudget } from './device-budget.svelte';

const KEY = 'jewelcase.downloadBudget';

afterEach(() => {
	vi.restoreAllMocks();
	localStorage.removeItem(KEY);
});

it('keeps the budget for this browser, and none removes it', () => {
	expect(new DeviceBudget().value).toBeNull();
	new DeviceBudget().set(5_000_000);
	expect(new DeviceBudget().value).toBe(5_000_000);
	new DeviceBudget().set(null);
	expect(new DeviceBudget().value).toBeNull();
	expect(localStorage.getItem(KEY)).toBeNull();
});

it('reads anything but a whole number of bytes as none', () => {
	for (const kept of ['', '-1', '1.5', 'lots']) {
		localStorage.setItem(KEY, kept);
		expect(new DeviceBudget().value).toBeNull();
	}
});

it('follows another tab setting it', () => {
	const budget = new DeviceBudget();
	localStorage.setItem(KEY, '1000');
	dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: '1000' }));
	expect(budget.value).toBe(1000);
	localStorage.removeItem(KEY);
	dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: null }));
	expect(budget.value).toBeNull();
});

it('lasts for the tab where storage refuses it', () => {
	vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
		throw new DOMException('full', 'QuotaExceededError');
	});
	const budget = new DeviceBudget();
	budget.set(1000);
	expect(budget.value).toBe(1000);
});
