import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IdbPort, wipeDatabases, type Stored } from '$lib/sync/store';
import { dropLibraryLists, ListCache } from './lists';

// The real IndexedDB of the browser the specs run in.

/** The users whose databases a case made. */
const users = ['1', '2'];
/** The ports a case opened, closed after it so the databases can be deleted. */
let ports: IdbPort[];
/** A port on `user`'s database, closed after the case. */
function open(user: string) {
	const port = new IdbPort(user);
	ports.push(port);
	return port;
}
/** A list of `library` as the server gives it. */
const list = (library: string) => JSON.stringify({ libraryId: library, tracks: [] });

/** The record the `lists` store holds for `body` under `key`. */
const listRecord = (key: string, body: string) =>
	({ key, rev: '', owner: '', createdAt: 0, tries: 0, body }) as Stored;

beforeEach(() => {
	ports = [];
});
afterEach(async () => {
	vi.restoreAllMocks();
	ports.forEach((port) => port.close());
	await wipeDatabases(users);
});

describe('the lists kept for each account', () => {
	it('are in a database of the account’s own', async () => {
		const first = new ListCache(open('1'));
		await first.put('h', '{}');
		const other = new ListCache(open('2'));

		expect(await other.get('h')).toBeNull();
		expect(await new ListCache(open('1')).get('h')).toBe('{}');
	});

	it('keep only the lists asked for, and delete one by its hash', async () => {
		const cache = new ListCache(open('1'));
		for (const hash of ['a', 'b', 'c']) await cache.put(hash, hash);
		await cache.delete('c');
		await cache.keep(new Set(['a']));

		const read = new ListCache(open('1'));
		expect([await read.get('a'), await read.get('b'), await read.get('c')]).toEqual([
			'a',
			null,
			null
		]);
	});

	it('are dropped for a library the account lost, and only for that library and account', async () => {
		const mine = open('1');
		// Read first, as keys are read in order: the drop goes on past a body it cannot parse.
		await mine.put('lists', listRecord('0', 'not json'));
		await mine.put('lists', listRecord('a', list('7')));
		await mine.put('lists', listRecord('b', list('8')));
		const theirs = open('2');
		await theirs.put('lists', listRecord('a', list('7')));

		await dropLibraryLists('1', '7');

		expect(await mine.keys('lists')).toEqual(['0', 'b']);
		expect(await theirs.keys('lists')).toEqual(['a']);
	});

	it('are dropped through a port that is let go of when done, whatever happens', async () => {
		const close = vi.spyOn(IdbPort.prototype, 'close');
		await dropLibraryLists('1', '7');
		expect(close).toHaveBeenCalledTimes(1);

		vi.spyOn(IdbPort.prototype, 'keys').mockRejectedValue(new Error('refused'));
		vi.spyOn(console, 'error').mockImplementation(() => {});
		await dropLibraryLists('1', '7');
		expect(close).toHaveBeenCalledTimes(2);
	});
});
