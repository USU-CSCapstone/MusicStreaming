import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Adding } from './adding.svelte';
import type { SentEdit, TrackSummary } from './api/types';

const fake = vi.hoisted(() => ({
	queue: {
		queueId: 'q1' as string | null,
		/** Whether a start or a restore is on its way. */
		arriving: false,
		edit: (() => {}) as (edit: SentEdit, length?: number) => void,
		/** Settles once the worker has handled what it was sent: a start on its way, in a test of one. */
		caughtUp: (() => Promise.resolve()) as () => Promise<void>
	}
}));
vi.mock('$lib/queue/client.svelte', () => ({ queue: fake.queue }));

const { cardAdding } = await import('./adding.svelte');
const { QUEUE_WAIT_MS, addToQueue, placing, startPlacing } = await import('./queueing.svelte');
const { shell } = await import('./shell.svelte');
const { toaster } = await import('./toast.svelte');

const track = (id: string) => ({ id }) as TrackSummary;

/** Songs the device holds: they go as `tracks`. */
const songs = (ids: string[]): Adding => ({
	label: `${ids.length} songs`,
	count: ids.length,
	refs: [],
	tracks: async () => ids.map(track)
});

const album: Adding = {
	...songs([]),
	label: '“Signal”',
	count: 3,
	recipe: { type: 'album', albumId: '31', sort: 'album', order: 'asc' }
};

let edits: SentEdit[];
/** The length each edit was sent with, for a recipe's rows to show at once. */
let lengths: (number | undefined)[];

beforeEach(() => {
	edits = [];
	lengths = [];
	fake.queue.queueId = 'q1';
	fake.queue.caughtUp = () => Promise.resolve();
	fake.queue.arriving = false;
	fake.queue.edit = (e, length) => {
		edits.push(e);
		lengths.push(length);
	};
	placing.what = null;
	shell.close();
});

afterEach(() => toaster.dismiss());

