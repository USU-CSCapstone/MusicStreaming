import { afterEach, expect, it, vi } from 'vitest';
import type { FromWorker, ToWorker } from './protocol';
import { SIGNED_IN_CACHE, keepListed, listedLibraries } from '$lib/image-cache';

/** Holds `start` until the test lets it go, as a long apply or index build does. */
const work = vi.hoisted(() => ({
	finish: () => {},
	running: false,
	signedOut: false,
	swept: [] as unknown[],
	state: undefined as unknown as (libraries: Record<string, unknown>) => void,
	lost: undefined as unknown as (libraryId: string) => Promise<void>,
	heavy: undefined as unknown as (on: boolean) => void,
	budget: undefined as unknown as () => number | null,
	budgetChanged: 0,
	waiting: undefined as unknown as () => boolean,
	streamingChanged: 0,
	rekeyed: undefined as unknown as (libraryId: string) => void,
	downloadsLost: undefined as unknown as (libraryId: string) => void,
	pinsGone: undefined as unknown as (
		libraryId: string,
		pins: { kind: string; id: string }[]
	) => void
}));
vi.mock('$lib/catalog-wasm/jewelcase_catalog_wasm.js', () => ({ default: async () => {} }));
vi.mock('./sync', () => ({
	describe: (error: Error) => ({ message: String(error), quota: false }),
	CatalogSync: class {
		constructor(options: {
			state: (libraries: Record<string, unknown>) => void;
			lost: (libraryId: string) => Promise<void>;
			heavy: (on: boolean) => void;
			budget: () => number | null;
			waiting: () => boolean;
			rekeyed: (libraryId: string) => void;
			downloadsLost: (libraryId: string) => void;
			pinsGone: (libraryId: string, pins: { kind: string; id: string }[]) => void;
		}) {
			work.state = options.state;
			work.lost = options.lost;
			work.heavy = options.heavy;
			work.budget = options.budget;
			work.waiting = options.waiting;
			work.rekeyed = options.rekeyed;
			work.downloadsLost = options.downloadsLost;
			work.pinsGone = options.pinsGone;
		}
		start = () =>
			new Promise<void>((resolve) => {
				work.running = true;
				work.finish = resolve;
			});
		busy = () => true;
		budgetChanged = () => work.budgetChanged++;
		streamingChanged = () => work.streamingChanged++;
		sweep = () => work.swept.push('sweep');
		signOut = async () => {
			work.signedOut = true;
		};
	}
}));

afterEach(() => vi.restoreAllMocks());

it('answers whether a download is under way while a start is still running, and passes on what the sync says of its libraries and their downloads', async () => {
	const said: FromWorker[] = [];
	vi.spyOn(window, 'postMessage').mockImplementation(((message: FromWorker) =>
		said.push(message)) as never);
	await import('./worker');
	const send = (message: ToWorker) =>
		(window.onmessage as unknown as (e: { data: ToWorker }) => void)({ data: message });

	send({ type: 'init', api: '/api', wasm: '', lyricWorker: '', lyricModule: '', user: '1' });
	send({ type: 'start' });
	await vi.waitFor(() => expect(work.running).toBe(true));
	send({ type: 'busy', id: 2 });
	await vi.waitFor(() => expect(said).toEqual([{ type: 'answer', id: 2, result: '1' }]));
	const libraries = { '1': { onDevice: true, applying: false, indexed: true } };
	work.state(libraries);
	expect(said.at(-1)).toEqual({ type: 'state', libraries });
	work.heavy(true);
	expect(said.at(-1)).toEqual({ type: 'heavy', on: true });
	work.heavy(false);
	expect(said.at(-1)).toEqual({ type: 'heavy', on: false });
	work.rekeyed('1');
	expect(said.at(-1)).toEqual({ type: 'rekeyed', libraryId: '1' });
	work.downloadsLost('2');
	expect(said.at(-1)).toEqual({ type: 'downloadsLost', libraryId: '2' });
	work.pinsGone('1', [{ kind: 'playlist', id: '502' }]);
	expect(said.at(-1)).toEqual({
		type: 'pinsGone',
		libraryId: '1',
		pins: [{ kind: 'playlist', id: '502' }]
	});
	work.finish();
});

