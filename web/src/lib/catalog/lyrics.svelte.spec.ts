import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import snapshotUrl from '../../../../crates/catalog/parity/library.db?url';
import library from '../../../../crates/catalog/parity/library.json';
import lyricWorkerUrl from './lyrics-worker.ts?worker&url';
import lyricModuleUrl from '$lib/core-wasm/jewelcase_core_wasm_bg.wasm?url';
import type { Harness } from './fake-worker';
import { LYRICS_IDLE_MS } from './lyrics';

/** What a test asks of the worker, each call answered when the worker is done. */
type Remote<T> = {
	[K in keyof T]: T[K] extends (...args: infer A) => infer R
		? (...args: A) => Promise<Awaited<R>>
		: Remote<T[K]>;
};

// OPFS file handles exist only in a dedicated worker, so the sync runs in one (`fake-worker.ts`),
// against a fake server, with fake lyric workers unless a test starts real ones.
let worker: Worker;
let calls = 0;
const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

/** Starts a worker whose answers settle the calls waiting on it. */
function spawn() {
	const worker = new Worker(new URL('./fake-worker.ts', import.meta.url), { type: 'module' });
	worker.onmessage = ({ data: { id, result, error } }) => {
		const { resolve, reject } = waiting.get(id)!;
		waiting.delete(id);
		if (error === undefined) resolve(result);
		else reject(new Error(error));
	};
	return worker;
}

/** A proxy whose calls go to the worker, by the path of names they were reached by. */
function remote<T>(worker: () => Worker, path: string[] = []): Remote<T> {
	return new Proxy(() => {}, {
		get: (_, key) => remote(worker, [...path, String(key)]),
		apply: (_, __, args) =>
			new Promise((resolve, reject) => {
				const id = ++calls;
				waiting.set(id, { resolve, reject });
				worker().postMessage({ id, path: path.join('.'), args });
			})
	}) as unknown as Remote<T>;
}

const h = remote<Harness>(() => worker);
let snapshot: Uint8Array;

beforeAll(async () => {
	snapshot = new Uint8Array(await (await fetch(snapshotUrl)).arrayBuffer());
	worker = spawn();
});
afterAll(() => worker.terminate());
beforeEach(() => h.reset(snapshot));
// Each test ends the sync and its lyric workers, and deletes the files, the downloads and the key.
afterEach(() => h.reset(snapshot));

/** The account's download key, base64 of 32 bytes, and another. */
const KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1)));
const OTHER_KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => 99 - i)));
/** Lyrics of two tracks of the golden library. */
const LYRICS = {
	1001: { kind: 'synced', lines: [{ startMs: 0, text: 'Never gonna give you up' }], plain: null },
	1003: { kind: 'plain', lines: null, plain: 'Another song entirely\nNever again' }
};
/** A search for lyrics, and one that names things alone. */
const LYRIC_SEARCH = { q: 'never', sectionLimit: 5 };
const NAMES_SEARCH = { q: 'never', types: 'tracks,albums', sectionLimit: 5 };
/** A lyric index's ask that finds what the fake answers. */
const ASK = {
	q: 'never',
	exclude: new BigInt64Array(),
	include: undefined,
	phrase: false,
	after: undefined,
	limit: 5
};

/** The account's own rows in the golden library, as the account feed carries them. */
const account = library
	.filter((rows) => ['playlist', 'playlistItem', 'hiddenTrack', 'recentSearch'].includes(rows.kind))
	.map((rows, i) => ({
		position: i + 1,
		op: 'upsert',
		kind: rows.kind,
		id: rows.id,
		key: rows.key,
		rows: rows.tables as unknown as Record<string, Record<string, unknown>[]>
	}));

/** Starts the sync on libraries `ids`, each at position 10, with the key on the server and kept. */
async function started(...ids: string[]) {
	await h.api.setLibraries(ids);
	for (const id of ids) {
		await h.api.setPosition(id, 10);
		await h.api.setFeed(id, [], 10);
	}
	await h.api.setAccount(account, account.length);
	await h.api.setKey(KEY);
	await h.keepKey(KEY);
	await h.start();
	await h.idle();
}

