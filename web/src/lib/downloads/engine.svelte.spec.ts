import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import snapshotUrl from '../../../../crates/catalog/parity/library.db?url';
import library from '../../../../crates/catalog/parity/library.json';
import type { Harness } from '$lib/catalog/fake-worker';

/** What a test asks of the worker, each call answered when the worker is done. */
type Remote<T> = {
	[K in keyof T]: T[K] extends (...args: infer A) => infer R
		? (...args: A) => Promise<Awaited<R>>
		: Remote<T[K]>;
};

// OPFS file handles exist only in a dedicated worker, so the engine runs in one, inside the sync
// of `fake-worker.ts`, against a fake server whose `getAudio` serves every track.
let worker: Worker;
let calls = 0;
const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

/** Starts a worker whose answers settle the calls waiting on it. */
function spawn() {
	const worker = new Worker(new URL('../catalog/fake-worker.ts', import.meta.url), {
		type: 'module'
	});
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

/** How long a hand-over waits for the old owner's worker to say it paused (`client.svelte.ts`). */
const PAUSE_MS = 3000;
/** The account's download key, base64 of 32 bytes. */
const KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1)));
/** The bytes of each track's audio the fake server serves, and where a held body stops. */
const AUDIO_BYTES = 60_000;
const HELD_AT = 21_003;
/** The golden album 101's tracks the device wants: the others are missing or hidden. */
const ALBUM_101 = ['1001', '1003'];
/** A held body's `Range`, as the next request resumes it. */
const from = (held: number) => `bytes=${held}-`;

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

/** Has `on`'s fake server hold library 1 at position 10, with the account's rows and its key. */
async function serve(on: Remote<Harness> = h) {
	await on.api.setLibraries(['1']);
	await on.api.setPosition('1', 10);
	await on.api.setFeed('1', [], 10);
	await on.api.setAccount(account, account.length);
	await on.api.setKey(KEY);
}

/** Starts `on`'s sync on library 1 and waits for it to settle. */
async function started(on: Remote<Harness> = h) {
	await serve(on);
	await on.start();
	await on.idle();
}