it('answers a request it does not know, as from a newer build, with an error, and keeps the files', async () => {
	const said: FromWorker[] = [];
	vi.spyOn(window, 'postMessage').mockImplementation(((message: FromWorker) =>
		said.push(message)) as never);
	await import('./worker');
	const send = (message: ToWorker) =>
		(window.onmessage as unknown as (e: { data: ToWorker }) => void)({ data: message });

	send({ type: 'init', api: '/api', wasm: '', lyricWorker: '', lyricModule: '', user: '1' });
	send({ type: 'newer', id: 4 } as unknown as ToWorker);
	await vi.waitFor(() =>
		expect(said).toContainEqual({ type: 'answer', id: 4, error: expect.any(String) })
	);
	expect(work.signedOut).toBe(false);
});

it('says it started before the sync sweeps the downloads', async () => {
	work.running = false;
	vi.spyOn(window, 'postMessage').mockImplementation(((message: FromWorker) =>
		work.swept.push(message.type)) as never);
	await import('./worker');
	const send = (message: ToWorker) =>
		(window.onmessage as unknown as (e: { data: ToWorker }) => void)({ data: message });

	send({ type: 'init', api: '/api', wasm: '', lyricWorker: '', lyricModule: '', user: '1' });
	send({ type: 'start' });
	await vi.waitFor(() => expect(work.running).toBe(true));
	work.swept = [];
	work.finish();
	await vi.waitFor(() => expect(work.swept).toEqual(['started', 'sweep']));
});

it('takes a library it loses out of those the service worker plays', async () => {
	vi.spyOn(window, 'postMessage').mockImplementation(() => {});
	work.lost = undefined as never;
	await import('./worker');
	(window.onmessage as unknown as (e: { data: ToWorker }) => void)({
		data: { type: 'init', api: '/api', wasm: '', lyricWorker: '', lyricModule: '', user: '1' }
	});
	await keepListed('1', ['11', '12']);
	await vi.waitFor(() => expect(work.lost).toBeDefined());
	await work.lost('11');
	expect(await listedLibraries('1')).toEqual(['12']);
	await caches.delete(SIGNED_IN_CACHE);
});

it('gives the sync the budget the page sends, and tells it when it changes', async () => {
	vi.spyOn(window, 'postMessage').mockImplementation(() => {});
	await import('./worker');
	const send = (message: ToWorker) =>
		(window.onmessage as unknown as (e: { data: ToWorker }) => void)({ data: message });

	send({ type: 'init', api: '/api', wasm: '', lyricWorker: '', lyricModule: '', user: '1' });
	send({ type: 'start' });
	await vi.waitFor(() => expect(work.running).toBe(true));
	work.budgetChanged = 0;
	send({ type: 'budget', value: 5 });

	expect(work.budget()).toBe(5);
	expect(work.budgetChanged).toBe(1);
	work.finish();
});

it('tells the sync when a stream starts and stops waiting, and answers whether one waits', async () => {
	vi.spyOn(window, 'postMessage').mockImplementation(() => {});
	await import('./worker');
	const send = (message: ToWorker) =>
		(window.onmessage as unknown as (e: { data: ToWorker }) => void)({ data: message });

	send({ type: 'init', api: '/api', wasm: '', lyricWorker: '', lyricModule: '', user: '1' });
	send({ type: 'start' });
	await vi.waitFor(() => expect(work.running).toBe(true));
	work.streamingChanged = 0;
	send({ type: 'streaming', value: 'waiting' });
	expect(work.waiting()).toBe(true);
	expect(work.streamingChanged).toBe(1);

	send({ type: 'streaming', value: 'waiting' });
	expect(work.streamingChanged).toBe(1);

	send({ type: 'streaming', value: 'playing' });
	expect(work.waiting()).toBe(false);
	expect(work.streamingChanged).toBe(2);
	work.finish();
});