/** Polls `check` until it holds, for at most `ms`. */
async function until(check: () => Promise<boolean>, ms = 8000) {
	const end = Date.now() + ms;
	while (!(await check())) {
		if (Date.now() > end) throw new Error('never came about');
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

/** Waits until library `library`'s lyric index stands at `state`. */
const reaches = (state: string, library = '1') =>
	until(async () => (await h.lyricState(library)) === state);

/** How many times library `library` has been announced as changed in its downloads alone. */
async function announced(library = '1') {
	const [changes, kinds] = [await h.changes(), await h.changedKinds()];
	return changes.filter((id, i) => id === library && kinds[i].join() === 'downloads').length;
}

/** Album 101 pinned, its extras, with `LYRICS`, stored by the engine. */
async function downloaded() {
	for (const [track, lyrics] of Object.entries(LYRICS)) await h.api.setExtras(track, 0, lyrics);
	await h.pinAsk('1', 'album', '101');
	await until(async () => !Object.values(await h.extrasRevs('1')).includes(null));
	await h.idle();
}

describe('a library’s lyric index', () => {
	it('is not started at a start, by a names search or by a search under three letters', async () => {
		await started('1');
		await h.holdLyrics('1', LYRICS);
		await h.stop();
		await h.start();
		await h.idle();
		await h.query('1', 'search', NAMES_SEARCH);
		await h.query('1', 'searchSection', { section: 'tracks', q: 'never' });
		await h.query('1', 'search', { q: 'ne' });
		await h.query('1', 'searchSection', { section: 'lyrics', q: 'ne' });
		await h.idle();
		expect(await h.lyrics()).toEqual([]);
		expect(await h.lyricState('1')).toBe('none');
	});

	it('is started by the first search that searches lyrics, which is answered without waiting for it', async () => {
		await started('1');
		await h.holdLyrics('1', LYRICS);
		await h.setLyricMode('hold');
		const answer = await h.query('1', 'search', LYRIC_SEARCH);
		expect(answer.sections.length).toBeGreaterThan(0);
		await until(async () => (await h.lyrics()).length === 1 && (await h.lyrics())[0].slices === 1);
		expect(await h.lyricState('1')).toBe('building');

		await h.answerLyrics();
		await until(async () => (await h.lyrics())[0].finished);
		await h.answerLyrics();
		await reaches('ready');
		expect((await h.lyrics())[0]).toMatchObject({ tracks: ['1001', '1003'], slices: 1 });
	});

	it('is started by a lyrics section too, and the next lyric search starts no other', async () => {
		await started('1');
		await h.holdLyrics('1', LYRICS);
		await h.query('1', 'searchSection', { section: 'lyrics', q: 'never' });
		await reaches('ready');
		await h.query('1', 'search', LYRIC_SEARCH);
		await h.idle();
		expect(await h.lyrics()).toHaveLength(1);
	});

	it('is not started where no lyric is downloaded, and no body is opened', async () => {
		await started('1');
		const { crypts } = await h.lyricCounts();
		await h.query('1', 'search', LYRIC_SEARCH);
		await h.idle();
		expect(await h.lyrics()).toEqual([]);
		expect(await h.lyricState('1')).toBe('none');
		expect((await h.lyricCounts()).crypts).toBe(crypts);
	});

	it('looks for a downloaded lyric once where there is none, and again once the engine stores extras', async () => {
		await started('1');
		const { reads } = await h.lyricCounts();
		await h.query('1', 'search', LYRIC_SEARCH);
		await h.query('1', 'search', LYRIC_SEARCH);
		await h.query('1', 'searchSection', { section: 'lyrics', q: 'never' });
		expect((await h.lyricCounts()).reads).toBe(reads + 1);
		await downloaded();
		await h.query('1', 'search', LYRIC_SEARCH);
		await reaches('ready');
	});

	it('is failed with no key kept, starting no worker, and the library is announced once', async () => {
		await started('1');
		await h.holdLyrics('1', LYRICS);
		await h.forgetKey();
		const before = await announced();
		await h.query('1', 'search', LYRIC_SEARCH);
		await reaches('failed');
		await h.idle();
		expect(await h.lyrics()).toEqual([]);
		expect(await announced()).toBe(before + 1);
		// Not tried again by the next search.
		await h.query('1', 'search', LYRIC_SEARCH);
		await h.idle();
		expect(await h.lyricState('1')).toBe('failed');
	});

	it('is built in a worker of its own for each library searched', async () => {
		await started('1', '2');
		await h.holdLyrics('1', { 1001: LYRICS[1001] });
		await h.holdLyrics('2', { 1003: LYRICS[1003] });
		await h.query('1', 'search', LYRIC_SEARCH);
		await h.query('2', 'search', LYRIC_SEARCH);
		await reaches('ready', '1');
		await reaches('ready', '2');
		expect((await h.lyrics()).map(({ tracks, terminated }) => ({ tracks, terminated }))).toEqual([
			{ tracks: ['1001'], terminated: false },
			{ tracks: ['1003'], terminated: false }
		]);
	});

	it('is read a slice of a hundred at a time, each acknowledged before the next', async () => {
		await started('1');
		const many = Object.fromEntries(
			Array.from({ length: 150 }, (_, i) => [String(5001 + i), LYRICS[1003]])
		);
		await h.holdLyrics('1', many);
		await h.setLyricMode('hold');
		await h.query('1', 'search', LYRIC_SEARCH);
		await until(async () => (await h.lyrics())[0]?.slices === 1);
		// Held: nothing more is read or sent.
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect((await h.lyrics())[0]).toMatchObject({ slices: 1, finished: false });
		expect((await h.lyrics())[0].tracks).toHaveLength(100);
		await h.setLyricMode('answer');
		await h.answerLyrics();
		await reaches('ready');
		expect((await h.lyrics())[0]).toMatchObject({ slices: 2, finished: true });
		expect((await h.lyrics())[0].tracks).toHaveLength(150);
	});

	describe('ends', () => {
		it('five minutes after the later of its build’s end and the last match, and never while it builds', async () => {
			await started('1');
			await h.holdLyrics('1', LYRICS);
			await h.setLyricMode('hold');
			await h.query('1', 'search', LYRIC_SEARCH);
			await until(async () => (await h.lyrics())[0]?.slices === 1);
			await h.passLyricTime(LYRICS_IDLE_MS + 60_000);
			expect((await h.lyrics())[0].terminated).toBe(false);
			expect(await h.lyricState('1')).toBe('building');

			await h.setLyricMode('answer');
			await h.answerLyrics();
			await reaches('ready');
			await h.passLyricTime(4 * 60_000);
			expect(await h.matchLyrics('1', ASK)).toEqual({ total: 0, at: 0, hits: [] });
			await h.passLyricTime(4 * 60_000);
			expect((await h.lyrics())[0].terminated).toBe(false);
			expect(await h.lyricState('1')).toBe('ready');
			await h.passLyricTime(60_000);
			expect((await h.lyrics())[0].terminated).toBe(true);
			expect(await h.lyricState('1')).toBe('none');

			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('ready');
			expect(await h.lyrics()).toHaveLength(2);
		});

		it('when the engine stores extras, and the next lyric search builds again', async () => {
			await started('1');
			await downloaded();
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('ready');
			expect((await h.lyrics())[0].tracks).toEqual(['1001', '1003']);

			await h.sql('1', 'UPDATE dl.downloads SET extras_rev = NULL');
			await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
			await until(async () => (await h.lyrics())[0].terminated);
			expect(await h.lyricState('1')).toBe('none');
			await until(async () => !Object.values(await h.extrasRevs('1')).includes(null));
			await h.idle();
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('ready');
			expect(await h.lyrics()).toHaveLength(2);
		});

		it('when the engine queues the library’s rows again, and the next lyric search builds again', async () => {
			await started('1');
			await downloaded();
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('ready');

			// The extras the queued rows fetch again are held, so only the queuing ends it.
			await h.api.hold('/track-extras');
			await h.markJustCreated('1');
			await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
			await until(() => h.api.holding());
			expect((await h.lyrics())[0].terminated).toBe(true);
			expect(await h.lyricState('1')).toBe('none');
			await h.api.release();
			await until(async () => !Object.values(await h.extrasRevs('1')).includes(null));
			await h.idle();
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('ready');
			expect(await h.lyrics()).toHaveLength(2);
		});

		it('not at a forget of a track it holds', async () => {
			await started('1');
			await downloaded();
			await until(async () =>
				Object.values(await h.downloadRows('1')).every((row) => row.state === 'done')
			);
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('ready');
			await h.unpin('1', 'album', '101');
			await until(async () => (await h.deletions()).forgets > 0);
			await h.idle();
			expect((await h.lyrics())[0].terminated).toBe(false);
			expect(await h.lyricState('1')).toBe('ready');
		});

		it('at a close', async () => {
			await started('1');
			await h.holdLyrics('1', LYRICS);
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('ready');
			await h.stop();
			expect((await h.lyrics())[0].terminated).toBe(true);
		});

		it('at a swap for a new snapshot, and the next lyric search builds again', async () => {
			await started('1');
			await h.holdLyrics('1', LYRICS);
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('ready');
			// A server restored from a backup knows no run of the device's: a new snapshot is swapped in.
			await h.snapshotWith(
				'1',
				"DELETE FROM main.feed_cursors WHERE feed <> 'library'; UPDATE main.feed_cursors SET epoch = NULL"
			);
			await h.api.restart('2', true);
			await h.api.setFeed('1', [], 10);
			await h.message({ type: 'libraryChanged', libraryId: '1', position: 11 });
			await until(async () => (await h.lyrics())[0].terminated);
			expect(await h.lyricState('1')).toBe('none');
			await h.idle();
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('ready');
			expect(await h.lyrics()).toHaveLength(2);
			expect((await h.lyricCounts()).freedCalls).toBe(0);
		});

		it('when the account loses the library', async () => {
			await started('1', '2');
			await h.holdLyrics('1', LYRICS);
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('ready');
			await h.api.setLibraries(['2']);
			await h.message({ type: 'accessChanged' });
			await until(async () => (await h.lost()).includes('1'));
			expect((await h.lyrics())[0].terminated).toBe(true);
			expect(await h.lyricState('1')).toBe('none');
		});

		it('at a close between two slices, with no call on the file after it', async () => {
			await started('1');
			const many = Object.fromEntries(
				Array.from({ length: 150 }, (_, i) => [String(5001 + i), LYRICS[1003]])
			);
			await h.holdLyrics('1', many);
			await h.closeInFirstLyricSlice();
			await h.query('1', 'search', LYRIC_SEARCH);
			await until(async () => (await h.lyricCounts()).closedInBuild);
			await until(async () => (await h.lyrics())[0].terminated);
			await h.idle();
			expect((await h.lyrics())[0].slices).toBe(1);
			expect((await h.lyricCounts()).readsAfterClose).toBe(0);
			expect((await h.lyricCounts()).freedCalls).toBe(0);
			expect(await h.reported()).toEqual([]);
		});
	});

	describe('ends, and the build under way or the index built is left alone', () => {
		it('at a swap of the file between two slices, with no call on the freed file', async () => {
			await started('1');
			const many = Object.fromEntries(
				Array.from({ length: 150 }, (_, i) => [String(5001 + i), LYRICS[1003]])
			);
			await h.holdLyrics('1', many);
			await h.discardInFirstLyricSlice('1');
			await h.query('1', 'search', LYRIC_SEARCH);
			await until(async () => (await h.lyrics())[0]?.slices === 1);
			await h.idle();
			expect((await h.lyrics())[0].slices).toBe(1);
			expect((await h.lyricCounts()).freedCalls).toBe(0);
			expect(await h.reported()).toEqual([]);
		});

		it('at a close while the build waits for the key, with no worker started that nothing ends', async () => {
			await started('1');
			await h.holdLyrics('1', LYRICS);
			await h.queryAndClose('1', 'search', LYRIC_SEARCH);
			await h.idle();
			expect((await h.lyrics()).filter(({ terminated }) => !terminated)).toEqual([]);
		});

		it('with an old index’s idle time cancelled, so it ends no newer index', async () => {
			await started('1');
			await downloaded();
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('ready');
			await h.passLyricTime(4 * 60_000);

			await h.sql('1', 'UPDATE dl.downloads SET extras_rev = NULL');
			await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
			await until(async () => (await h.lyrics())[0].terminated);
			await until(async () => !Object.values(await h.extrasRevs('1')).includes(null));
			await h.idle();
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('ready');
			await h.passLyricTime(2 * 60_000);
			expect(await h.lyricState('1')).toBe('ready');
			expect((await h.lyrics())[1].terminated).toBe(false);
		});

		it('at a sidecar replaced as damaged', async () => {
			await started('1');
			await h.holdLyrics('1', LYRICS);
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('ready');
			await h.garbleLiveSidecar('1');
			await h.sweep();
			await until(async () => (await h.lyrics())[0].terminated);
			expect(await h.lyricState('1')).toBe('none');
		});

		it('not in a library whose sidecar did not attach, which is read for nothing', async () => {
			await started('1');
			await h.holdLyrics('1', LYRICS);
			await h.stop();
			await h.refuseNextAttach();
			await h.start();
			await h.idle();
			expect(await h.sidecars()).toEqual({ '1': 'failed' });
			const { crypts } = await h.lyricCounts();
			await h.query('1', 'search', LYRIC_SEARCH);
			await h.idle();
			expect(await h.lyrics()).toEqual([]);
			expect(await h.lyricState('1')).toBe('none');
			expect((await h.lyricCounts()).crypts).toBe(crypts);
			expect(await h.reported()).toEqual([]);
		});
	});

	describe('announces its library once', () => {
		it('for a build that succeeds', async () => {
			await started('1');
			await h.holdLyrics('1', LYRICS);
			const before = await announced();
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('ready');
			await h.idle();
			expect(await announced()).toBe(before + 1);
		});

		it('for a build that fails', async () => {
			await started('1');
			await h.holdLyrics('1', LYRICS);
			await h.setLyricMode('failed');
			const before = await announced();
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('failed');
			await h.idle();
			expect(await announced()).toBe(before + 1);
		});

		it('for a build that is ended', async () => {
			await started('1');
			await h.holdLyrics('1', LYRICS);
			await h.setLyricMode('hold');
			const before = await announced();
			await h.query('1', 'search', LYRIC_SEARCH);
			await until(async () => (await h.lyrics())[0]?.slices === 1);
			await h.stop();
			expect(await announced()).toBe(before + 1);
		});
	});

	describe('a build that fails', () => {
		for (const mode of ['failed', 'error'] as const) {
			it(`(${mode === 'failed' ? 'a throw' : 'an error event'}) ends its worker, leaves the catalog answering, and is tried again only after the engine stores extras`, async () => {
				await started('1');
				await downloaded();
				await h.setLyricMode(mode);
				await h.query('1', 'search', LYRIC_SEARCH);
				await reaches('failed');
				expect((await h.lyrics())[0].terminated).toBe(true);
				const answer = await h.query('1', 'search', NAMES_SEARCH);
				expect(answer.sections.length).toBeGreaterThan(0);
				await h.query('1', 'search', LYRIC_SEARCH);
				await h.idle();
				expect(await h.lyrics()).toHaveLength(1);
				expect(await h.lyricState('1')).toBe('failed');
				expect(await h.reported()).toEqual([]);

				await h.setLyricMode('answer');
				await h.sql('1', 'UPDATE dl.downloads SET extras_rev = NULL');
				await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
				await reaches('none');
				await until(async () => !Object.values(await h.extrasRevs('1')).includes(null));
				await h.idle();
				await h.query('1', 'search', LYRIC_SEARCH);
				await reaches('ready');
				expect(await h.lyrics()).toHaveLength(2);
			});
		}

		it('(a throw at the module’s load, with nothing asked) ends its worker, announces once, and does not hang a close', async () => {
			await started('1');
			await h.holdLyrics('1', LYRICS);
			await h.setLyricMode('init');
			const before = await announced();
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('failed');
			await h.idle();
			expect((await h.lyrics())[0].terminated).toBe(true);
			expect(await announced()).toBe(before + 1);
			expect((await h.query('1', 'search', NAMES_SEARCH)).sections.length).toBeGreaterThan(0);
			await h.stop();
			expect(await h.reported()).toEqual([]);
		});

		it('(a throw after the index is built) leaves it failed, and its worker ended', async () => {
			await started('1');
			await h.holdLyrics('1', LYRICS);
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('ready');
			await h.failLyricWorkers();
			await reaches('failed');
			expect((await h.lyrics())[0].terminated).toBe(true);
		});

		it('(a body that will not open) is failed, and nothing is reported', async () => {
			await started('1');
			await h.holdLyrics('1', LYRICS);
			// Opened under another key, the bodies are not JSON.
			await h.keepKey(OTHER_KEY);
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('failed');
			expect((await h.lyrics())[0].terminated).toBe(true);
			expect(await h.reported()).toEqual([]);
		});
	});

	describe('matchLyrics', () => {
		it('rejects while building, answers the window once ready, and rejects after an end', async () => {
			await started('1');
			await h.holdLyrics('1', LYRICS);
			await h.setLyricMode('hold');
			await h.query('1', 'search', LYRIC_SEARCH);
			await until(async () => (await h.lyrics())[0]?.slices === 1);
			await expect(h.matchLyrics('1', ASK)).rejects.toThrow('not indexed');

			await h.setLyricMode('answer');
			await h.answerLyrics();
			await reaches('ready');
			expect(await h.matchLyrics('1', ASK)).toEqual({ total: 0, at: 0, hits: [] });
			expect((await h.lyrics())[0].asks).toBe(1);

			await h.passLyricTime(LYRICS_IDLE_MS);
			await expect(h.matchLyrics('1', ASK)).rejects.toThrow('not indexed');
		});

		it('rejects when the worker ends before it answers', async () => {
			await started('1');
			await h.holdLyrics('1', LYRICS);
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('ready');
			await h.setLyricMode('hold');
			const match = h.matchLyrics('1', ASK);
			await until(async () => (await h.lyrics())[0].asks === 1);
			await h.passLyricTime(LYRICS_IDLE_MS);
			await expect(match).rejects.toThrow('not on this device');
		});
	});

	describe('a real lyric worker, started as the catalog worker starts it', () => {
		it('builds the lyrics held and answers a match', async () => {
			await h.useRealLyrics(lyricWorkerUrl, lyricModuleUrl);
			await started('1');
			await h.holdLyrics('1', LYRICS);
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('ready', '1');
			const window = await h.matchLyrics('1', { ...ASK, q: 'never gonna', phrase: true });
			expect(window.total).toBe(1);
			expect(window.hits.map((hit: { track: string }) => hit.track)).toEqual(['1001']);
		}, 20_000);

		it('that throws is ended without its error reaching the catalog worker’s own global', async () => {
			await h.useThrowingLyrics();
			await started('1');
			await h.holdLyrics('1', LYRICS);
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('failed', '1');
			await h.idle();
			expect(await h.pageErrors()).toEqual([]);
		}, 20_000);

		it('says it failed without a word of what threw', async () => {
			const MARKER = 'MARKER-in-a-lyric';
			await h.useRealLyrics(lyricWorkerUrl, lyricModuleUrl);
			await started('1');
			await h.holdLyrics('1', { 1001: { kind: 'plain', lines: MARKER, plain: null } });
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('failed', '1');
			const { messages } = await h.lyricCounts();
			expect(messages).toContain(JSON.stringify({ type: 'failed' }));
			expect(messages.join()).not.toContain(MARKER);
			expect(JSON.stringify(await h.reported())).not.toContain(MARKER);
		}, 20_000);
	});
});