/** Polls `check` until it holds, for at most `ms`. */
async function until(check: () => Promise<boolean>, ms = 8000) {
	const end = Date.now() + ms;
	while (!(await check())) {
		if (Date.now() > end) throw new Error('never came about');
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

/** Whether every row of `on`'s library 1 is in `state`. */
const all =
	(state: string, on: Remote<Harness> = h) =>
	async () =>
		Object.values(await on.downloadRows('1')).every((row) => row.state === state);

/** Pins album 101 and waits for what it starts to settle. */
async function pinned(on: Remote<Harness> = h) {
	await on.pinAsk('1', 'album', '101');
	await on.idle();
}

/** The last progress the engine told. */
const lastProgress = async () => (await h.progress()).at(-1);

describe('the download engine', () => {
	it('fetches a pinned album’s tracks to done in order, sealed under the key, and progress counts them', async () => {
		await started();
		// Held, and no longer wanted: not counted.
		await h.sql(
			'1',
			"INSERT INTO dl.downloads (track_id, wanted, state, size, bytes, unwanted_at) VALUES (9999, 0, 'done', 9, 9, 0)"
		);
		await pinned();
		await until(all('done'));

		expect(await h.api.audioRanges()).toEqual([
			{ track: '1001', range: '' },
			{ track: '1003', range: '' }
		]);
		expect(await h.api.asked('/me/download-key')).toHaveLength(1);
		const rows = await h.fullRows('1');
		for (const track of ALBUM_101) {
			expect(rows[track]).toMatchObject({
				wanted: 1,
				state: 'done',
				size: AUDIO_BYTES,
				bytes: AUDIO_BYTES,
				etag: `"a${track}-0"`,
				attempts: 0,
				audio_rev: 0
			});
			expect(await h.audioFile('1', track)).toMatchObject({ whole: true, held: AUDIO_BYTES });
		}
		const check = await h.deviceCheck();
		expect(await h.keyCheck('1')).toBe(check);
		expect((await h.audioFile('1', '1001'))?.check).toBe(check);

		const progress = await h.progress();
		expect(progress).toContainEqual({ active: 1, done: 0, total: 2, bytes: 0 });
		expect(progress).toContainEqual({ active: 1, done: 1, total: 2, bytes: 0 });
		expect(progress.at(-1)).toEqual({ active: 0, done: 2, total: 2, bytes: 0 });
		// Spaced out while a file arrives: a few for each file, not one for each piece.
		expect(progress.length).toBeLessThanOrEqual(8);
		expect((await h.changedKinds()).at(-1)).toEqual(['downloads']);
		expect(await h.reported()).toEqual([]);
	});

	it('goes on from the bytes held after a hand-over mid-file, in the next owner, with the same nonce', async () => {
		await started();
		await h.api.holdAudio(HELD_AT);
		await h.pinAsk('1', 'album', '101');
		await until(() => h.api.audioHeld());
		expect(await h.timedPause()).toBeLessThan(PAUSE_MS);
		const before = (await h.audioFile('1', '1001'))!;
		expect(before.held).toBeGreaterThan(0);
		expect(before.held).toBeLessThan(AUDIO_BYTES);

		const last = worker;
		worker = spawn();
		last.terminate();
		await started();
		await until(all('done'));

		expect((await h.api.audioRanges())[0]).toEqual({ track: '1001', range: from(before.held) });
		expect(await h.audioFile('1', '1001')).toMatchObject({ whole: true, nonce: before.nonce });
		expect((await h.fullRows('1'))['1001']).toMatchObject({ attempts: 0, error: null });
		expect(await h.reported()).toEqual([]);
	});

	it('waits out a file the terminated owner holds for two seconds, failing no row', async () => {
		await started();
		await h.api.holdAudio(HELD_AT);
		await h.pinAsk('1', 'album', '101');
		await until(() => h.api.audioHeld());
		const held = (await h.audioFile('1', '1001'))!.held;
		// Killed with the file's handle open, as a closed tab leaves it.
		worker.terminate();
		worker = spawn();
		await h.holdAudioHandles(2000);
		await started();
		await until(all('done'));

		// Tried again every quarter second meanwhile.
		expect(await h.audioRefusals()).toBeGreaterThan(4);
		expect((await h.api.audioRanges())[0]).toEqual({ track: '1001', range: from(held) });
		expect(await h.audioFile('1', '1001')).toMatchObject({ whole: true });
		for (const track of ALBUM_101)
			expect((await h.fullRows('1'))[track]).toMatchObject({ attempts: 0, error: null });
		expect(await h.reported()).toEqual([]);
	});

	it('leaves a file held past its wait queued, failing nothing, and goes on once it is let go', async () => {
		await started();
		await h.holdAudioHandles(5000);
		await pinned();

		expect((await h.fullRows('1'))['1001']).toMatchObject({ state: 'queued', attempts: 0 });
		expect(await h.api.audioRanges()).toEqual([]);
		await until(all('done'));
		expect((await h.fullRows('1'))['1001']).toMatchObject({ attempts: 0, error: null });
	});

	it('finishes a row on the new connection when a snapshot is swapped in mid-file', async () => {
		await started();
		await h.api.holdAudio(HELD_AT);
		await h.pinAsk('1', 'album', '101');
		await until(() => h.api.audioHeld());
		// A server restored from a backup knows no run of the device's: a new snapshot is swapped in.
		await h.api.restart('2', true);
		await h.api.setFeed('1', [], 11);
		await h.message({ type: 'libraryChanged', libraryId: '1', position: 11 });
		await until(async () => (await h.connected()).includes('free'));
		await h.api.releaseAudio();
		await until(all('done'));

		expect(await h.audioFile('1', '1001')).toMatchObject({ whole: true });
		expect(await h.api.audioRanges()).toHaveLength(2);
		expect(await h.reported()).toEqual([]);
	});

	it('goes on after a restart between the begin and the end of a file, against the ETag and total recorded at its begin', async () => {
		await started();
		await h.api.holdAudio(HELD_AT);
		await h.pinAsk('1', 'album', '101');
		await until(() => h.api.audioHeld());
		expect((await h.fullRows('1'))['1001']).toMatchObject({
			state: 'downloading',
			etag: '"a1001-0"',
			size: AUDIO_BYTES,
			bytes: 0
		});
		await h.stop();
		const held = (await h.audioFile('1', '1001'))!.held;
		await h.api.releaseAudio();

		await h.start();
		await until(all('done'));
		expect(await h.api.audioRanges()).toEqual([
			{ track: '1001', range: '' },
			{ track: '1001', range: from(held) },
			{ track: '1003', range: '' }
		]);
		expect(await h.audioFile('1', '1001')).toMatchObject({ whole: true });
	});

	it('starts a file over after a restart when the server’s file is no longer the one recorded', async () => {
		await started();
		await h.api.holdAudio(HELD_AT);
		await h.pinAsk('1', 'album', '101');
		await until(() => h.api.audioHeld());
		await h.stop();
		const held = (await h.audioFile('1', '1001'))!.held;
		await h.api.releaseAudio();
		await h.api.replaceAudio('1001');

		await h.start();
		await until(all('done'));
		expect((await h.api.audioRanges()).slice(1, 3)).toEqual([
			{ track: '1001', range: from(held) },
			{ track: '1001', range: '' }
		]);
		expect(await h.audioFile('1', '1001')).toMatchObject({ whole: true });
		expect((await h.fullRows('1'))['1001']).toMatchObject({ etag: '"a1001-1"' });
	});

	describe('a row’s own failure', () => {
		it('a 404 from the server fails the row, the next is fetched, and the row is tried again once due', async () => {
			await started();
			await h.api.failAfter('/tracks/1001/audio', 0, 404, true);
			await pinned();
			await until(async () => (await h.fullRows('1'))['1003'].state === 'done');

			const failed = (await h.fullRows('1'))['1001'];
			expect(failed).toMatchObject({ state: 'failed', error: 'http 404', attempts: 1 });
			expect(Number(failed.retry_at) - Date.now()).toBeGreaterThan(3000);
			expect((await lastProgress())?.paused).toBeUndefined();

			// Due soon: the engine wakes for it, asked by no one.
			await h.api.healed();
			await h.sql(
				'1',
				"UPDATE dl.downloads SET retry_at = unixepoch('subsec') * 1000 + 300 WHERE track_id = 1001"
			);
			await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
			await until(all('done'));
			expect((await h.fullRows('1'))['1001']).toMatchObject({ error: null, attempts: 0 });
		});

		it('a row due weeks ahead is looked at again after minutes, not in a loop', async () => {
			await started();
			await h.api.failAfter('/tracks/1001/audio', 0, 404, true);
			await pinned();
			await until(async () => (await h.fullRows('1'))['1003'].state === 'done');
			await h.sql(
				'1',
				"UPDATE dl.downloads SET retry_at = unixepoch('subsec') * 1000 + 30 * 86400000 WHERE track_id = 1001"
			);
			await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
			await new Promise((resolve) => setTimeout(resolve, 200));
			const told = (await h.progress()).length;
			await new Promise((resolve) => setTimeout(resolve, 600));
			expect((await h.progress()).length - told).toBeLessThan(5);
		});

		it('a wanted row whose track is gone from the catalog fails, asking nothing', async () => {
			await started();
			await pinned();
			await until(all('done'));
			await h.sql('1', 'INSERT INTO dl.downloads (track_id, wanted) VALUES (9998, 1)');
			const asked = (await h.api.audioRanges()).length;
			await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
			await until(async () => (await h.fullRows('1'))['9998'].state === 'failed');
			expect((await h.fullRows('1'))['9998']).toMatchObject({ error: 'gone', attempts: 1 });
			expect(await h.api.audioRanges()).toHaveLength(asked);
		});

		it('an answer it cannot verify fails the row', async () => {
			await started();
			// A `200` with no ETag.
			await h.api.failAfter('/tracks/1001/audio', 0, 200, true);
			await pinned();
			await until(async () => (await h.fullRows('1'))['1003'].state === 'done');
			expect((await h.fullRows('1'))['1001']).toMatchObject({
				state: 'failed',
				error: 'unverifiable',
				attempts: 1
			});
		});
	});

	describe('the queue pauses, and no row fails', () => {
		/** Asserts the queue paused for `reason` with album 101's rows queued and untried. */
		async function pausedFor(reason: string) {
			const rows = await h.fullRows('1');
			for (const track of ALBUM_101)
				expect(rows[track]).toMatchObject({ state: 'queued', attempts: 0, error: null });
			expect((await lastProgress())?.paused).toBe(reason);
		}

		for (const [name, fail, reason] of [
			['a 503', () => h.api.failAfter('/audio', 0, 503, true), 'server'],
			['a 500 from the server', () => h.api.failAfter('/audio', 0, 500, true), 'server'],
			['a 404 a proxy sent', () => h.api.failAfter('/audio', 0, 404, false), 'server'],
			['a 401', () => h.api.failAfter('/audio', 0, 401, true), 'server'],
			['a 502 a proxy sent', () => h.api.failAfter('/audio', 0, 502, false), 'server'],
			['no network', () => h.api.unreachable('/audio'), 'offline'],
			['no key from the server', () => h.api.failAfter('/me/download-key', 0, 404, true), 'server'],
			['no network for the key', () => h.api.unreachable('/me/download-key'), 'offline'],
			['a full device', () => h.fillAudio(true), 'device']
		] as const) {
			it(`at ${name}, and goes on when asked again`, async () => {
				await started();
				await fail();
				await pinned();
				await pausedFor(reason);

				await h.api.healed();
				await h.fillAudio(false);
				await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
				await until(all('done'));
				expect((await lastProgress())?.paused).toBeUndefined();
				expect(await h.reported()).toEqual([]);
			});
		}

		it('after a 503, again once its Retry-After has passed, asked by no one', async () => {
			await started();
			await h.api.failAfter('/audio', 0, 503, true, { 'retry-after': '1' });
			await pinned();
			await pausedFor('server');
			await h.api.healed();
			await until(all('done'), 3000);
		});

		for (const [name, retry] of [
			['an HTTP-date', 'Wed, 21 Oct 2099 07:28:00 GMT'],
			['zero seconds', '0']
		]) {
			it(`a 503 whose Retry-After is ${name} pauses the usual while, not none`, async () => {
				await started();
				await h.api.failAfter('/audio', 0, 503, true, { 'retry-after': retry });
				await pinned();
				await pausedFor('server');
				await new Promise((resolve) => setTimeout(resolve, 600));
				expect((await h.api.asked('/audio')).length).toBeLessThan(4);
			});
		}

		it('at a body cut short, keeping its bytes for the next try', async () => {
			await started();
			await h.api.cutAudio(HELD_AT);
			await pinned();
			await pausedFor('offline');
			const held = (await h.audioFile('1', '1001'))!.held;
			expect(held).toBeGreaterThan(0);

			// The hello alone asks again: the feeds it pulls are down, so no catch-up does.
			await h.api.failAfter('changes', 0, 500);
			await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
			await until(all('done'));
			expect((await h.api.audioRanges())[1]).toEqual({ track: '1001', range: from(held) });
			expect(await h.audioFile('1', '1001')).toMatchObject({ whole: true });
		});

		it('offline or working offline, before any request', async () => {
			await started();
			await h.setOnline(false);
			await pinned();
			await pausedFor('offline');
			expect(await h.api.asked('/me/download-key')).toEqual([]);
			expect(await h.api.audioRanges()).toEqual([]);
		});
	});

	describe('stopping', () => {
		it('a close waits for the file under way, its handle let go', async () => {
			await started();
			await h.api.holdAudio(HELD_AT);
			await h.pinAsk('1', 'album', '101');
			await until(() => h.api.audioHeld());
			await h.stop();
			expect(await h.events()).toEqual(['audio closed', 'stopped']);
		});

		it('a pause mid-file is answered within PAUSE_MS', async () => {
			await started();
			await h.api.holdAudio(HELD_AT);
			await h.pinAsk('1', 'album', '101');
			await until(() => h.api.audioHeld());
			expect(await h.timedPause()).toBeLessThan(PAUSE_MS);
			worker.terminate();
			worker = spawn();
		});
	});

	describe('repairing', () => {
		for (const decode of [false, true])
			it(`fetches again a file the player had repaired${decode ? ' as undecodable' : ''}, asked by no one else`, async () => {
				await started();
				await pinned();
				await until(all('done'));
				expect(await h.repair('1', '1001', '"a1001-0"', decode)).toBe('repaired');
				expect(await h.hasAudio('1', '1001')).toBe(false);
				await until(all('done'));
				expect(await h.hasAudio('1', '1001')).toBe(true);
			});
	});

	describe('a key that is not the files’ own', () => {
		/** Album 101 downloaded, then the device stopped with its sidecar's check value `check`. */
		async function downloaded(check?: string) {
			await started();
			await pinned();
			await until(all('done'));
			if (check) await h.sql('1', `UPDATE dl.state SET value = x'${check}'`);
			await h.stop();
		}

		it('deletes the library’s audio and queues its rows again, the pins kept, and the user is told once', async () => {
			await downloaded('00000000');
			const before = (await h.requeues()).length;
			await h.api.failAfter('/audio', 2, 503, true);
			await h.start();
			await h.idle();

			expect(await h.rekeyed()).toEqual(['1']);
			for (const track of ALBUM_101) expect(await h.audioFile('1', track)).toBeNull();
			const rows = await h.fullRows('1');
			for (const track of ALBUM_101)
				expect(rows[track]).toMatchObject({
					wanted: 1,
					state: 'queued',
					etag: null,
					size: null,
					bytes: 0,
					audio_rev: null
				});
			expect(await h.pins('1')).toEqual({ 'album:101': 0 });
			// Set again by the first file the new key writes.
			expect(await h.keyCheck('1')).toBe(await h.deviceCheck());
			expect((await h.requeues()).slice(before, before + 2)).toEqual([
				'requeueOnStart',
				'requeueAll'
			]);

			await h.api.healed();
			await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
			await until(all('done'));
			expect(await h.audioFile('1', '1001')).toMatchObject({ whole: true });

			// The next start finds nothing to do again and tells no one.
			const asked = (await h.api.audioRanges()).length;
			await h.stop();
			await h.start();
			await h.idle();
			expect(await h.rekeyed()).toEqual(['1']);
			expect(await h.api.audioRanges()).toHaveLength(asked);
			expect(await h.audioFile('1', '1001')).toMatchObject({ whole: true });
			expect(await h.reported()).toEqual([]);
		});

		it('leaves a library whose check value is the key’s alone', async () => {
			await downloaded();
			const asked = (await h.api.audioRanges()).length;
			await h.start();
			await h.idle();

			expect(await h.rekeyed()).toEqual([]);
			expect(await h.requeues()).not.toContain('requeueAll');
			expect(await h.api.audioRanges()).toHaveLength(asked);
			for (const track of ALBUM_101)
				expect(await h.audioFile('1', track)).toMatchObject({ whole: true });
		});

		/** Gives library 1 `n` more rows, held and unwanted, so a re-key takes several slices. */
		const many = (n: number) =>
			h.sql(
				'1',
				`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${n})
				 INSERT INTO dl.downloads (track_id, wanted, state, size, bytes, etag, unwanted_at)
				 SELECT 100000 + i, 0, 'done', 10, 10, 'e', 0 FROM n`
			);

		it('a re-key cut short between slices is finished by the next start, which tells the user', async () => {
			await started();
			await pinned();
			await until(all('done'));
			await many(1200);
			await h.sql('1', "UPDATE dl.state SET value = x'00000000'");
			await h.stop();
			const before = (await h.requeues()).length;
			await h.closeAfterNextRequeue();
			await h.start();
			await h.idle();
			expect((await h.requeues()).slice(before)).toEqual(['requeueOnStart', 'requeueAll']);
			expect(await h.rekeyed()).toEqual([]);

			await h.start();
			await until(async () => (await h.rekeyed()).length > 0);
			await h.idle();
			expect(await h.rekeyed()).toEqual(['1']);
			// What a sweep leaves of the rows that hold nothing now, unwanted, every one is queued anew.
			const rows = Object.entries(await h.fullRows('1'));
			expect(rows.filter(([, row]) => row.state === 'done').map(([track]) => track)).toEqual(
				ALBUM_101
			);
			for (const [, row] of rows.filter(([track]) => !ALBUM_101.includes(track)))
				expect(row).toMatchObject({ state: 'queued', etag: null, bytes: 0 });
			expect(await h.keyCheck('1')).toBe(await h.deviceCheck());
		});

		it('answers a pause between the slices of a re-key within PAUSE_MS', async () => {
			await started();
			await many(6000);
			await h.sql('1', "INSERT INTO dl.state (name, value) VALUES ('key_check', x'00000000')");
			await h.stop();
			await h.slowRequeue(300);
			await h.start();

			expect(await h.pauseAfterRequeues(2)).toBeLessThan(PAUSE_MS);
			expect((await h.requeues()).filter((call) => call === 'requeueAll').length).toBeLessThan(12);
			expect(await h.rekeyed()).toEqual([]);
			worker.terminate();
			worker = spawn();
		});
	});
});
