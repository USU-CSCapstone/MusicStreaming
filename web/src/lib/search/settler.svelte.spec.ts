import { afterEach, expect, it, vi } from 'vitest';

// When a change to recent searches made here can be read back.

const enqueue = vi.hoisted(() => vi.fn(() => ({ key: 'k', applied: Promise.resolve() })));
const at = vi.hoisted(() => ({
	/** Lets the server answer the change made last. */
	answer: () => {},
	onDevice: false,
	state: 'online'
}));
vi.mock('$lib/sync/sender', () => ({
	sender: { enqueue, settled: () => new Promise<void>((resolve) => (at.answer = resolve)) }
}));
vi.mock('$lib/catalog/client.svelte', () => ({ catalog: { onDevice: () => at.onDevice } }));
vi.mock('$lib/connectivity.svelte', () => ({
	connectivity: {
		get state() {
			return at.state;
		}
	}
}));

const { changeSearches, searchChanges, searchesReadable } = await import('./settler');

afterEach(() => {
	enqueue.mockClear();
	at.onDevice = false;
	at.state = 'online';
});

/** Whether `promise` has settled, a turn of the event loop later. */
async function settled(promise: Promise<unknown>) {
	let done = false;
	void promise.then(() => (done = true));
	await new Promise((turn) => setTimeout(turn));
	return done;
}

it('says a change can be read once the server has answered it, where the server answers the read', async () => {
	const before = searchChanges();
	expect(changeSearches('clearSearches', { libraryId: '1' })).toBe(true);
	expect(searchChanges()).toBe(before + 1);
	// The library is not on the device, so its list is the server's, which has yet to hear.
	const readable = searchesReadable('1');
	expect(await settled(readable)).toBe(false);
	at.answer();
	expect(await settled(readable)).toBe(true);
});

it('says a change can be read once the device has made it, where the device answers the read', async () => {
	changeSearches('clearSearches', { libraryId: '1' });
	at.onDevice = true;
	expect(await settled(searchesReadable('1'))).toBe(true);
	// Offline, the device is waited for and the server not asked, which would never answer.
	at.onDevice = false;
	at.state = 'offline';
	expect(await settled(searchesReadable('1'))).toBe(true);
});

it('counts no change where there is no log to keep it in', () => {
	const before = searchChanges();
	enqueue.mockReturnValueOnce(undefined as never);
	expect(changeSearches('clearSearches', { libraryId: '1' })).toBe(false);
	expect(searchChanges()).toBe(before);
});

it('says a change can be read once the server has answered it, where the server answers the read', async () => {
	const before = searchChanges();
	expect(changeSearches('clearSearches', { libraryId: '1' })).toBe(true);
	expect(searchChanges()).toBe(before + 1);
	// The library is not on the device, so its list is the server's, which has yet to hear.
	const readable = searchesReadable('1');
	expect(await settled(readable)).toBe(false);
	at.answer();
	expect(await settled(readable)).toBe(true);
});

it('says a change can be read once the device has made it, where the device answers the read', async () => {
	changeSearches('clearSearches', { libraryId: '1' });
	at.onDevice = true;
	expect(await settled(searchesReadable('1'))).toBe(true);
	// Offline, the device is waited for and the server not asked, which would never answer.
	at.onDevice = false;
	at.state = 'offline';
	expect(await settled(searchesReadable('1'))).toBe(true);
});

it('counts no change where there is no log to keep it in', () => {
	const before = searchChanges();
	enqueue.mockReturnValueOnce(undefined as never);
	expect(changeSearches('clearSearches', { libraryId: '1' })).toBe(false);
	expect(searchChanges()).toBe(before);
});