describe('addToQueue', () => {
	it('queues a playlist card by its recipe and count, fetching none of its items', async () => {
		const fetched = vi.fn(() => Promise.reject(new Error('no fetch expected')));
		const card = {
			type: 'playlist' as const,
			count: 4,
			id: '9',
			href: '/x',
			title: 'Mix',
			subtitle: '',
			image: null,
			icon: 'playlist' as const,
			shape: 'square' as const
		};
		const what = cardAdding(fetched as unknown as typeof fetch, '11', card);
		expect(await addToQueue(what, '11', { type: 'manualEnd' })).toBe(true);
		expect(edits).toEqual([
			{
				type: 'add',
				source: {
					key: expect.any(String),
					libraryId: '11',
					recipe: { type: 'playlist', playlistId: '9' }
				},
				before: { type: 'manualEnd' }
			}
		]);
		expect(lengths).toEqual([4]);
		expect(fetched).not.toHaveBeenCalled();
	});

	it('sends the tracks held at the front for Queue Next, and says so', async () => {
		expect(await addToQueue(songs(['4', '5']), '11', { type: 'manualStart' })).toBe(true);
		expect(edits).toEqual([
			{
				type: 'add',
				source: { key: expect.any(String), libraryId: '11', tracks: ['4', '5'] },
				before: { type: 'manualStart' }
			}
		]);
		expect(toaster.current?.message).toBe('2 songs queued next');
	});

	it('sends a collection by its recipe with its count, never its tracks, at the end for Queue Last', async () => {
		const tracks = vi.fn(async () => [track('1')]);
		await addToQueue({ ...album, tracks }, '11', { type: 'manualEnd' });
		expect(edits[0]).toEqual({
			type: 'add',
			source: {
				key: expect.any(String),
				libraryId: '11',
				recipe: { type: 'album', albumId: '31', sort: 'album', order: 'asc' }
			},
			before: { type: 'manualEnd' }
		});
		expect(lengths).toEqual([3]);
		expect(tracks).not.toHaveBeenCalled();
		expect(toaster.current?.message).toBe('“Signal” queued last');
	});

	it('sends the recipe of what is being placed in a form that can be posted to the worker', async () => {
		fake.queue.edit = (e) => void structuredClone(e);
		await startPlacing(album, '11');

		expect(await addToQueue(placing.what!, '11', { type: 'manualEnd' })).toBe(true);
	});

	it('mints a key for each add', async () => {
		await addToQueue(songs(['4']), '11', { type: 'manualEnd' });
		await addToQueue(songs(['4']), '11', { type: 'manualEnd' });
		const [a, b] = edits.map((e) => (e.type === 'add' ? e.source.key : ''));
		expect(a).not.toBe(b);
	});

	it('queues into a queue still on its way, as when a song has just been started', async () => {
		// The song plays at once; the worker has its queue only once it has handled the start.
		fake.queue.queueId = null;
		const here = Promise.withResolvers<void>();
		fake.queue.caughtUp = () => here.promise;
		const added = addToQueue(songs(['4']), '11', { type: 'manualEnd' });
		await new Promise((turn) => setTimeout(turn));
		expect(edits).toEqual([]);
		expect(toaster.current).toBeNull();

		fake.queue.queueId = 'q2';
		here.resolve();
		expect(await added).toBe(true);
		expect(edits).toHaveLength(1);
		expect(toaster.current?.message).toBe('1 songs queued last');
	});

	it('waits for a queue being restored over the one here, so the songs go to it', async () => {
		fake.queue.arriving = true;
		const here = Promise.withResolvers<void>();
		fake.queue.caughtUp = () => here.promise;
		const added = addToQueue(songs(['4']), '11', { type: 'manualEnd' });
		await new Promise((turn) => setTimeout(turn));
		// Sent now, the worker would add them to the queue the restore is about to replace.
		expect(edits).toEqual([]);

		fake.queue.arriving = false;
		here.resolve();
		expect(await added).toBe(true);
		expect(edits).toHaveLength(1);
	});

	it('waits no longer than a few seconds for a queue that never comes, then says there is none', async () => {
		// A worker that could not load answers nothing.
		fake.queue.queueId = null;
		fake.queue.caughtUp = () => new Promise(() => {});
		vi.useFakeTimers();
		onTestFinished(() => void vi.useRealTimers());
		const added = addToQueue(songs(['4']), '11', { type: 'manualEnd' });
		await vi.advanceTimersByTimeAsync(QUEUE_WAIT_MS - 1);
		expect(toaster.current).toBeNull();
		await vi.advanceTimersByTimeAsync(1);
		expect(await added).toBe(false);
		expect(edits).toEqual([]);
		expect(toaster.current?.message).toBe('Start something playing first, then queue more.');
	});

	it('says to start something first when there is no queue, and sends nothing', async () => {
		fake.queue.queueId = null;
		expect(await addToQueue(songs(['4']), '11', { type: 'manualEnd' })).toBe(false);
		expect(edits).toEqual([]);
		expect(toaster.current?.message).toBe('Start something playing first, then queue more.');
	});

	it('sends nothing for a collection with no songs', async () => {
		expect(await addToQueue(songs([]), '11', { type: 'manualEnd' })).toBe(false);
		expect(edits).toEqual([]);
		expect(toaster.current?.message).toBe('There are no songs in 0 songs to queue.');
	});

	it('says when the songs could not be fetched', async () => {
		const failing = { ...songs(['4']), tracks: async () => Promise.reject(new Error('down')) };
		expect(await addToQueue(failing, '11', { type: 'manualEnd' })).toBe(false);
		expect(edits).toEqual([]);
		expect(toaster.current?.message).toBe('Couldn’t add 1 songs to the queue.');
	});
});

describe('startPlacing', () => {
	it('opens the queue panel with what is to be placed, closing the lyrics', async () => {
		shell.open('lyrics');
		await startPlacing(album, '11');
		expect(placing).toMatchObject({ what: album, libraryId: '11' });
		expect(shell.panel).toBe('queue');
	});

	it('opens it for a queue still on its way, once that is here', async () => {
		fake.queue.queueId = null;
		const here = Promise.withResolvers<void>();
		fake.queue.caughtUp = () => here.promise;
		const opened = startPlacing(album, '11');
		await new Promise((turn) => setTimeout(turn));
		expect(shell.panel).not.toBe('queue');

		fake.queue.queueId = 'q2';
		here.resolve();
		await opened;
		expect(placing).toMatchObject({ what: album, libraryId: '11' });
		expect(shell.panel).toBe('queue');
		expect(toaster.current).toBeNull();
	});

	it('does nothing but say so when there is no queue', async () => {
		fake.queue.queueId = null;
		await startPlacing(album, '11');
		expect(placing.what).toBeNull();
		expect(shell.panel).not.toBe('queue');
		expect(toaster.current?.message).toBe('Start something playing first, then queue more.');
	});
});
