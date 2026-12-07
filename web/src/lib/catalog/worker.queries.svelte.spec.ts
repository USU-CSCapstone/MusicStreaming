import { expect, it, vi } from 'vitest';
import type { FromWorker, ToWorker } from './protocol';

/**
 * A read of library 1 waits, as a search waits for its index build or an offline read for an apply,
 * until the pause cuts it short.
 */
const work = vi.hoisted(() => ({
	cut: (() => {}) as (error: Error) => void,
	downloads: [] as unknown[][]
}));
vi.mock('$lib/catalog-wasm/jewelcase_catalog_wasm.js', () => ({ default: async () => {} }));
vi.mock('./sync', () => ({
	describe: (error: Error) => ({ message: String(error), quota: false }),
	CatalogSync: class {
		start = async () => [];
		query = (library: string) =>
			library === '1'
				? new Promise<string>((_, reject) => (work.cut = reject))
				: Promise.resolve(`answer${library}`);
		pin = async (...args: unknown[]) => void work.downloads.push(['pin', ...args]);
		downloadsSummary = async (library: string) => `{"library":"${library}"}`;
		local = async (...args: unknown[]) => (work.downloads.push(['local', ...args]), { etag: 'e' });
		repair = async (...args: unknown[]) => (work.downloads.push(['repair', ...args]), 'stale');
		pause = async () => {
			// Closing frees the library, so the read waiting on it finds it gone.
			setTimeout(() => work.cut(new Error('the library is not on this device')));
		};
	}
}));

it('answers other libraries’ reads and a pause while one read waits, and leaves a read the pause cut short for the next owner', async () => {
	const said: FromWorker[] = [];
	vi.spyOn(window, 'postMessage').mockImplementation(((message: FromWorker) =>
		said.push(message)) as never);
	await import('./worker');
	const send = (message: ToWorker) =>
		(window.onmessage as unknown as (e: { data: ToWorker }) => void)({ data: message });
	const query = (id: number, library: string): ToWorker => ({
		type: 'query',
		id,
		library,
		name: 'search',
		params: {},
		offline: true
	});

	send({ type: 'init', api: '/api', wasm: '', lyricWorker: '', lyricModule: '', user: '1' });
	send({ type: 'start' });
	send(query(1, '1'));
	send(query(2, '2'));
	send({ type: 'pause' });
	await vi.waitFor(() => expect(said).toContainEqual({ type: 'paused' }));
	expect(said).toContainEqual({ type: 'answer', id: 2, result: 'answer2' });
	await new Promise((resolve) => setTimeout(resolve, 50));
	// Unanswered, so the asking tab sends it to the owner that takes over.
	expect(said.filter((m) => m.type === 'answer' && m.id === 1)).toEqual([]);
});

it('answers a download request with its sync’s answer in JSON, a pin’s entity ID apart from the request’s', async () => {
	const said: FromWorker[] = [];
	vi.spyOn(window, 'postMessage').mockImplementation(((message: FromWorker) =>
		said.push(message)) as never);
	await import('./worker');
	const send = (message: ToWorker) =>
		(window.onmessage as unknown as (e: { data: ToWorker }) => void)({ data: message });

	send({ type: 'init', api: '/api', wasm: '', lyricWorker: '', lyricModule: '', user: '1' });
	send({ type: 'start' });
	send({
		type: 'download',
		id: 5,
		request: { type: 'pin', library: '2', kind: 'album', id: '101' }
	});
	send({
		type: 'download',
		id: 6,
		request: { type: 'unpin', library: '2', kind: 'track', id: '9' }
	});
	send({ type: 'download', id: 7, request: { type: 'downloadsSummary', library: '2' } });
	send({ type: 'download', id: 8, request: { type: 'local', library: '2', track: '4' } });
	send({
		type: 'download',
		id: 9,
		request: { type: 'repair', library: '2', track: '4', etag: 'e', decode: true }
	});
	await vi.waitFor(() =>
		expect(said.filter((m) => m.type === 'answer' && m.id >= 5)).toHaveLength(5)
	);
	const answers = Object.fromEntries(
		said.flatMap((m) => (m.type === 'answer' && m.id >= 5 ? [[m.id, m.result]] : []))
	);
	expect(answers).toEqual({
		5: '',
		6: '',
		7: '{"library":"2"}',
		8: '{"etag":"e"}',
		9: '"stale"'
	});
	expect(work.downloads).toEqual([
		['pin', '2', 'album', '101', false],
		['pin', '2', 'track', '9', true],
		['local', '2', '4'],
		['repair', '2', '4', 'e', true]
	]);
});
