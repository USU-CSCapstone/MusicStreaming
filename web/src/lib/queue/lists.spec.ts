import { describe, expect, it } from 'vitest';
import { memoryEnv, type Port } from '$lib/sync/store';
import { download, ListCache } from './lists';

/** A port whose every call fails with `error`, and that counts them, as a database that cannot be used. */
function failing(error: Error) {
	const calls = { count: 0 };
	const fail = async () => {
		calls.count++;
		throw error;
	};
	const port: Port = {
		all: fail,
		get: fail,
		keys: fail,
		put: fail,
		remove: fail,
		claim: fail,
		close() {}
	};
	return { port, calls };
}

describe('ListCache', () => {
	it('keeps lists in memory where there is no database', async () => {
		const lists = new ListCache(null);
		await lists.put('h', '{"tracks":[]}');

		expect(await lists.get('h')).toBe('{"tracks":[]}');
		await lists.keep(new Set());
		expect(await lists.get('h')).toBeNull();
	});

	it('keeps lists in memory when the database refuses', async () => {
		const { port, calls } = failing(new Error('private'));
		const lists = new ListCache(port);
		await lists.put('h', 'a');
		await lists.put('i', 'b');
		await lists.delete('i');

		expect(await lists.get('h')).toBe('a');
		expect(await lists.get('i')).toBeNull();
		expect(calls.count).toBe(4);
	});

	it('gives up a database that did not answer in time, and does not ask it again', async () => {
		const { port, calls } = failing(
			new DOMException('The database did not answer.', 'TimeoutError')
		);
		const lists = new ListCache(port);

		expect(await lists.get('h')).toBeNull();
		expect(calls.count).toBe(1);
		await lists.put('h', 'a');
		expect(await lists.get('h')).toBe('a');
		await lists.keep(new Set(['h']));
		await lists.delete('i');
		expect(await lists.get('j')).toBeNull();
		expect(calls.count).toBe(1);
	});

	it('reads back a list at once and writes it to the port', async () => {
		const port = memoryEnv().open('1');
		const lists = new ListCache(port);
		const written = lists.put('h', 'a');

		expect(await lists.get('h')).toBe('a');
		await written;
		expect(await port.keys('lists')).toEqual(['h']);
		expect(await lists.get('h')).toBe('a');
	});

	it('lets go of the port only after the calls begun, and then writes nothing', async () => {
		const env = memoryEnv();
		const port = env.open('1');
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		const closed: string[] = [];
		const slow: Port = {
			...port,
			put: async (store, record) => (await held, port.put(store, record)),
			close: () => closed.push('close')
		};
		const lists = new ListCache(slow);
		const written = lists.put('h', 'a');
		lists.close();
		await lists.put('i', 'b');
		await Promise.resolve();

		expect(closed).toEqual([]);
		release();
		await written;
		await new Promise((resolve) => setTimeout(resolve));
		expect(closed).toEqual(['close']);
		expect(await port.keys('lists')).toEqual(['h']);
		expect(await lists.get('i')).toBe('b');
	});
});

describe('download', () => {
	it('tells a missing list from one that could not be reached', async () => {
		const answer = (response: Response | null) => async () => response;

		expect(await download(answer(new Response('x', { status: 404 })), 'h')).toBe('gone');
		expect(await download(answer(new Response('x', { status: 503 })), 'h')).toBe('failed');
		expect(await download(answer(null), 'h')).toBe('failed');
		expect(await download(answer(new Response('{"tracks":[]}')), 'h')).toEqual({
			body: '{"tracks":[]}'
		});
	});
});
