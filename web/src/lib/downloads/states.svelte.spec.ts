import { flushSync } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Kind } from '$lib/catalog/kinds';
import type { DownloadRequest, DownloadStatus } from '$lib/catalog/protocol';

const listeners = new Set<(library: string, kinds: readonly Kind[]) => void>();
vi.mock('$lib/catalog/client.svelte', () => ({
	catalog: {
		onChanged: (listener: (library: string, kinds: readonly Kind[]) => void) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		progress: null,
		download: vi.fn()
	}
}));
const { catalog } = (await import('$lib/catalog/client.svelte')) as unknown as {
	catalog: {
		/** How the downloads are going, as the owner last said. */
		progress: { active: number } | null;
		download: ReturnType<typeof vi.fn<(request: DownloadRequest) => Promise<string>>>;
	};
};
const { RELOAD_MS } = await import('$lib/live.svelte');
const { ARTIST_IDS, FLOOR_MS, DownloadStates, downloadWord, states } =
	await import('./states.svelte');

/** A status with `counts` and every other count zero. */
const status = (counts: Partial<DownloadStatus>): DownloadStatus => ({
	id: '1',
	pinned: false,
	total: 0,
	wanted: 0,
	done: 0,
	active: 0,
	unplayable: 0,
	...counts
});

describe('the word for a download state', () => {
	it('is none with nothing wanted and no pin', () => {
		expect(downloadWord(status({ total: 12 }))).toBe('none');
		expect(downloadWord(status({}))).toBe('none');
	});

	it('is partial for an album with one track pinned of twelve, whatever its progress', () => {
		expect(downloadWord(status({ total: 12, wanted: 1 }))).toBe('partial');
		expect(downloadWord(status({ total: 12, wanted: 1, done: 1 }))).toBe('partial');
		expect(downloadWord(status({ total: 12, wanted: 1, active: 1 }))).toBe('partial');
	});

	it('is queued for a pin whose tracks are not yet worked out (D54)', () => {
		expect(downloadWord(status({ pinned: true, total: 12 }))).toBe('queued');
	});

	it('is queued, not partial, for a pin part-way through its sweep', () => {
		expect(downloadWord(status({ pinned: true, total: 12, wanted: 5 }))).toBe('queued');
	});

	it('is downloaded for a pin with nothing to keep, queued for one with tracks not yet wanted', () => {
		expect(downloadWord(status({ pinned: true, total: 0 }))).toBe('downloaded');
		expect(downloadWord(status({ pinned: true, total: 3 }))).toBe('queued');
		expect(downloadWord(status({ total: 0 }))).toBe('none');
	});

	it('follows the progress of an entity wanted whole', () => {
		expect(downloadWord(status({ total: 12, wanted: 12, done: 3 }))).toBe('queued');
		expect(downloadWord(status({ total: 12, wanted: 12, done: 3, active: 1 }))).toBe('downloading');
		expect(downloadWord(status({ pinned: true, total: 12, wanted: 12, done: 12 }))).toBe(
			'downloaded'
		);
	});

	it('is downloaded with the one remaining track unplayable, which the status still counts', () => {
		const one = status({
			pinned: true,
			total: 12,
			wanted: 12,
			done: 11,
			unplayable: 1
		});
		expect(downloadWord(one)).toBe('downloaded');
		expect(one.unplayable).toBe(1);
	});
});

