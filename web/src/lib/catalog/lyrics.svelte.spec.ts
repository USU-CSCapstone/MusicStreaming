import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import snapshotUrl from '../../../../crates/catalog/parity/library.db?url';
import library from '../../../../crates/catalog/parity/library.json';
import lyricSearches from '../../../../crates/catalog/parity/lyric-search.json';
import parityLyrics from '../../../../crates/catalog/parity/lyrics.json';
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
			// Handled from the start: the rejection can arrive before the idle time's own answer.
			const rejected = expect(h.matchLyrics('1', ASK)).rejects.toThrow('not on this device');
			await until(async () => (await h.lyrics())[0].asks === 1);
			await h.passLyricTime(LYRICS_IDLE_MS);
			await rejected;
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

		it('given a module that does not load, says it failed and nothing more', async () => {
			await h.useRealLyrics(lyricWorkerUrl, '/no-such-module.wasm');
			await started('1');
			await h.holdLyrics('1', LYRICS);
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('failed', '1');
			await h.idle();
			expect((await h.lyricCounts()).messages).toEqual([JSON.stringify({ type: 'failed' })]);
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

/** A line's score in a window, as the lyric index gives it. */
const score = (extraWords: number) => ({ typos: 0, skipped: false, prefixes: 0, extraWords });
/** A window of `never` in `LYRICS`: track 1001's first line, then track 1003's second. */
const HITS = JSON.stringify({
	total: 2,
	at: 0,
	hits: [
		{ score: score(4), track: '1001', line: 0 },
		{ score: score(1), track: '1003', line: 1 }
	]
});

/** A lyric for every track of the golden library that has lyrics: `LYRICS`, and other words. */
const EVERY_LYRIC = {
	...LYRICS,
	...Object.fromEntries(
		['1004', '1005', '1007'].map((id) => [id, { kind: 'plain', lines: null, plain: 'Other words' }])
	)
};

/** What a search answer or section page shows. */
type Answer = {
	sections?: { type: string; items: { lyric: { track: { id: string } } }[] }[];
	items?: { lyric: { track: { id: string } } }[];
	lyricCoverage?: string;
	nextCursor?: string | null;
};

/** The tracks of the lyric matches `answer` shows, a search's or a lyrics section's. */
const shown = (answer: Answer) =>
	(answer.items ?? answer.sections?.find(({ type }) => type === 'lyrics')?.items ?? []).map(
		({ lyric }) => lyric.track.id
	);

/** The outcome of a query: its answer, or the message it was refused with. */
const outcome = (asked: Promise<Answer>) =>
	asked.then(
		(answer) => answer,
		(error: Error) => ({ refused: error.message })
	);

/**
 * Starts the sync on library 1 holding `EVERY_LYRIC`, with its lyric index built in a fake lyric
 * worker that answers every search with `HITS`, and the reads counted from here.
 */
async function indexed() {
	await started('1');
	await h.holdLyrics('1', EVERY_LYRIC);
	await h.query('1', 'search', LYRIC_SEARCH);
	await reaches('ready');
	await h.idle();
	await h.setLyricWindow(HITS);
	await h.clearLyricReads();
}

/**
 * Asks `params` of library 1, `offline` or `slow` as given, while the fake lyric worker holds its
 * window, and waits until it is asked; resolves with the search's outcome, still to come, as
 * `asked`.
 */
async function asking(params: object, offline = false, slow = false) {
	await h.setLyricMode('hold');
	const asks = (await h.lyrics())[0].asks;
	const asked = outcome(h.query('1', 'search', params, offline, slow));
	await until(async () => (await h.lyrics())[0].asks === asks + 1);
	return { asked };
}

describe('a lyric search on the device', () => {
	it('opens only the bodies of the matches a one-word query shows', async () => {
		await h.useRealLyrics(lyricWorkerUrl, lyricModuleUrl);
		await started('1');
		const never = { kind: 'plain', lines: null, plain: 'Never more' };
		await h.holdLyrics('1', { ...LYRICS, 1005: never, 1007: never });
		await h.query('1', 'search', LYRIC_SEARCH);
		await reaches('ready');
		await h.idle();
		await h.clearLyricReads();
		const { crypts } = await h.lyricReads();
		const answer = await h.query('1', 'search', { q: 'never', types: 'lyrics', sectionLimit: 2 });
		const reads = await h.lyricReads();
		expect(shown(answer)).toHaveLength(2);
		expect(reads.bodies).toEqual([shown(answer)]);
		expect(reads.crypts - crypts).toBe(2);
		expect(reads.answers).toEqual(['lyricAnswer']);
	}, 20_000);

	it('opens at most 200 bodies and a page more for a phrase, and none but its own for a page past the 200th', async () => {
		await h.useRealLyrics(lyricWorkerUrl, lyricModuleUrl);
		await started('1');
		const song = { kind: 'plain', lines: null, plain: 'Never gonna give you up' };
		await h.holdLyrics(
			'1',
			Object.fromEntries(Array.from({ length: 300 }, (_, i) => [String(5001 + i), song]))
		);
		await h.query('1', 'search', LYRIC_SEARCH);
		await reaches('ready');
		await h.idle();
		const opened: number[] = [];
		let cursor: string | null | undefined;
		for (let page = 0; page < 6; page++) {
			await h.clearLyricReads();
			const { crypts } = await h.lyricReads();
			const answer: Answer = await h.query('1', 'searchSection', {
				section: 'lyrics',
				q: 'never gonna',
				limit: 50,
				...(cursor && { cursor })
			});
			const reads = await h.lyricReads();
			expect(reads.bodies.flat()).toHaveLength(reads.crypts - crypts);
			opened.push(reads.crypts - crypts);
			cursor = answer.nextCursor;
		}
		// The first five pages' cursors name a match among the first 200, the lift's reach; the sixth's the 250th.
		expect(opened).toEqual([250, 250, 250, 250, 250, 50]);
	}, 30_000);

	it('makes one query and opens nothing where it searches no lyrics', async () => {
		await indexed();
		const { crypts } = await h.lyricReads();
		for (const [name, params] of [
			['search', NAMES_SEARCH],
			['search', { q: 'ne' }],
			['searchSection', { section: 'lyrics', q: 'ne' }]
		] as const) {
			await h.clearLyricReads();
			await h.query('1', name, params);
			const reads = await h.lyricReads();
			expect(reads.answers, JSON.stringify(params)).toEqual(['query']);
			expect(reads.bodies).toEqual([]);
			expect(reads.crypts).toBe(crypts);
		}
		expect((await h.lyrics())[0].asks).toBe(0);
	});

	it('answers the names and indexing while the index builds, and finds the lyrics once it is announced', async () => {
		await started('1');
		await h.holdLyrics('1', EVERY_LYRIC);
		await h.setLyricWindow(HITS);
		await h.setLyricMode('hold');
		const before = await announced();
		const building: Answer = await h.query('1', 'search', LYRIC_SEARCH);
		expect(building.lyricCoverage).toBe('indexing');
		expect(shown(building)).toEqual([]);
		expect(building.sections?.length).toBeGreaterThan(0);

		await h.setLyricMode('answer');
		await h.answerLyrics();
		await until(async () => (await announced()) > before);
		const built: Answer = await h.query('1', 'search', LYRIC_SEARCH);
		expect(built.lyricCoverage).toBeUndefined();
		expect(shown(built)).toEqual(['1001', '1003']);
	});

	it('answers partial after a failed build, asked again on its announcement', async () => {
		await started('1');
		await h.holdLyrics('1', LYRICS);
		await h.setLyricWindow(HITS);
		await h.setLyricMode('failed');
		const before = await announced();
		expect((await h.query('1', 'search', LYRIC_SEARCH)).lyricCoverage).toBe('indexing');
		await until(async () => (await announced()) > before);
		const failed: Answer = await h.query('1', 'search', LYRIC_SEARCH);
		expect(failed.lyricCoverage).toBe('partial');
		expect(shown(failed)).toEqual([]);
	});

	it('answers partial with no key kept to open the lyrics, and opens none', async () => {
		await indexed();
		await h.forgetKey();
		const { crypts } = await h.lyricReads();
		const answer: Answer = await h.query('1', 'search', LYRIC_SEARCH);
		expect(answer.lyricCoverage).toBe('partial');
		expect(shown(answer)).toEqual([]);
		expect((await h.lyricReads()).bodies).toEqual([]);
		expect((await h.lyricReads()).crypts).toBe(crypts);
	});

	it('leaves out the matches whose lyrics do not open, and reports nothing', async () => {
		await indexed();
		// Opened under another key, the bodies are not JSON.
		await h.keepKey(OTHER_KEY);
		const answer: Answer = await h.query('1', 'search', LYRIC_SEARCH);
		expect(shown(answer)).toEqual([]);
		expect((await h.lyricReads()).bodies).toEqual([['1001', '1003']]);
		expect(await h.reported()).toEqual([]);
	});

	it('in a library holding no lyrics starts no worker, and says partial only where its tracks have lyrics', async () => {
		await started('1');
		await h.clearLyricReads();
		const missing: Answer = await h.query('1', 'search', LYRIC_SEARCH);
		expect(missing.lyricCoverage).toBe('partial');
		expect(shown(missing)).toEqual([]);
		expect((await h.lyricReads()).answers).toEqual(['lyricAnswer']);

		await h.sql('1', "UPDATE tracks SET lyrics_kind = 'none'");
		const none: Answer = await h.query('1', 'search', LYRIC_SEARCH);
		expect(none).not.toHaveProperty('lyricCoverage');
		await h.idle();
		expect(await h.lyrics()).toEqual([]);
	});

	it('leaves out the match of a track forgotten between the window and the bodies, and keeps the rest', async () => {
		await indexed();
		const { asked } = await asking(LYRIC_SEARCH);
		await h.forgetTrack('1', '1001');
		await h.answerLyrics();
		const answer = (await asked) as Answer;
		expect(shown(answer)).toEqual(['1003']);
	});

	it('equals what the catalog answers for the same window and texts, for every golden lyric search', async () => {
		await h.useRealLyrics(lyricWorkerUrl, lyricModuleUrl);
		await started('1');
		await h.holdLyrics('1', parityLyrics);
		await h.query('1', 'search', LYRIC_SEARCH);
		await reaches('ready');
		await h.idle();
		for (const golden of lyricSearches)
			expect(
				await h.query('1', golden.query, golden.params),
				JSON.stringify(golden.params)
			).toEqual(golden.answer);
	}, 20_000);

	describe('between the window and the bodies', () => {
		it('is refused at a close, with no call on a freed file', async () => {
			await indexed();
			const { asked } = await asking(LYRIC_SEARCH);
			await h.stop();
			await h.answerLyrics();
			expect(await asked).toEqual({ refused: 'the library is not on this device' });
			expect((await h.lyricCounts()).freedCalls).toBe(0);
		});

		it('is answered again from the top at a swap of the file, with no call on the freed one', async () => {
			await indexed();
			const { asked } = await asking(LYRIC_SEARCH);
			await h.snapshotWith(
				'1',
				"DELETE FROM main.feed_cursors WHERE feed <> 'library'; UPDATE main.feed_cursors SET epoch = NULL"
			);
			await h.api.restart('2', true);
			await h.api.setFeed('1', [], 10);
			await h.message({ type: 'libraryChanged', libraryId: '1', position: 11 });
			await until(async () => (await h.lyrics())[0].terminated);
			const answer = (await asked) as Answer;
			// A new index is building for the new file.
			expect(answer.lyricCoverage).toBe('indexing');
			expect(shown(answer)).toEqual([]);
			expect((await h.lyricCounts()).freedCalls).toBe(0);
		});

		it('is answered again from the top at the lyric worker’s end, without its window', async () => {
			await indexed();
			const { asked } = await asking(LYRIC_SEARCH);
			await h.failLyricWorkers();
			const answer = (await asked) as Answer;
			expect(answer.lyricCoverage).toBe('partial');
			expect(shown(answer)).toEqual([]);
			expect((await h.lyricReads()).bodies).toEqual([]);
		});

		it('is refused at an apply that begins, where not offline', async () => {
			await indexed();
			const { asked } = await asking(LYRIC_SEARCH);
			await h.holdRebase('1');
			await h.answerLyrics();
			expect(await asked).toEqual({ refused: 'the library is being updated on this device' });
			expect((await h.lyricReads()).bodies).toEqual([]);
		});

		it('is answered again from the top after an apply that began and ended', async () => {
			await indexed();
			const { asked } = await asking(LYRIC_SEARCH);
			const counts = {
				position: 11,
				op: 'upsert',
				kind: 'library',
				id: '1',
				rows: { libraries: [{ id: '1', track_count: 7, album_count: 0, artist_count: 0 }] }
			};
			await h.api.setFeed('1', [counts], 11);
			await h.message({ type: 'libraryChanged', libraryId: '1', position: 11 });
			await until(async () => (await h.cursor('1', 'library')) === 11);
			await h.idle();
			await h.setLyricMode('answer');
			await h.answerLyrics();
			const answer = (await asked) as Answer;
			expect(shown(answer)).toEqual(['1001', '1003']);
			expect((await h.lyrics())[0].asks).toBe(2);
		});

		it('waits for an apply that begins, offline, and asks for the window again', async () => {
			await indexed();
			const { asked } = await asking(LYRIC_SEARCH, true);
			await h.holdRebase('1');
			await h.setLyricMode('answer');
			await h.answerLyrics();
			// Held while the apply is.
			const early = await Promise.race([asked, new Promise((r) => setTimeout(r, 100, 'waiting'))]);
			expect(early).toBe('waiting');
			await h.releasePending();
			const answer = (await asked) as Answer;
			expect(shown(answer)).toEqual(['1001', '1003']);
			expect((await h.lyrics())[0].asks).toBe(2);
		});

		it('asks for the window again after an apply that began and ended before the window came, offline', async () => {
			await indexed();
			const { asked } = await asking(LYRIC_SEARCH, true);
			await h.holdRebase('1');
			await h.releasePending();
			await until(async () => (await h.states()).at(-1)?.['1']?.applying === false);
			await h.setLyricMode('answer');
			await h.answerLyrics();
			const answer = (await asked) as Answer;
			expect(shown(answer)).toEqual(['1001', '1003']);
			expect((await h.lyrics())[0].asks).toBe(2);
		});

		it('has its search index built again, and keeps its window, when another library’s is built meanwhile', async () => {
			await started('1', '2');
			await h.holdLyrics('1', EVERY_LYRIC);
			await h.query('1', 'search', LYRIC_SEARCH);
			await reaches('ready');
			await h.idle();
			await h.setLyricWindow(HITS);
			const { asked } = await asking(LYRIC_SEARCH, true);
			await h.prepareIndex('2');
			await until(() => h.indexed('2'));
			await h.setLyricMode('answer');
			await h.answerLyrics();
			const answer = (await asked) as Answer;
			expect(answer).not.toHaveProperty('refused');
			expect(shown(answer)).toEqual(['1001', '1003']);
		});

		it('is refused at an account apply that fails part-way, as a file that does not read is', async () => {
			await indexed();
			const { asked } = await asking(LYRIC_SEARCH, true);
			await h.failCommit('account');
			await h.api.setAccount(
				[...account, { ...account[0], position: account.length + 1 }],
				account.length + 1
			);
			await h.message({ type: 'accountChanged', position: account.length + 1 });
			await h.idle();
			await h.setLyricMode('answer');
			await h.answerLyrics();
			expect(await asked).toEqual({ refused: 'the library is not on this device' });
			expect((await h.lyricReads()).bodies).toEqual([]);
		});
	});

	it('is answered in two libraries asked at once, with no search index built after the answers', async () => {
		await h.useRealLyrics(lyricWorkerUrl, lyricModuleUrl);
		await started('1', '2');
		await h.holdLyrics('1', LYRICS);
		await h.holdLyrics('2', LYRICS);
		for (const library of ['1', '2']) {
			await h.query(library, 'search', LYRIC_SEARCH);
			await reaches('ready', library);
		}
		await h.idle();
		const before = (await h.builds()).begins;
		const asked = Promise.all([
			h.query('1', 'search', LYRIC_SEARCH, true),
			h.query('2', 'search', LYRIC_SEARCH, true)
		]);
		const hung = new Promise((resolve) => setTimeout(() => resolve('hung'), 10_000));
		expect(await Promise.race([asked, hung])).not.toBe('hung');
		// Each search has its index built once more at most, besides the one the first began with
		// and one left waiting from the start: searches that undo each other's build many more.
		const atAnswer = (await h.builds()).begins;
		expect(atAnswer - before).toBeLessThanOrEqual(8);
		await h.idle();
		expect((await h.builds()).begins).toBe(atAnswer);
	}, 20_000);

	describe('between the bodies and the answer', () => {
		for (const [act, refused] of [
			['close', 'is refused at a close'],
			['discard', 'is refused at a swap of the file']
		] as const) {
			it(`${refused}, with no call on a freed file`, async () => {
				await indexed();
				await h.actInBodies(act);
				const answer = await outcome(h.query('1', 'search', LYRIC_SEARCH));
				expect(answer).toEqual({ refused: 'the library is not on this device' });
				expect((await h.lyricReads()).bodies).toHaveLength(1);
				expect((await h.lyricCounts()).freedCalls).toBe(0);
			});
		}

		it('is answered again from the top at the index’s idle end, without its window', async () => {
			await indexed();
			await h.actInBodies('idle');
			const answer: Answer = await h.query('1', 'search', LYRIC_SEARCH);
			// The next search builds the index again.
			expect(answer.lyricCoverage).toBe('indexing');
			expect(shown(answer)).toEqual([]);
			expect((await h.lyricReads()).bodies).toHaveLength(1);
		});

		it('is answered again from the top at the lyric worker’s end, without its window', async () => {
			await indexed();
			await h.actInBodies('end');
			const answer: Answer = await h.query('1', 'search', LYRIC_SEARCH);
			expect(answer.lyricCoverage).toBe('partial');
			expect(shown(answer)).toEqual([]);
			expect((await h.lyricReads()).bodies).toHaveLength(1);
		});
	});
});

describe('a lyric search on the device for a server that is only slow', () => {
	it('finds the lyrics as the same search offline does, with the lyric index ready', async () => {
		await indexed();
		const offline: Answer = await h.query('1', 'search', LYRIC_SEARCH, true);
		const slow: Answer = await h.query('1', 'search', LYRIC_SEARCH, true, true);
		expect(shown(slow)).toEqual(['1001', '1003']);
		expect(slow).toEqual(offline);
	});

	for (const [index, made] of [
		['none', async () => started('1').then(() => h.holdLyrics('1', EVERY_LYRIC))],
		[
			'building',
			async () => {
				await started('1');
				await h.holdLyrics('1', EVERY_LYRIC);
				await h.setLyricMode('hold');
				await h.query('1', 'search', LYRIC_SEARCH);
				await reaches('building');
			}
		],
		[
			'failed',
			async () => {
				await started('1');
				await h.holdLyrics('1', EVERY_LYRIC);
				await h.setLyricMode('failed');
				await h.query('1', 'search', LYRIC_SEARCH);
				await reaches('failed');
			}
		],
		['ready with no key kept', async () => indexed().then(() => h.forgetKey())]
	] as const) {
		it(`answers the names and partial with the lyric index ${index}, and no field where no track has lyrics`, async () => {
			await made();
			const state = await h.lyricState('1');
			await h.clearLyricReads();
			const answer: Answer = await h.query('1', 'search', LYRIC_SEARCH, true, true);
			expect(answer.lyricCoverage).toBe('partial');
			expect(shown(answer)).toEqual([]);
			expect(answer.sections?.length).toBeGreaterThan(0);
			expect((await h.lyricReads()).bodies).toEqual([]);

			await h.sql('1', "UPDATE tracks SET lyrics_kind = 'none'");
			expect(await h.query('1', 'search', LYRIC_SEARCH, true, true)).not.toHaveProperty(
				'lyricCoverage'
			);
			expect(await h.lyricState('1')).toBe(state);
		});
	}

	it('starts no worker and no build where the same search not slow does', async () => {
		await started('1');
		await h.holdLyrics('1', EVERY_LYRIC);
		await h.query('1', 'search', LYRIC_SEARCH, true, true);
		await h.query('1', 'searchSection', { section: 'lyrics', q: 'never' }, true, true);
		await h.idle();
		expect(await h.lyricState('1')).toBe('none');
		expect(await h.lyrics()).toEqual([]);

		await h.query('1', 'search', LYRIC_SEARCH, true);
		await reaches('ready');
		expect(await h.lyrics()).toHaveLength(1);
	});

	it('does not move the idle time: the index ends five minutes after its last search that was not slow', async () => {
		await indexed();
		await h.passLyricTime(4 * 60_000);
		await h.query('1', 'search', LYRIC_SEARCH);
		await h.passLyricTime(3 * 60_000);
		expect(shown(await h.query('1', 'search', LYRIC_SEARCH, true, true))).toEqual(['1001', '1003']);
		await h.passLyricTime(90_000);
		expect(shown(await h.query('1', 'search', LYRIC_SEARCH, true, true))).toEqual(['1001', '1003']);
		expect((await h.lyrics())[0].terminated).toBe(false);
		await h.passLyricTime(60_000);
		expect((await h.lyrics())[0].terminated).toBe(true);
		expect(await h.lyricState('1')).toBe('none');
	});

	for (const [end, act] of [
		['idle end', () => h.passLyricTime(LYRICS_IDLE_MS)],
		['failure', () => h.failLyricWorkers()]
	] as const) {
		it(`is answered with the names and partial at the lyric worker’s ${end} while it waits for the window, starting no build`, async () => {
			await indexed();
			const { asked } = await asking(LYRIC_SEARCH, true, true);
			await act();
			const answer = (await asked) as Answer;
			expect(answer.lyricCoverage).toBe('partial');
			expect(shown(answer)).toEqual([]);
			expect((await h.lyricReads()).bodies).toEqual([]);
			await h.idle();
			expect(await h.lyrics()).toHaveLength(1);
			expect(await h.lyricState('1')).not.toBe('building');
		});
	}
});

describe('a lyric search’s plan', () => {
	it('is freed however the search ends: answered, looked at again, with no key kept or thrown', async () => {
		/** The plans made by the last call of `freed`. */
		let before = 0;
		/** Expects `made` more plans made since the last call, every one of them freed. */
		const freed = async (made: number) => {
			const { plansMade, plansFreed } = await h.lyricCounts();
			expect(plansMade - before).toBe(made);
			expect(plansFreed).toBe(plansMade);
			before = plansMade;
		};
		await indexed();
		await freed(1);

		await h.query('1', 'search', LYRIC_SEARCH);
		await freed(1);
		await h.query('1', 'search', NAMES_SEARCH);
		await freed(1);

		await h.forgetKey();
		expect((await h.query('1', 'search', LYRIC_SEARCH)).lyricCoverage).toBe('partial');
		await freed(1);
		await h.keepKey(KEY);

		await h.setLyricWindow('not a window');
		await expect(h.query('1', 'search', LYRIC_SEARCH)).rejects.toThrow();
		await freed(1);
		await h.setLyricWindow(HITS);

		// Looked at again once the worker ends, then answered without it.
		const again = await asking(LYRIC_SEARCH);
		await h.failLyricWorkers();
		expect(((await again.asked) as Answer).lyricCoverage).toBe('partial');
		await freed(2);
	});
});
