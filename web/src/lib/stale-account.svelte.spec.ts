import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claim } from '$lib/last-known';
import { reloadIfStale, reloadWhenStale } from './stale-account';

/** What each trigger does to the page, as the browser would: the owner already changed. */
const triggers = {
	storage: () => dispatchEvent(new StorageEvent('storage', { key: 'jewelcase-owner' })),
	'pageshow, from the cache': () =>
		dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })),
	'the page becoming visible': () => {
		vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
		document.dispatchEvent(new Event('visibilitychange'));
	},
	resume: () => document.dispatchEvent(new Event('resume'))
};

const stops: (() => void)[] = [];
let account: string | undefined;
const reload = vi.fn();

/**
 * Starts the rule on a page of `account`, which is read as each trigger runs, and whose load
 * `claimed` the device or not.
 */
function start(claimed = false) {
	stops.push(reloadWhenStale(() => account, claimed, reload));
}

/** The device's storage for this page alone, so no other spec file's owner is read or touched. */
const items = new Map<string, string>();

beforeEach(() => {
	items.clear();
	vi.spyOn(Storage.prototype, 'getItem').mockImplementation((key) => items.get(key) ?? null);
	vi.spyOn(Storage.prototype, 'setItem').mockImplementation(
		(key, value) => void items.set(key, value)
	);
	vi.spyOn(Storage.prototype, 'removeItem').mockImplementation((key) => void items.delete(key));
	account = 'a';
	reload.mockReset();
});
afterEach(() => {
	stops.splice(0).forEach((stop) => stop());
	vi.restoreAllMocks();
});

describe.each(Object.entries(triggers))('on %s', (_name, trigger) => {
	it('reloads a page of one account once another owns the device', () => {
		claim('a');
		start();
		claim('b');
		trigger();
		expect(reload).toHaveBeenCalledOnce();
	});

	it('never reloads a page of the account that owns the device', () => {
		claim('b');
		start();
		claim('a');
		trigger();
		claim('a');
		trigger();
		expect(reload).not.toHaveBeenCalled();
	});

	it('does nothing while no one owns the device', () => {
		claim('a');
		start();
		localStorage.removeItem('jewelcase-owner');
		trigger();
		expect(reload).not.toHaveBeenCalled();
	});

	it('does not reload a public page, or for an owner it already read', () => {
		claim('x');
		start();
		account = undefined;
		claim('b');
		trigger();
		expect(reload).not.toHaveBeenCalled();
		account = 'a';
		trigger();
		expect(reload, 'b was read by the check that found no account').not.toHaveBeenCalled();
	});

	it('does not reload again for an owner a loaded page already read', () => {
		claim('x');
		start();
		trigger();
		trigger();
		expect(reload).not.toHaveBeenCalled();
		claim('b');
		trigger();
		trigger();
		expect(reload).toHaveBeenCalledOnce();
	});

	it('does not reload where storage cannot be read', () => {
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new DOMException('denied', 'SecurityError');
		});
		start();
		trigger();
		trigger();
		expect(reload).not.toHaveBeenCalled();
	});
});

it('ignores a page shown again that was not restored from the cache, or hidden', () => {
	claim('a');
	start();
	claim('b');
	dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }));
	vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
	document.dispatchEvent(new Event('visibilitychange'));
	expect(reload).not.toHaveBeenCalled();
});

it('stops checking once stopped', () => {
	claim('a');
	reloadWhenStale(() => account, false, reload)();
	claim('b');
	triggers.resume();
	expect(reload).not.toHaveBeenCalled();
});

it('reloads at its start a page whose load claimed the device, once another account owns it', () => {
	// The other account signed in between the load's claim and the page's start.
	claim('b');
	start(true);
	expect(reload).toHaveBeenCalledOnce();
});

it('does not reload at its start a page whose load claimed the device that is still its own', () => {
	claim('a');
	start(true);
	expect(reload).not.toHaveBeenCalled();
});

it('does not reload at its start a page whose load claimed a device that kept no owner', () => {
	// Storage that refuses the claim leaves no owner: a reload would only meet the same again.
	start(true);
	expect(reload).not.toHaveBeenCalled();
});

describe('reloadIfStale', () => {
	it('reloads and says so when another account owns the device', () => {
		claim('b');
		expect(reloadIfStale('a', reload)).toBe(true);
		expect(reload).toHaveBeenCalledOnce();
	});

	it('does nothing for the owner, or where no one owns the device', () => {
		expect(reloadIfStale('a', reload)).toBe(false);
		claim('a');
		expect(reloadIfStale('a', reload)).toBe(false);
		expect(reload).not.toHaveBeenCalled();
	});
});