describe('the download states of a page', () => {
	/** The IDs of each ask made, in order. */
	const asked = () =>
		catalog.download.mock.calls.map(([request]) => (request as { ids: string[] }).ids);

	/** Answers each ask with every ID asked wanted once, `done` of it held. */
	const answering = (done = 0) =>
		catalog.download.mockImplementation(async (request) =>
			JSON.stringify(
				(request as { ids: string[] }).ids.map((id) => status({ id, total: 1, wanted: 1, done }))
			)
		);

	/** Tells every listener that library 1's downloads changed. */
	const announce = (kinds: readonly Kind[] = ['downloads'], library = '1') => {
		listeners.forEach((listener) => listener(library, kinds));
	};

	beforeEach(() => {
		vi.useFakeTimers();
		localStorage.setItem('jewelcase.downloads', '1');
		catalog.download.mockReset();
	});
	afterEach(() => {
		vi.useRealTimers();
		localStorage.clear();
		listeners.clear();
		catalog.progress = null;
	});

	/** Holds each ask's answer until the returned function answers the oldest held. */
	const holding = () => {
		const held: (() => void)[] = [];
		catalog.download.mockImplementation(
			(request) =>
				new Promise((resolve) =>
					held.push(() =>
						resolve(
							JSON.stringify(
								(request as { ids: string[] }).ids.map((id) =>
									status({ id, total: 1, wanted: 1, done: held.length })
								)
							)
						)
					)
				)
		);
		return async () => {
			held.shift()?.();
			await vi.advanceTimersByTimeAsync(0);
		};
	};

	it('asks once for what a page shows in one task, and keeps the answers by ID', async () => {
		answering();
		const store = new DownloadStates('album', '1');
		store.show(['10', '11']);
		store.show(['12']);
		await vi.advanceTimersByTimeAsync(0);

		expect(catalog.download.mock.calls).toEqual([
			[
				{
					type: 'downloadStatus',
					library: '1',
					kind: 'album',
					ids: ['10', '11', '12']
				}
			]
		]);
		expect(store.get('11')).toEqual(status({ id: '11', total: 1, wanted: 1 }));
		expect(store.get('13')).toBeUndefined();
	});

	it('runs what reads an ID with no answer for that ID alone, not on each answer for others', async () => {
		answering();
		const store = new DownloadStates('album', '1');
		let runs = 0;
		const stop = $effect.root(() => {
			$effect(() => {
				store.get('99');
				runs++;
			});
		});
		flushSync();
		store.show(['10', '11']);
		await vi.advanceTimersByTimeAsync(0);
		announce();
		await vi.advanceTimersByTimeAsync(FLOOR_MS);
		flushSync();
		expect(catalog.download).toHaveBeenCalledTimes(2);
		expect(store.get('10')).toEqual(status({ id: '10', total: 1, wanted: 1 }));
		expect(runs).toBe(1);
		stop();
	});

	it('asks again after a downloads change for the IDs shown only, once for a burst', async () => {
		answering();
		const store = new DownloadStates('album', '1');
		const first = store.show(['10', '11']);
		store.show(['12']);
		await vi.advanceTimersByTimeAsync(0);
		first();

		answering(1);
		announce();
		announce();
		announce(['tracks']);
		announce(['downloads'], '2');
		await vi.advanceTimersByTimeAsync(RELOAD_MS);
		expect(asked()).toEqual([['10', '11', '12'], ['12']]);
		expect(store.get('12')?.done).toBe(1);
		expect(store.get('10')).toBeUndefined();
	});

	it('asks again after a hidden, tracks or playlists change, which move the totals', async () => {
		answering();
		const store = new DownloadStates('album', '1');
		store.show(['10']);
		await vi.advanceTimersByTimeAsync(0);
		for (const kind of ['hidden', 'tracks', 'playlists'] as const) {
			announce([kind]);
			await vi.advanceTimersByTimeAsync(FLOOR_MS);
		}
		announce(['albums']);
		await vi.advanceTimersByTimeAsync(FLOOR_MS);
		expect(asked()).toEqual([['10'], ['10'], ['10'], ['10']]);
	});

	it('asks nothing for IDs let go before their batch or before a change', async () => {
		answering();
		const store = new DownloadStates('album', '1');
		store.show(['10'])();
		store.show(['11']);
		await vi.advanceTimersByTimeAsync(0);
		expect(asked()).toEqual([['11']]);

		// A second caller of '11' lets it go, and '12' comes and goes: '11' is still shown.
		store.show(['11'])();
		store.show(['12'])();
		announce();
		await vi.advanceTimersByTimeAsync(RELOAD_MS);
		expect(asked()).toEqual([['11'], ['11']]);
		expect(store.get('11')).toBeDefined();
	});

	it('stops following the library once nothing is shown', async () => {
		answering();
		const store = new DownloadStates('album', '1');
		store.show(['10'])();
		await vi.advanceTimersByTimeAsync(0);
		announce();
		await vi.advanceTimersByTimeAsync(RELOAD_MS);
		expect(catalog.download).not.toHaveBeenCalled();
		expect(listeners.size).toBe(0);
	});

	it('asks nothing with the downloads off in this browser, on showing or on a change', async () => {
		localStorage.removeItem('jewelcase.downloads');
		answering();
		const store = new DownloadStates('album', '1');
		store.show(['10', '11']);
		await vi.advanceTimersByTimeAsync(0);
		announce();
		await vi.advanceTimersByTimeAsync(RELOAD_MS);
		expect(catalog.download).not.toHaveBeenCalled();
		expect(store.get('10')).toBeUndefined();
	});

	it('leaves the states unknown with no owner to answer, asking again only on a change', async () => {
		catalog.download.mockRejectedValue(new Error('nobody answered'));
		const store = new DownloadStates('album', '1');
		store.show(['10']);
		await vi.advanceTimersByTimeAsync(RELOAD_MS * 10);
		expect(asked()).toEqual([['10']]);
		expect(store.get('10')).toBeUndefined();

		answering();
		announce();
		await vi.advanceTimersByTimeAsync(RELOAD_MS);
		expect(store.get('10')?.wanted).toBe(1);
	});

	it('splits a long page into asks of at most STATUS_IDS', async () => {
		const { STATUS_IDS } = await import('$lib/catalog/protocol');
		answering();
		const store = new DownloadStates('album', '1');
		const ids = Array.from({ length: STATUS_IDS * 2 + 1 }, (_, i) => String(i + 1));
		store.show(ids);
		await vi.advanceTimersByTimeAsync(0);
		expect(asked().map((part) => part.length)).toEqual([STATUS_IDS, STATUS_IDS, 1]);
		expect(store.get(String(STATUS_IDS * 2 + 1))?.wanted).toBe(1);
	});

	it('makes one ask at a time, the changes meanwhile folded into one more', async () => {
		const answer = holding();
		const store = new DownloadStates('album', '1');
		store.show(['10']);
		await vi.advanceTimersByTimeAsync(0);

		announce();
		await vi.advanceTimersByTimeAsync(RELOAD_MS);
		store.show(['11']);
		announce();
		await vi.advanceTimersByTimeAsync(RELOAD_MS * 3);
		expect(asked()).toEqual([['10']]);

		await answer();
		expect(asked()).toEqual([['10'], ['10', '11']]);
		await answer();
		expect(asked()).toEqual([['10'], ['10', '11']]);
		expect(store.get('11')).toBeDefined();
	});

	it('keeps no answer for an ID let go while its ask was in flight', async () => {
		const answer = holding();
		const store = new DownloadStates('album', '1');
		store.show(['11']);
		const release = store.show(['10']);
		await vi.advanceTimersByTimeAsync(0);
		release();
		await answer();
		expect(store.get('10')).toBeUndefined();
		expect(store.get('11')).toBeDefined();
	});

	it('keeps a released ID’s answer, and asks nothing, for an ID shown again while others stay shown', async () => {
		answering();
		const store = new DownloadStates('album', '1');
		store.show(['9']);
		const release = store.show(['10', '11']);
		await vi.advanceTimersByTimeAsync(0);
		catalog.download.mockClear();

		release();
		await vi.advanceTimersByTimeAsync(0);
		expect(store.get('10')).toBeDefined();
		store.show(['11', '10']);
		await vi.advanceTimersByTimeAsync(0);
		expect(store.get('10')).toBeDefined();
		expect(store.get('11')).toBeDefined();
		expect(catalog.download).not.toHaveBeenCalled();
	});

	it('drops a released ID’s answer at the next refresh, and asks when it is shown again', async () => {
		answering();
		const store = new DownloadStates('album', '1');
		store.show(['9']);
		const release = store.show(['10']);
		await vi.advanceTimersByTimeAsync(0);

		release();
		for (const listener of listeners) listener('1', ['downloads']);
		await vi.advanceTimersByTimeAsync(RELOAD_MS);
		expect(store.get('10')).toBeUndefined();
		expect(store.get('9')).toBeDefined();

		catalog.download.mockClear();
		store.show(['10']);
		await vi.advanceTimersByTimeAsync(0);
		expect(catalog.download).toHaveBeenCalledOnce();
	});

	/** Holds each ask until the returned function answers the oldest, `done` being how many were answered before. */
	const counting = () => {
		const held: ((done: number) => void)[] = [];
		let answered = 0;
		catalog.download.mockImplementation(
			(request) =>
				new Promise((resolve) =>
					held.push((done) =>
						resolve(
							JSON.stringify(
								(request as { ids: string[] }).ids.map((id) =>
									status({ id, total: 1, wanted: 1, done: Math.min(done, 1) })
								)
							)
						)
					)
				)
		);
		return async () => {
			held.shift()?.(answered++);
			await vi.advanceTimersByTimeAsync(0);
		};
	};

	it('keeps no answer a refresh did not renew, for an ID let go while it was in flight', async () => {
		const answer = counting();
		const store = new DownloadStates('album', '1');
		store.show(['9']);
		const release = store.show(['10']);
		await vi.advanceTimersByTimeAsync(0);
		await answer();
		expect(store.get('10')?.done).toBe(0);

		announce();
		await vi.advanceTimersByTimeAsync(RELOAD_MS);
		release();
		await answer();
		expect(store.get('9')?.done).toBe(1);
		expect(store.get('10')).toBeUndefined();

		store.show(['10']);
		await vi.advanceTimersByTimeAsync(0);
		await answer();
		expect(asked()).toEqual([['9', '10'], ['9', '10'], ['10']]);
		expect(store.get('10')?.done).toBe(1);
	});

	it('asks after a refresh for an ID shown again while it was in flight, its answer from before', async () => {
		const answer = counting();
		const store = new DownloadStates('album', '1');
		store.show(['9']);
		const release = store.show(['10']);
		await vi.advanceTimersByTimeAsync(0);
		await answer();

		// Let go before the refresh begins, so it asks for '9' alone; shown again while it is in flight.
		announce();
		release();
		await vi.advanceTimersByTimeAsync(RELOAD_MS);
		store.show(['10']);
		await vi.advanceTimersByTimeAsync(0);
		await answer();
		await answer();
		expect(asked()).toEqual([['9', '10'], ['9'], ['10']]);
		expect(store.get('10')?.done).toBe(1);
	});

	it('keeps every answer for a moment after nothing is shown, then drops them and unfollows', async () => {
		answering();
		const store = new DownloadStates('album', '1');
		const release = store.show(['10', '11']);
		await vi.advanceTimersByTimeAsync(0);

		release();
		await vi.advanceTimersByTimeAsync(RELOAD_MS - 1);
		expect(store.get('10')).toBeDefined();
		expect(listeners.size).toBe(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(store.get('10')).toBeUndefined();
		expect(listeners.size).toBe(0);

		catalog.download.mockClear();
		store.show(['10']);
		await vi.advanceTimersByTimeAsync(0);
		expect(catalog.download).toHaveBeenCalledOnce();
	});

	it('lets a caller release its IDs only once', async () => {
		answering();
		const store = new DownloadStates('album', '1');
		const release = store.show(['10']);
		store.show(['10']);
		await vi.advanceTimersByTimeAsync(0);
		release();
		release();
		expect(store.get('10')).toBeDefined();
	});

	it('asks for artists twenty at a time, each answered before the next is asked', async () => {
		const answer = holding();
		const store = new DownloadStates('artist', '1');
		store.show(Array.from({ length: ARTIST_IDS * 2 + 5 }, (_, i) => String(i + 1)));
		await vi.advanceTimersByTimeAsync(0);
		expect(asked().map((part) => part.length)).toEqual([ARTIST_IDS]);
		await answer();
		expect(asked().map((part) => part.length)).toEqual([ARTIST_IDS, ARTIST_IDS]);
		await answer();
		await answer();
		expect(asked().map((part) => part.length)).toEqual([ARTIST_IDS, ARTIST_IDS, 5]);
	});

	it('asks no later part for artists let go while an earlier part was asked for', async () => {
		const answer = holding();
		const store = new DownloadStates('artist', '1');
		const release = store.show(Array.from({ length: ARTIST_IDS * 3 }, (_, i) => String(i + 1)));
		await vi.advanceTimersByTimeAsync(0);
		release();
		await answer();
		await answer();
		await answer();
		expect(asked().length).toBe(1);
	});

	it('refreshes no sooner than FLOOR_MS apart, a download running or not', async () => {
		answering();
		const store = new DownloadStates('album', '1');
		store.show(['10']);
		await vi.advanceTimersByTimeAsync(0);
		// Twenty seconds of small files in the engine's order: each begins and ends with a change,
		// and the downloads say none is running in the gap before the next.
		for (let t = 0; t < 20000; t += 200) {
			announce();
			catalog.progress = { active: 1 };
			await vi.advanceTimersByTimeAsync(100);
			announce();
			catalog.progress = { active: 0 };
			await vi.advanceTimersByTimeAsync(100);
		}
		expect(asked().length - 1).toBe(Math.ceil(20000 / FLOOR_MS));

		// Idle, a first change after a quiet while refreshes after RELOAD_MS, the next not sooner than FLOOR_MS.
		catalog.progress = null;
		await vi.advanceTimersByTimeAsync(FLOOR_MS * 2);
		const before = asked().length;
		announce();
		await vi.advanceTimersByTimeAsync(RELOAD_MS);
		expect(asked().length).toBe(before + 1);
		announce();
		await vi.advanceTimersByTimeAsync(RELOAD_MS);
		expect(asked().length).toBe(before + 1);
		await vi.advanceTimersByTimeAsync(FLOOR_MS - RELOAD_MS);
		expect(asked().length).toBe(before + 2);
	});

	it('asks again within RELOAD_MS after this tab’s own pin or unpin, while a download is running', async () => {
		const { pin, unpin } = await import('./downloads.svelte');
		catalog.download.mockImplementation(async (request) =>
			request.type === 'downloadStatus'
				? JSON.stringify(request.ids.map((id) => status({ id, total: 1, wanted: 1 })))
				: ''
		);
		const asks = () => asked().filter(Boolean).length;
		const store = states('album', '1');
		const hide = store.show(['10']);
		await vi.advanceTimersByTimeAsync(0);
		catalog.progress = { active: 1 };
		announce();
		await vi.advanceTimersByTimeAsync(RELOAD_MS);
		const refreshed = asks();

		// Another tab's pin reaches this one as an announcement only, which waits for the floor.
		announce();
		await vi.advanceTimersByTimeAsync(RELOAD_MS);
		expect(asks()).toBe(refreshed);

		await pin('album', '1', '10');
		await vi.advanceTimersByTimeAsync(RELOAD_MS);
		expect(asks()).toBe(refreshed + 1);

		await unpin('album', '1', '10');
		await vi.advanceTimersByTimeAsync(RELOAD_MS);
		expect(asks()).toBe(refreshed + 2);
		hide();
	});
});
