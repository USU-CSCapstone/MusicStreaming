import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import snapshotUrl from '../../../../crates/catalog/parity/library.db?url';
import library from '../../../../crates/catalog/parity/library.json';
import { CatalogClient } from '$lib/catalog/client.svelte';
import type { Harness } from '$lib/catalog/fake-worker';
import type { FromWorker, ToWorker } from '$lib/catalog/protocol';
import { claim } from '$lib/last-known';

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
		expect(progress).toContainEqual({ active: 1, done: 0, total: 2, bytes: 0, holdsFile: false });
		expect(progress).toContainEqual({ active: 1, done: 1, total: 2, bytes: 0, holdsFile: true });
		expect(progress.at(-1)).toEqual({ active: 0, done: 2, total: 2, bytes: 0, holdsFile: true });
		// Spaced out while a file arrives, not one for each piece: what it tells of a file part
		// held comes about 250 ms after what it told before. Checked by the gap, since how many
		// it tells hangs on how long the machine takes. The engine spaces them by when it starts
		// to gather what it tells, and they are timed here once told, so two a full 250 ms apart
		// are a little closer here when the first took longer to gather: 50 ms is allowed for
		// that, where one for each piece comes a few milliseconds after the last.
		const at = await h.progressAt();
		expect(at).toHaveLength(progress.length);
		for (let i = 1; i < progress.length; i++)
			if (progress[i].bytes > 0) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(200);
		expect((await h.changedKinds()).at(-1)).toEqual(['downloads']);
		expect(await h.reported()).toEqual([]);
	});

	it('leaves a track this browser cannot play out of what progress counts, so what remains reaches none', async () => {
		await started();
		await pinned();
		await until(all('done'));
		await h.sql(
			'1',
			"UPDATE dl.downloads SET state = 'unplayable', bytes = 0 WHERE track_id = 1003"
		);
		const told = (await h.progress()).length;
		await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
		await until(async () => (await h.progress()).length > told);
		expect(await lastProgress()).toEqual({
			active: 0,
			done: 1,
			total: 1,
			bytes: 0,
			holdsFile: true
		});
	});

	it('says once, summing no library, that a device with no pin, row or art holds no file', async () => {
		await started();
		await until(async () => (await h.progress()).length > 0);
		expect(await h.progress()).toEqual([
			{ active: 0, done: 0, total: 0, bytes: 0, holdsFile: false }
		]);
		expect((await h.reads()).summaries).toBe(0);

		const { idles } = await h.reads();
		await h.setBudget(1e9);
		// The run is over once it has asked: what is left of it ends before the next call is heard.
		await until(async () => (await h.reads()).idles > idles);
		expect(await h.progress()).toHaveLength(1);
		expect((await h.reads()).summaries).toBe(0);
	});

	it('says the device holds a file though none is wanted, as one kept for the grace after a library change is held', async () => {
		await started();
		await h.sql(
			'1',
			"INSERT INTO dl.downloads (track_id, wanted, state, size, bytes, unwanted_at) VALUES (9999, 0, 'done', 9, 9, unixepoch('subsec') * 1000)"
		);
		await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
		await until(async () => (await lastProgress())?.holdsFile === true);

		expect(await lastProgress()).toMatchObject({ done: 0, total: 0, holdsFile: true });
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

		// Tried again meanwhile, rather than failed or given up. Not counted to the quarter second it
		// waits between tries: a loaded machine spaces them further, so fewer fit in the two seconds.
		expect(await h.audioRefusals()).toBeGreaterThan(1);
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

	it('deletes a library the account lost mid-file once its file is written, telling no one of the wait', async () => {
		await started();
		await h.api.holdAudio(HELD_AT);
		await h.pinAsk('1', 'album', '101');
		await until(() => h.api.audioHeld());
		await h.api.setLibraries([]);
		await h.message({ type: 'accessChanged' });
		await until(async () => (await h.lost()).length > 0);

		expect(await h.lost()).toEqual(['1']);
		await h.api.releaseAudio();
		await until(async () => (await h.opfs()).length === 0);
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
			expect((await lastProgress())?.paused).toEqual({ reason });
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

		it('a 503 whose Retry-After is a month away is not asked again at once', async () => {
			await started();
			await h.api.failAfter('/audio', 0, 503, true, { 'retry-after': String(30 * 86400) });
			await pinned();
			await pausedFor('server');
			await new Promise((resolve) => setTimeout(resolve, 600));
			expect(await h.api.asked('/audio')).toHaveLength(1);
		});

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
				const asked = async () => (await h.api.asked('/tracks/1001/audio')).length;
				const before = await asked();
				expect(await h.repair('1', '1001', '"a1001-0"', decode)).toBe('repaired');
				await until(async () => (await asked()) > before);
				await until(all('done'));
				expect(await h.hasAudio('1', '1001')).toBe(true);
			});
	});

	describe('a whole file whose audio the server replaced', () => {
		/** Album 101 downloaded, then, offline, both its rows queued again as a new audio revision does. */
		async function replaced() {
			await started();
			await pinned();
			await until(all('done'));
			await h.setOnline(false);
			await h.sql('1', "UPDATE dl.downloads SET state = 'queued'");
		}

		/** The progress the engine says once a `hello` has had it look again. */
		async function told() {
			const before = (await h.progress()).length;
			await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
			await until(async () => (await h.progress()).length > before);
			return (await lastProgress())!;
		}

		it('plays from the device offline and counts as held, and online is not offered', async () => {
			await replaced();
			expect(await h.local('1', '1001')).toEqual({ etag: '"a1001-0"' });
			// Its row is not "Not on this device".
			expect(await h.status('1', 'track', ['1001'])).toMatchObject([{ wanted: 1, done: 1 }]);
			expect(await told()).toMatchObject({ done: 0, holdsFile: true });

			// Online the copy is not offered, so the player streams the new audio. The server is out of
			// reach here, so the engine fetches nothing and the rows keep their files: the worker still
			// counts itself online, and the player passes the song over.
			await h.api.unreachable('/');
			await h.setOnline(true);
			expect(await h.local('1', '1001')).toBeNull();
			await h.setOnline(false);
			expect(await h.local('1', '1001')).toEqual({ etag: '"a1001-0"' });
		});

		it('counts no file once its rows hold no bytes', async () => {
			await replaced();
			await h.sql('1', 'UPDATE dl.downloads SET bytes = 0');
			expect(await h.local('1', '1001')).toBeNull();
			expect(await told()).toMatchObject({ holdsFile: false });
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

		/**
		 * Gives library 1 `n` more rows, held and unwanted by a library change just now, so a re-key
		 * takes several slices and the deletion pass leaves them.
		 */
		const many = (n: number) =>
			h.sql(
				'1',
				`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${n})
				 INSERT INTO dl.downloads (track_id, wanted, state, size, bytes, etag, unwanted_at)
				 SELECT 100000 + i, 0, 'done', 10, 10, 'e', unixepoch('subsec') * 1000 FROM n`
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

	describe('deleting and repairing', () => {
		/** A like of the device's own, which the server has not answered until it is told. */
		const like = { id: 'm1/0', name: 'like', args: { trackId: '1001', likedId: '9001' }, at: 1 };
		/** Album 101 downloaded. */
		async function downloaded() {
			await started();
			await pinned();
			await until(all('done'));
		}
		/** The tracks `unwantedFiles` gives rows to, the first `n`. */
		const extra = (n: number) => Array.from({ length: n }, (_, i) => String(100001 + i));
		/** Whether library 1 has no download row left. */
		const none = async () => Object.keys(await h.downloadRows('1')).length === 0;

		it('a track unpinned mid-download leaves no file', async () => {
			await started();
			await h.api.holdAudio(HELD_AT);
			await h.pinAsk('1', 'album', '101');
			await until(() => h.api.audioHeld());
			await h.unpinAsk('1', 'album', '101');
			await h.api.releaseAudio();
			await until(none);

			for (const track of ALBUM_101) expect(await h.audioFile('1', track)).toBeNull();
			expect(await h.api.audioRanges()).toHaveLength(1);
			expect(await h.reported()).toEqual([]);
		});

		it('an unpin of 1,000 done tracks deletes them in slices, each answering a pause within PAUSE_MS', async () => {
			await started();
			await h.unwantedFiles('1', 1000);
			await h.unpinAsk('1', 'album', '101');

			expect(await h.pauseAfterForgets(25)).toBeLessThan(PAUSE_MS);
			expect((await h.deletions()).forgets).toBeLessThan(1000);
			// The next owner goes on with the rest.
			const last = worker;
			worker = spawn();
			last.terminate();
			await started();
			await until(none, 30_000);
			expect(await h.audioCount('1', extra(1000))).toBe(0);
		}, 60_000);

		it('an unpin made offline frees its files at once, a write of the device’s own unanswered', async () => {
			await downloaded();
			await h.setOnline(false);
			await h.mutate('1', [like]);
			await h.unpinAsk('1', 'album', '101');
			await h.idle();

			expect(await h.downloadRows('1')).toEqual({});
			for (const track of ALBUM_101) expect(await h.audioFile('1', track)).toBeNull();
		});

		it('an unpin made while a write is unanswered frees its files across slices; once all are gone the write holds the pass again', async () => {
			await started();
			await h.mutate('1', [like]);
			await h.unwantedFiles('1', 25);
			await h.unpinAsk('1', 'album', '101');
			await h.idle();
			expect(await h.deletions()).toMatchObject({ forgets: 25 });
			expect(await h.audioCount('1', extra(25))).toBe(0);

			// A row no longer wanted without an unpin, as a playlist removal leaves it.
			await h.sql(
				'1',
				"INSERT INTO dl.downloads (track_id, wanted, state, size, bytes, etag, unwanted_at) VALUES (100100, 0, 'done', 36, 36, 'e', 0)"
			);
			await h.putAudio('1', '100100');
			await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
			await h.idle();
			expect(await h.hasAudio('1', '100100')).toBe(true);

			await h.answered('1', [like]);
			await h.idle();
			expect(await h.hasAudio('1', '100100')).toBe(false);
			expect(await h.downloadRows('1')).toEqual({});
		});

		it('deletes what is no longer wanted between two downloads, not once the queue is done', async () => {
			await started();
			await h.api.holdAudio(HELD_AT);
			await h.pinAsk('1', 'album', '101');
			await until(() => h.api.audioHeld());
			await h.unwantedFiles('1', 3);
			await h.api.releaseAudio();
			await h.idle();

			expect(await h.events()).toEqual([
				'audio closed',
				...extra(3).map((track) => `forgot ${track}`),
				'audio closed'
			]);
			expect(await h.audioCount('1', extra(3))).toBe(0);
		});

		it('a removal that fails leaves the row with its file, and a later pass finishes it', async () => {
			await downloaded();
			await h.failRemovals(true);
			try {
				await h.unpinAsk('1', 'album', '101');
				await h.idle();
			} finally {
				await h.failRemovals(false);
			}
			expect(await h.reported()).toMatchObject([{ message: 'stopped' }]);
			expect(await h.downloadRows('1')).toMatchObject({ '1001': { wanted: 0, state: 'done' } });
			expect(await h.audioFile('1', '1001')).toMatchObject({ whole: true });

			await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
			await until(none);
			for (const track of ALBUM_101) expect(await h.audioFile('1', track)).toBeNull();
		});

		it('a restart between a file’s removal and its row’s leaves the row for the next pass to finish', async () => {
			await downloaded();
			await h.closeAfterNextRemoval();
			await h.unpinAsk('1', 'album', '101');
			await h.idle();
			await h.start('1', false);
			await h.idle();
			expect(Object.keys(await h.downloadRows('1'))).toContain('1001');
			expect(await h.audioFile('1', '1001')).toBeNull();

			await h.sweep();
			await h.idle();
			expect(await h.downloadRows('1')).toEqual({});
			expect(await h.reported()).toEqual([]);
		});

		it('a write made while a file is being removed keeps the row for after its answer', async () => {
			await downloaded();
			// No longer wanted, as a playlist removal leaves them.
			await h.sql('1', 'DELETE FROM dl.pins; UPDATE dl.downloads SET wanted = 0, unwanted_at = 0');
			await h.writeAfterNextRemoval('1', [like]);
			await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
			await h.idle();
			expect(Object.keys(await h.downloadRows('1')).sort()).toEqual(ALBUM_101);
			expect(await h.audioFile('1', '1003')).toMatchObject({ whole: true });

			await h.answered('1', [like]);
			await h.idle();
			expect(await h.downloadRows('1')).toEqual({});
		});

		it('keeps the rows, and the files not yet removed, of an album pinned again during a removal', async () => {
			await downloaded();
			await h.pinAfterNextRemoval('1', 'album', '101');
			await h.unpinAsk('1', 'album', '101');
			await h.idle();

			expect(await h.downloadRows('1')).toMatchObject({
				'1001': { wanted: 1, state: 'done' },
				'1003': { wanted: 1, state: 'done' }
			});
			expect(await h.hasAudio('1', '1001')).toBe(false);
			expect(await h.audioFile('1', '1003')).toMatchObject({ whole: true });
			expect(await h.reported()).toEqual([]);
		});

		it('runs nothing and deletes nothing until the start sweep is asked for', async () => {
			await downloaded();
			// No longer wanted, as an unpin leaves them, with nothing yet run to delete them.
			await h.sql('1', 'DELETE FROM dl.pins; UPDATE dl.downloads SET wanted = 0, unwanted_at = 0');
			await h.stop();
			const told = (await h.progress()).length;
			await h.start('1', false);
			await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
			await h.idle();
			expect(await h.progress()).toHaveLength(told);
			for (const track of ALBUM_101)
				expect(await h.audioFile('1', track)).toMatchObject({ whole: true });

			await h.sweep();
			await h.idle();
			for (const track of ALBUM_101) expect(await h.audioFile('1', track)).toBeNull();
			expect(await h.downloadRows('1')).toEqual({});
		});

		it('queues again at start a row held whole whose file was deleted from outside, and fetches it; a short one is left to the player', async () => {
			await downloaded();
			await h.cutAudioFile('1', '1001');
			await h.cutAudioFile('1', '1003', HELD_AT);
			const asked = (await h.api.audioRanges()).length;
			await h.stop();
			await h.start();
			await until(async () => (await h.api.audioRanges()).length === asked + 1);
			await until(all('done'));
			await h.idle();

			expect((await h.api.audioRanges()).slice(asked)).toEqual([{ track: '1001', range: '' }]);
			expect(await h.audioFile('1', '1001')).toMatchObject({ whole: true });
			expect(await h.audioFile('1', '1003')).toMatchObject({ held: HELD_AT });
			expect(await h.reported()).toEqual([]);
		});

		it('queues again at start a row whose repair stopped after its file went, and fetches it', async () => {
			await downloaded();
			await h.stopBeforeNextRepair();
			await expect(h.repair('1', '1001', '"a1001-0"', false)).rejects.toThrow('stopped');
			expect(await h.downloadRows('1')).toMatchObject({ '1001': { state: 'done' } });
			expect(await h.hasAudio('1', '1001')).toBe(false);
			const asked = (await h.api.audioRanges()).length;
			await h.stop();
			await h.start();
			await until(async () => (await h.api.audioRanges()).length === asked + 1);
			await until(all('done'));

			expect((await h.api.audioRanges()).slice(asked)).toEqual([{ track: '1001', range: '' }]);
			expect(await h.audioFile('1', '1001')).toMatchObject({ whole: true });
		});

		it('at a start against a sidecar that opened intact, deletes only the files with no row', async () => {
			await downloaded();
			await h.putAudio('1', '1002');
			// Not held whole: its bytes stay for the download to go on from.
			await h.sql(
				'1',
				"INSERT INTO dl.downloads (track_id, wanted, state, bytes, unwanted_at) VALUES (1004, 0, 'queued', 36, unixepoch('subsec') * 1000)"
			);
			await h.putAudio('1', '1004');
			const asked = (await h.api.audioRanges()).length;
			await h.stop();
			await h.start();
			await h.idle();

			expect(await h.api.audioRanges()).toHaveLength(asked);
			expect(await h.hasAudio('1', '1002')).toBe(false);
			expect(await h.hasAudio('1', '1004')).toBe(true);
			for (const track of ALBUM_101)
				expect(await h.audioFile('1', track)).toMatchObject({ whole: true });
			expect(await h.downloadsLost()).toEqual([]);
			expect(await h.reported()).toEqual([]);
		});

		it('says it started before the start repair lists any file', async () => {
			await downloaded();
			await h.stop();
			const before = (await h.listed()).length;
			await h.start();
			await h.idle();

			const since = (await h.listed()).slice(before);
			expect(since[0]).toBe('started');
			expect(since).toContain('listed 1');
		});

		it('answers a pause within PAUSE_MS while a listing of its files does not answer, and writes nothing after', async () => {
			await downloaded();
			await h.cutAudioFile('1', '1001');
			await h.putAudio('1', '1002');
			await h.stop();
			await h.holdListings();
			await h.start();
			await until(async () =>
				(await h.listed()).some((entry) => /^listed [\da-f]{2}$/.test(entry))
			);

			expect(await h.timedPause()).toBeLessThan(PAUSE_MS);
			await h.releaseListings();
			await new Promise((resolve) => setTimeout(resolve, 100));
			// The next owner reads the rows, its engine not run.
			const last = worker;
			worker = spawn();
			last.terminate();
			await serve(h);
			await h.start('1', false);
			expect(await h.downloadRows('1')).toMatchObject({ '1001': { state: 'done' } });
			expect(await h.hasAudio('1', '1002')).toBe(true);
		});

		describe('while the owner checks what it holds at a start (D68)', () => {
			/**
			 * Starts the owner offline, so its queue says it paused, then back online with the start
			 * repair's listing held, and waits until it says it is checking.
			 */
			async function checking() {
				await h.setOnline(false);
				await h.start();
				await h.idle();
				expect((await lastProgress())?.paused).toEqual({ reason: 'offline' });
				await h.holdListings();
				await h.setOnline(true);
				await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
				await until(async () => !!(await lastProgress())?.checking);
				expect(await lastProgress()).toEqual({
					active: 0,
					done: 2,
					total: 2,
					bytes: 0,
					holdsFile: true,
					checking: true
				});
			}

			it('says so with no pause, through the art recompute, and stops once the queue fetches', async () => {
				await downloaded();
				await h.cutAudioFile('1', '1001');
				const asked = (await h.api.audioRanges()).length;
				const told = (await h.progress()).length;
				const recomputed = (await h.checkingAtRecomputes()).length;
				await checking();

				await h.releaseListings();
				await until(async () => (await h.api.audioRanges()).length === asked + 1);
				await until(all('done'));
				await h.idle();
				const since = (await h.progress()).slice(told);
				// Said once, at once, and over before the file the repair queued began.
				expect(since.filter((progress) => progress.checking)).toHaveLength(1);
				const begun = since.findIndex((progress) => progress.active === 1);
				expect(begun).toBeGreaterThan(since.findIndex((progress) => progress.checking));
				expect(since.slice(begun).some((progress) => progress.checking)).toBe(false);
				expect((await h.checkingAtRecomputes()).slice(recomputed)).toEqual([true]);
				expect(await lastProgress()).toEqual({
					active: 0,
					done: 2,
					total: 2,
					bytes: 0,
					holdsFile: true
				});
			});

			it('stops once the queue finds nothing to do', async () => {
				await downloaded();
				const asked = (await h.api.audioRanges()).length;
				const recomputed = (await h.checkingAtRecomputes()).length;
				await checking();

				await h.releaseListings();
				await until(async () => !(await lastProgress())?.checking);
				await h.idle();
				expect(await h.api.audioRanges()).toHaveLength(asked);
				expect((await h.checkingAtRecomputes()).slice(recomputed)).toEqual([true]);
				expect(await lastProgress()).toEqual({
					active: 0,
					done: 2,
					total: 2,
					bytes: 0,
					holdsFile: true
				});
			});

			it('stops once the library it checks is lost', async () => {
				await downloaded();
				await checking();
				await h.api.setLibraries([]);
				await h.message({ type: 'accessChanged' });
				await until(async () => (await h.lost()).length > 0);

				await h.releaseListings();
				await until(async () => !(await lastProgress())?.checking);
				expect(await lastProgress()).toEqual({
					active: 0,
					done: 0,
					total: 0,
					bytes: 0,
					holdsFile: false
				});
			});

			it('stops when the start repair fails', async () => {
				await downloaded();
				await h.cutAudioFile('1', '1001');
				await h.stopBeforeNextRepair();
				await checking();

				await h.releaseListings();
				await until(async () => (await h.reported()).length > 0);
				await h.idle();
				expect((await lastProgress())?.checking).toBeUndefined();
			});

			it('stops when the sidecar it checks is found damaged and replaced', async () => {
				await downloaded();
				await checking();
				await h.damageSidecar('1');

				await h.releaseListings();
				await until(async () => (await h.downloadsLost()).length > 0);
				await h.idle();
				expect((await lastProgress())?.checking).toBeUndefined();
			});

			it('is not said by an owner holding no download', async () => {
				await started();
				await h.stop();
				await h.start();
				await h.idle();
				expect((await h.progress()).some((progress) => progress.checking)).toBe(false);
			});
		});

		it('deletes the audio directory beside a sidecar just created, and tells the user once', async () => {
			await downloaded();
			await h.putAudio('1', '1002');
			await h.stop();
			await h.remove('dl-1-1.db');
			await h.remove('dl-1-1.db-journal');
			await h.start();
			await h.idle();

			expect(await h.downloadsLost()).toEqual(['1']);
			for (const track of [...ALBUM_101, '1002']) expect(await h.hasAudio('1', track)).toBe(false);
			expect(await h.pins('1')).toEqual({});

			// The next start finds the sidecar it made, intact, and tells no one.
			await h.stop();
			await h.start();
			await h.idle();
			expect(await h.downloadsLost()).toEqual(['1']);
			expect(await h.reported()).toEqual([]);
		});

		it('deletes the audio directory beside a sidecar just created after a stop before the first run', async () => {
			await downloaded();
			await h.putAudio('1', '1002');
			await h.stop();
			await h.remove('dl-1-1.db');
			await h.remove('dl-1-1.db-journal');
			// Stopped before the start sweep, as a hand-over does.
			await h.start('1', false);
			await h.idle();
			await h.stop();
			await h.start();
			await h.idle();

			expect(await h.downloadsLost()).toEqual(['1']);
			for (const track of [...ALBUM_101, '1002']) expect(await h.hasAudio('1', track)).toBe(false);
			expect(await h.pins('1')).toEqual({});
		});

		it('a stop after the directory went and before the mark is lifted is finished by the next run, which keeps what is fetched after', async () => {
			await downloaded();
			await h.stop();
			await h.remove('dl-1-1.db');
			await h.remove('dl-1-1.db-journal');
			await h.closeAfterNextRemoval();
			await h.start();
			await h.idle();
			for (const track of ALBUM_101) expect(await h.hasAudio('1', track)).toBe(false);

			await h.start();
			await pinned();
			await until(all('done'));
			await h.stop();
			await h.start();
			await h.idle();
			for (const track of ALBUM_101)
				expect(await h.audioFile('1', track)).toMatchObject({ whole: true });
			expect((await h.downloadsLost()).length).toBeLessThanOrEqual(1);
			expect(await h.reported()).toEqual([]);
		});

		it('keeps the mark when the directory could not be removed, so the next run removes it', async () => {
			await downloaded();
			await h.stop();
			await h.remove('dl-1-1.db');
			await h.remove('dl-1-1.db-journal');
			await h.failRemovals(true);
			try {
				await h.start();
				await h.idle();
			} finally {
				await h.failRemovals(false);
			}
			for (const track of ALBUM_101) expect(await h.hasAudio('1', track)).toBe(true);

			await h.stop();
			await h.start();
			await h.idle();
			for (const track of ALBUM_101) expect(await h.hasAudio('1', track)).toBe(false);
			expect(await h.downloadsLost()).toEqual(['1']);
		});

		it('keeps the files a run fetches for a sidecar replaced while it was under way', async () => {
			await started();
			await h.api.holdAudio(HELD_AT);
			await h.pinAsk('1', 'album', '101');
			await until(() => h.api.audioHeld());
			await h.damageSidecar('1');
			await expect(h.query('1', 'listTracks', {})).rejects.toThrow(/malformed/);
			await until(async () => Object.keys(await h.pins('1')).length === 0);
			await h.pinAsk('1', 'album', '101');
			await h.api.releaseAudio();
			await h.idle();

			await until(all('done'));
			for (const track of ALBUM_101)
				expect(await h.audioFile('1', track)).toMatchObject({ whole: true });
			expect(await h.downloadsLost()).toEqual(['1']);
			// The run under way fetches nothing more for the replaced sidecar: the next one does.
			expect((await h.api.audioRanges()).map(({ track }) => track)).toEqual([
				'1001',
				'1001',
				'1003'
			]);
		});

		it('deletes the audio directory beside a sidecar made with a library downloaded again', async () => {
			await downloaded();
			await h.stop();
			for (const file of await h.files()) if (file.includes('-1')) await h.remove(file);
			await h.start();
			await h.idle();

			expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(2);
			expect(await h.downloadsLost()).toEqual(['1']);
			for (const track of ALBUM_101) expect(await h.hasAudio('1', track)).toBe(false);
			expect(await h.reported()).toEqual([]);
		});
	});
});

describe('the lyrics and waveforms the engine fetches', () => {
	const LINE = 'Never gonna give you up';
	const LYRICS = { kind: 'synced', lines: [{ startMs: 0, text: LINE }], plain: null };
	const NEW_LYRICS = { kind: 'plain', lines: null, plain: 'Another song entirely' };
	const WAVEFORM = { pointCount: 4, data: 'AAECAw==' };
	const NONE = { kind: 'none', lines: null, plain: null };
	const hello = { type: 'hello', deviceId: '1', serverTime: '' };

	/** The IDs each extras request named, in order. */
	const asked = async () =>
		(await h.api.asked('/track-extras')).map((path) => path.split('ids=')[1].split(','));

	/** Gives the server extras for album 101's tracks at revision `rev`. */
	async function served(rev = 0, lyrics: object = LYRICS, waveform: object | null = WAVEFORM) {
		for (const track of ALBUM_101) await h.api.setExtras(track, rev, lyrics, waveform);
	}

	/** The golden track `id` as the library feed upserts it at `position`, with `patch` over its row. */
	function trackChange(position: number, id: string, patch: Record<string, unknown>) {
		const golden = library.find((rows) => rows.kind === 'track' && rows.id === id)!;
		const rows = structuredClone(golden.tables) as unknown as Record<
			string,
			Record<string, unknown>[]
		>;
		rows.tracks[0] = { ...rows.tracks[0], ...patch };
		return { position, op: 'upsert', kind: 'track', id, rows };
	}

	/** Has the device catch up to the feed's `changes`, ending at `position`. */
	async function caughtUp(
		position: number,
		changes: { position: number; [key: string]: unknown }[]
	) {
		await h.api.setFeed('1', changes as never, position);
		await h.api.setPosition('1', position);
		await h.message({ type: 'libraryChanged', libraryId: '1', position });
		await h.idle();
	}

	it('are fetched for a pinned album in one request and kept sealed, to be read opened', async () => {
		await started();
		await served();
		await pinned();
		await until(all('done'));
		await until(async () => (await h.extras('1', '1001')) !== null);

		expect(await asked()).toEqual([ALBUM_101]);
		expect(await h.extras('1', '1001')).toEqual({ lyrics: LYRICS, waveform: WAVEFORM });
		expect(await h.extrasRevs('1')).toEqual({ 1001: 0, 1003: 0 });
		// Sealed: the stored bodies do not hold a line of the lyrics, and the read gives it back.
		const stored = (await h.storedExtras('1', '1001'))!;
		const bytes = Uint8Array.from(stored.lyrics.match(/../g)!, (hex) => parseInt(hex, 16));
		expect(new TextDecoder('latin1').decode(bytes)).not.toContain(LINE);
		expect(JSON.stringify((await h.extras('1', '1001'))!.lyrics)).toContain(LINE);
	});

	it('are stored empty for a track the server leaves out, and for a track with none', async () => {
		await started();
		await h.api.setExtras('1001', 2, NONE, null);
		await h.sql('1', 'UPDATE main.tracks SET extras_rev = 3 WHERE id = 1003');
		await pinned();
		await until(all('done'));
		await until(async () => (await h.extras('1', '1003')) !== null);

		expect(await h.extras('1', '1001')).toEqual({ lyrics: NONE, waveform: null });
		expect(await h.storedExtras('1', '1001')).toEqual({ lyrics: '', waveform: '' });
		expect(await h.extras('1', '1003')).toEqual({ lyrics: NONE, waveform: null });
		expect(await h.extrasRevs('1')).toEqual({ 1001: 2, 1003: 3 });
		expect(await asked()).toHaveLength(1);
	});

	/** Album 101 with `n` more tracks, caught up, so that a pin of it wants `n + 2`. */
	async function grown(n: number) {
		const golden = library.find((rows) => rows.kind === 'track' && rows.id === '1001')!;
		// A catch-up this large is fetched as the library's changes only where the library is large.
		const counts = {
			position: 11,
			op: 'upsert',
			kind: 'library',
			id: '1',
			rows: { libraries: [{ id: '1', track_count: 10_000, album_count: 0, artist_count: 0 }] }
		};
		await caughtUp(11, [counts]);
		const tracks = Array.from({ length: n }, (_, i) => {
			const id = String(5001 + i);
			const rows = structuredClone(golden.tables) as unknown as Record<
				string,
				Record<string, unknown>[]
			>;
			for (const row of Object.values(rows).flat()) if ('track_id' in row) row.track_id = id;
			rows.tracks[0] = { ...rows.tracks[0], id, album_id: '101' };
			return { position: 12 + i, op: 'upsert', kind: 'track', id, rows } as const;
		});
		await caughtUp(11 + n, [counts, ...tracks]);
	}

	it('are fetched for an album of twelve tracks in one request', async () => {
		await started();
		await grown(10);
		await pinned();
		await until(async () => Object.keys(await h.extrasRevs('1')).length === 12);
		await until(async () => !Object.values(await h.extrasRevs('1')).includes(null));
		expect(Object.keys(await h.extrasRevs('1'))).toHaveLength(12);
		expect((await asked()).map((ids) => ids.length)).toEqual([12]);
	});

	it('are fetched for a pin of 250 tracks in three requests', async () => {
		await started();
		await grown(248);
		await pinned();
		await until(async () => Object.keys(await h.extrasRevs('1')).length === 250, 20_000);
		await until(async () => !Object.values(await h.extrasRevs('1')).includes(null), 20_000);
		expect(Object.keys(await h.extrasRevs('1'))).toHaveLength(250);
		expect((await asked()).map((ids) => ids.length)).toEqual([100, 100, 50]);
	}, 40_000);

	it('make no request with every body held, and none for a change that left them as they were', async () => {
		await started();
		await served();
		await pinned();
		await until(all('done'));
		await until(async () => (await asked()).length === 1);
		await until(async () => !Object.values(await h.extrasRevs('1')).includes(null));

		await h.message(hello);
		await h.idle();
		// A catch-up that changed only a title.
		await caughtUp(11, [trackChange(11, '1001', { title: 'Renamed' })]);
		await h.message(hello);
		await h.idle();
		expect(await asked()).toHaveLength(1);
	});

	it('are fetched again for lyrics changed on the server, once the catch-up lands', async () => {
		await started();
		await served();
		await pinned();
		await until(async () => (await h.extrasRevs('1'))[1001] === 0);

		await served(1, NEW_LYRICS);
		await caughtUp(11, [trackChange(11, '1001', { extras_rev: 1 })]);
		await until(async () => (await h.extrasRevs('1'))[1001] === 1);
		expect((await h.extras('1', '1001'))!.lyrics).toEqual(NEW_LYRICS);
		expect(await asked()).toEqual([ALBUM_101, ['1001']]);
	});

	it('are fetched again for a track whose newer revision a snapshot swapped in brings', async () => {
		await started();
		await served();
		await pinned();
		await until(async () => (await h.extrasRevs('1'))[1001] === 0);

		await h.api.setExtras('1001', 1, NEW_LYRICS, null);
		await h.snapshotWith(
			'1',
			`UPDATE main.tracks SET extras_rev = 1 WHERE id = 1001;
			 DELETE FROM main.feed_cursors WHERE feed <> 'library'; UPDATE main.feed_cursors SET epoch = NULL`
		);
		// A server restored from a backup knows no run of the device's: the new snapshot is swapped in.
		await h.api.restart('2', true);
		await h.api.setFeed('1', [], 10);
		await h.message({ type: 'libraryChanged', libraryId: '1', position: 11 });
		await until(async () => (await h.extrasRevs('1'))[1001] === 1);
		expect((await h.extras('1', '1001'))!.lyrics).toEqual(NEW_LYRICS);
		expect((await h.extrasRevs('1'))[1003]).toBe(0);
		expect(await asked()).toEqual([ALBUM_101, ['1001']]);
	});

	it('give a track analyzed after its download its waveform', async () => {
		await started();
		await served(0, LYRICS, null);
		await pinned();
		await until(async () => (await h.extrasRevs('1'))[1001] === 0);
		expect((await h.extras('1', '1001'))!.waveform).toBeNull();

		await h.api.setExtras('1001', 1, LYRICS, WAVEFORM);
		await caughtUp(11, [trackChange(11, '1001', { extras_rev: 1 })]);
		await until(async () => (await h.extrasRevs('1'))[1001] === 1);
		expect((await h.extras('1', '1001'))!.waveform).toEqual(WAVEFORM);
	});

	it('answered ahead of the catalog are kept, and not asked for before or after the catch-up', async () => {
		await started();
		await served(5);
		await pinned();
		await until(async () => (await h.extrasRevs('1'))[1001] === 5);
		await h.message(hello);
		await h.idle();
		await caughtUp(11, [trackChange(11, '1001', { extras_rev: 5 })]);
		await h.message(hello);
		await h.idle();
		expect(await asked()).toEqual([ALBUM_101]);
		expect(await h.extrasRevs('1')).toEqual({ 1001: 5, 1003: 5 });
	});

	it('set the key check value before the first body is sealed, with no file yet', async () => {
		await started();
		await served();
		await h.api.hold('/track-extras');
		await h.pinAsk('1', 'album', '101');
		await until(() => h.api.holding());
		expect(await h.api.audioRanges()).toEqual([]);
		expect(await h.keyCheck('1')).toBe(await h.deviceCheck());
		await h.api.release();
		await until(all('done'));
	});

	it('that fail leave the rows as they were, are asked for again after a pause and hold the audio up not at all', async () => {
		await started();
		await served();
		await h.api.failAfter('/track-extras', 0, 503, true, { 'retry-after': '1' });
		await pinned();
		await until(all('done'));
		expect(await h.extrasRevs('1')).toEqual({ 1001: null, 1003: null });
		expect(await h.storedExtras('1', '1001')).toBeNull();
		expect(await asked()).toHaveLength(1);

		await h.api.healed();
		await until(async () => (await h.extrasRevs('1'))[1001] === 0, 4000);
		expect((await h.extras('1', '1001'))!.lyrics).toEqual(LYRICS);
		expect(await asked()).toHaveLength(2);
	});

	it('are not stored for a row unpinned meanwhile, and keep a row the catalog moved past asking', async () => {
		await started();
		await served();
		await h.pinAsk('1', 'track', '1001');
		await h.pinAsk('1', 'track', '1003');
		await h.idle();
		// From here: the two pins were asked for in one request or in two, as they came.
		const before = (await asked()).length;
		await h.api.hold('/track-extras');
		await h.sql('1', 'UPDATE dl.downloads SET extras_rev = NULL');
		await h.message(hello);
		await until(() => h.api.holding());
		await h.unpinAsk('1', 'track', '1001');
		await h.sql('1', 'UPDATE main.tracks SET extras_rev = 9 WHERE id = 1003');
		await h.api.release();
		await h.idle();
		await until(async () => (await h.storedExtras('1', '1003')) !== null);

		expect(await h.extras('1', '1001')).toBeNull();
		expect(await h.extrasRevs('1')).not.toHaveProperty('1001', 0);
		expect((await h.extrasRevs('1'))[1003]).toBeNull();
		// The held request and at most one more: the backoff stops the loop asking for 1003 at once.
		const since = (await asked()).length - before;
		expect(since).toBeGreaterThanOrEqual(1);
		expect(since).toBeLessThanOrEqual(2);
	});

	it('are all fetched past a hundred from one trigger, with no audio due', async () => {
		await started();
		await grown(448);
		await pinned();
		await until(all('done'), 20_000);
		await until(async () => !Object.values(await h.extrasRevs('1')).includes(null), 20_000);
		await h.sql('1', 'UPDATE dl.downloads SET extras_rev = NULL');
		await h.message(hello);
		await h.idle();
		await until(async () => !Object.values(await h.extrasRevs('1')).includes(null), 5000);
		expect(Object.keys(await h.extrasRevs('1'))).toHaveLength(450);
	}, 60_000);

	it('are read back by the batch-6 lyrics page, with none left out', async () => {
		await started();
		await h.api.setExtras('1001', 0, LYRICS, WAVEFORM);
		await h.api.setExtras('1003', 0, NEW_LYRICS, null);
		await pinned();
		await until(async () => (await h.extrasRevs('1'))[1003] === 0);
		// Two bodies, so a page whose offsets did not move would read the first twice.
		expect(await h.heldLyrics('1', '0', 10)).toEqual([
			{ track: '1001', lyrics: LYRICS },
			{ track: '1003', lyrics: NEW_LYRICS }
		]);
		expect(await h.heldLyrics('1', '1001', 10)).toEqual([{ track: '1003', lyrics: NEW_LYRICS }]);
	});

	it('known to be behind are not read online, so the page asks the server, and are read offline', async () => {
		await started();
		await served();
		await h.api.setExtras('1003', 0, NONE, null);
		await pinned();
		await until(async () => !Object.values(await h.extrasRevs('1')).includes(null));
		expect(await h.extras('1', '1003')).toEqual({ lyrics: NONE, waveform: null });

		// The catalog moved ahead of both, as a reconcile records it, and nothing is fetched yet.
		await h.sql('1', 'UPDATE dl.downloads SET extras_rev = NULL');
		expect(await h.extras('1', '1001')).toBeNull();
		expect(await h.extras('1', '1003')).toBeNull();
		await h.setOnline(false);
		expect(await h.extras('1', '1001')).toEqual({ lyrics: LYRICS, waveform: WAVEFORM });
		expect(await h.extras('1', '1003')).toEqual({ lyrics: NONE, waveform: null });
	});

	it('read nothing from the sidecar once the key is gone', async () => {
		await started();
		await served();
		await pinned();
		await until(async () => (await h.extras('1', '1001')) !== null);
		await h.forgetKey();
		expect(await h.extras('1', '1001')).toBeNull();
	});
});

describe('the artwork the engine fetches', () => {
	/** A like of the device's own, which the server has not answered until it is told. */
	const like = { id: 'm1/0', name: 'like', args: { trackId: '1001', likedId: '9001' }, at: 1 };
	/** Album 101's art: its artist 10's image 40, and the image 41 the tests give the album. */
	const ART = ['40', '41'];

	/** The image requests made, each as `key?size=n`, in order. */
	const images = async () =>
		(await h.api.asked('/images/')).map((path) => path.split('/images/')[1]);
	/** Whether library 1 has art rows and holds every one. */
	const artHeld = async () => {
		const rows = Object.values(await h.artRows('1'));
		return rows.length > 0 && rows.every((row) => row.done === 1);
	};

	/** Starts the sync with album 101 given the image 41, and has the server hold its requests. */
	async function startedWithArt() {
		await started();
		await h.sql('1', 'UPDATE albums SET image_id = 41 WHERE id = 101');
	}

	/** Album 101 downloaded with its art. */
	async function downloaded() {
		await startedWithArt();
		await pinned();
		await until(all('done'));
		await until(artHeld);
		await h.idle();
	}

	it('fetches the art of a downloaded album once at each size, sealed, its bytes in the summary', async () => {
		await downloaded();

		expect((await images()).sort()).toEqual([
			'40?size=1024',
			'40?size=256',
			'41?size=1024',
			'41?size=256'
		]);
		const check = await h.deviceCheck();
		const rows = await h.artRows('1');
		let bytes = 0;
		for (const key of ART) {
			let held = 0;
			for (const size of [256, 1024]) {
				const file = (await h.artFile('1', key, size))!;
				expect(file).toMatchObject({ check, type: 'image/jpeg', holdsPlain: false, whole: true });
				held += file.length;
			}
			expect(rows[key]).toEqual({ wanted: 1, done: 1, bytes: held });
			bytes += held;
		}
		expect((await h.summary('1')).art).toEqual({ items: 2, bytes });
		expect(await h.reported()).toEqual([]);
	});

	it('answers a held image from the rendition meant for the size, and never without the key or under another', async () => {
		await downloaded();

		for (const [size, rendition] of [
			[48, 256],
			[256, 256],
			[600, 1024],
			[1536, 1024]
		]) {
			expect(await h.heldArt('1', '41', size)).toEqual({
				answer: { rendition, type: 'image/jpeg' },
				reads: 1
			});
		}
		// Nothing held: no key is read.
		expect(await h.heldArt('1', '99', 256)).toEqual({ answer: null, reads: 0 });
		expect(await h.heldArt('2', '41', 256)).toEqual({ answer: null, reads: 0 });

		await h.keepKey(btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => 99 - i))));
		expect(await h.heldArt('1', '41', 256)).toEqual({ answer: null, reads: 1 });
		await h.forgetKey();
		expect(await h.heldArt('1', '41', 256)).toEqual({ answer: null, reads: 1 });
	});

	it('fetches a pinned playlist’s mosaic', async () => {
		await started();
		await h.sql('1', "UPDATE playlists SET image_key = 'm40-41-42-43' WHERE id = 502");
		await h.pinAsk('1', 'playlist', '502');
		await h.idle();
		await until(async () => (await h.artRows('1'))['m40-41-42-43']?.done === 1);

		expect(await images()).toContain('m40-41-42-43?size=256');
		expect((await h.heldArt('1', 'm40-41-42-43', 200)).answer).toEqual({
			rendition: 256,
			type: 'image/jpeg'
		});
	});

	it('deletes both files of the art an unpin leaves unwanted, waiting for the gate as the audio does not', async () => {
		await downloaded();
		await h.mutate('1', [like]);
		await h.unpinAsk('1', 'album', '101');
		await h.idle();

		// An unpin frees the audio at once; the art waits for the write to be answered.
		for (const track of ALBUM_101) expect(await h.audioFile('1', track)).toBeNull();
		expect(Object.keys(await h.artRows('1')).sort()).toEqual(ART);
		expect(await h.artFile('1', '41', 256)).not.toBeNull();

		await h.answered('1', [like]);
		await h.idle();
		for (const key of ART)
			for (const size of [256, 1024]) expect(await h.artFile('1', key, size)).toBeNull();
		expect(await h.artRows('1')).toEqual({});
		expect((await h.summary('1')).art).toEqual({ items: 0, bytes: 0 });
	});

	it('frees 1,000 images an unpin leaves unwanted, forgetting a slice of their rows at a time', async () => {
		await downloaded();
		await h.unwantedArt('1', 1000);
		await h.unpinAsk('1', 'album', '101');
		await until(async () => Object.keys(await h.artRows('1')).length === 0, 60_000);

		expect((await h.deletions()).artForgets).toBeLessThan(200);
		for (const key of ['200001', '201000', ...ART])
			for (const size of [256, 1024]) expect(await h.artFile('1', key, size)).toBeNull();
		expect((await h.summary('1')).art).toEqual({ items: 0, bytes: 0 });
	}, 90_000);

	it('a hide deletes the track’s audio and starts no art recompute; an unpin still does, and frees the images', async () => {
		await downloaded();
		const hide = { id: 'm2/0', name: 'hide', args: { trackId: '1003' }, at: 1 };
		const recomputes = await h.artRecomputes();
		await h.mutate('1', [hide]);
		await h.answered('1', [hide]);
		await h.idle();
		expect(await h.audioFile('1', '1003')).toBeNull();
		expect(Object.keys(await h.downloadRows('1'))).toEqual(['1001']);
		expect(await h.artRecomputes()).toBe(recomputes);

		await h.unpinAsk('1', 'album', '101');
		await h.idle();
		expect(await h.artRecomputes()).toBe(recomputes + 1);
		expect(await h.artRows('1')).toEqual({});
		for (const key of ART) expect(await h.artFile('1', key, 256)).toBeNull();
	});

	it('works the art out again after a deletion while the device is full', async () => {
		await startedWithArt();
		await h.pinAsk('1', 'track', '1001');
		await h.idle();
		await until(async () => (await h.artRows('1'))['41']?.done === 1);
		await h.fillAudio(true);
		await h.pinAsk('1', 'track', '1003');
		await h.idle();
		expect((await lastProgress())?.paused?.reason).toBe('device');
		const recomputes = await h.artRecomputes();

		// A row no longer wanted without an unpin, as a playlist removal leaves it.
		await h.unwantedFiles('1', 1);
		await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
		await h.idle();
		expect(await h.hasAudio('1', '100001')).toBe(false);
		expect(await h.artRecomputes()).toBe(recomputes + 1);
	});

	it('keeps the art another pin still wants', async () => {
		await downloaded();
		await h.pinAsk('1', 'artist', '10');
		await h.idle();
		await h.unpinAsk('1', 'album', '101');
		await h.idle();

		// Artist 10 credits album 101's tracks, so its pin wants them, and their art, still.
		expect(Object.keys(await h.artRows('1')).sort()).toEqual(ART);
		for (const key of ART) expect(await h.artFile('1', key, 1024)).not.toBeNull();
	});

	it('keeps no file and no bytes of an image un-wanted while its fetch is out', async () => {
		await startedWithArt();
		await h.api.hold('/images/41');
		await h.pinAsk('1', 'album', '101');
		await until(() => h.api.holding());
		// The album loses its image, and a recompute its art, while the request is out.
		await h.sql(
			'1',
			"UPDATE albums SET image_id = NULL WHERE id = 101; UPDATE dl.art SET wanted = 0 WHERE image_key = '41'"
		);
		// An unanswered write holds the deletion pass, which would otherwise remove the row.
		await h.mutate('1', [like]);
		await h.api.release();
		await until(all('done'));
		await h.idle();

		expect(await images()).toContain('41?size=1024');
		expect((await h.artRows('1'))['41']).toEqual({ wanted: 0, done: 0, bytes: 0 });
		for (const size of [256, 1024]) expect(await h.artFile('1', '41', size)).toBeNull();
		expect((await h.artRows('1'))['40']).toMatchObject({ done: 1 });
	});

	it('asks for an image the server does not have once, not before every file', async () => {
		await startedWithArt();
		await h.api.failAfter('/images/41', 0, 404);
		await pinned();
		await until(all('done'));
		await h.idle();

		expect(await h.api.asked('/images/41')).toHaveLength(1);
		expect((await h.artRows('1'))['41']).toEqual({ wanted: 1, done: 0, bytes: 0 });
		expect(await h.artFile('1', '41', 256)).toBeNull();
		expect(await artHeld()).toBe(false);
		expect((await h.artRows('1'))['40']).toMatchObject({ done: 1 });
	});

	it('asks again for an image the server does not have only after an hour', async () => {
		await startedWithArt();
		await h.api.failAfter('/images/41', 0, 404);
		await pinned();
		await until(all('done'));
		await h.idle();

		await h.setClock(31_000);
		await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
		await h.idle();
		expect(await h.api.asked('/images/41')).toHaveLength(1);

		await h.setClock(61 * 60 * 1000);
		await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
		await h.idle();
		expect(await h.api.asked('/images/41')).toHaveLength(2);
	});

	it('does not ask again for an image the server does not have when a recompute’s scan reaches it', async () => {
		await startedWithArt();
		await h.api.failAfter('/images/41', 0, 404);
		await pinned();
		await until(all('done'));
		await h.idle();

		// A file an unpin deletes makes the art stale; its recompute scans every wanted key again.
		const recomputes = await h.artRecomputes();
		await h.unwantedFiles('1', 1);
		await h.unpinAsk('1', 'artist', '10');
		await h.idle();
		expect(await h.artRecomputes()).toBe(recomputes + 1);
		expect(Object.keys(await h.downloadRows('1')).sort()).toEqual(ALBUM_101);
		expect(await h.api.asked('/images/41')).toHaveLength(1);
		expect((await h.artRows('1'))['41']).toEqual({ wanted: 1, done: 0, bytes: 0 });
	});

	it('backs off all of a library’s art after a failed image, for the Retry-After of a 5xx', async () => {
		await startedWithArt();
		await h.api.failAfter('/images/', 0, 503, true, { 'retry-after': '120' });
		await pinned();
		await until(all('done'));
		await h.idle();
		expect(await images()).toHaveLength(1);

		await h.setClock(60_000);
		await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
		await h.idle();
		expect(await images()).toHaveLength(1);

		await h.api.healed();
		await h.setClock(121_000);
		await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
		await until(artHeld);
	});

	it('does not run back to back when an image’s hour ends while the library’s art is backed off', async () => {
		await startedWithArt();
		await h.sql('1', 'UPDATE tracks SET image_id = 43 WHERE id = 1003');
		await h.api.failAfter('/images/41', 0, 404);
		await h.pinAsk('1', 'track', '1001');
		await until(all('done'));
		await h.idle();
		expect(await h.api.asked('/images/41')).toHaveLength(1);
		// A second image fails as a busy server's does, and backs the library's art off for two hours.
		await h.api.failAfter('/images/43', 0, 503, true, { 'retry-after': '7200' });
		await h.pinAsk('1', 'track', '1003');
		await until(all('done'));
		await h.idle();
		expect(await h.api.asked('/images/43')).toHaveLength(1);

		// The first image's hour is over, but no pass asks for it before the backoff ends.
		await h.setClock(61 * 60 * 1000);
		await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
		await h.idle();
		await new Promise((resolve) => setTimeout(resolve, 500));
		const told = (await h.progress()).length;
		await new Promise((resolve) => setTimeout(resolve, 1000));
		expect((await h.progress()).length).toBe(told);
		expect(await h.api.asked('/images/41')).toHaveLength(1);
	});

	it('fetches the art of a file downloaded after the start’s recompute', async () => {
		await startedWithArt();
		await h.sql('1', 'UPDATE tracks SET image_id = 43 WHERE id = 1003');
		await h.pinAsk('1', 'track', '1001');
		await h.idle();
		await until(async () => (await h.artRows('1'))['41']?.done === 1);
		await h.pinAsk('1', 'track', '1003');
		await until(all('done'));
		await until(async () => (await h.artRows('1'))['43']?.done === 1);
		expect(await h.artFile('1', '43', 256)).toMatchObject({ whole: true });
	});

	it('fetches the mosaic of a playlist pinned when its tracks are already held', async () => {
		await downloaded();
		await h.sql('1', "UPDATE playlists SET image_key = 'm40-41-42-43' WHERE id = 502");
		await h.pinAsk('1', 'playlist', '502');
		await h.idle();
		await until(async () => (await h.artRows('1'))['m40-41-42-43']?.done === 1);
		expect(await images()).toContain('m40-41-42-43?size=1024');
	});

	it('fetches an image whose fetch the network cut once the queue goes on', async () => {
		await startedWithArt();
		await h.sql('1', 'UPDATE tracks SET image_id = 43 WHERE id = 1003');
		await h.pinAsk('1', 'track', '1001');
		await h.idle();
		await until(async () => (await h.artRows('1'))['41']?.done === 1);
		await h.api.unreachable('/images/43');
		await h.pinAsk('1', 'track', '1003');
		await until(all('done'));
		await h.idle();
		expect((await h.artRows('1'))['43']).toMatchObject({ done: 0 });

		await h.api.healed();
		await h.message({ type: 'hello', deviceId: '1', serverTime: '' });
		await until(async () => (await h.artRows('1'))['43']?.done === 1);
	});

	for (const [name, status, asked] of [
		['a 503', 503, 1],
		['a signed 404', 404, 2]
	] as const) {
		it(`stops waking for the art of a library no longer on the device, after ${name}`, async () => {
			await started();
			await h.api.setLibraries(['1', '2']);
			await h.api.setPosition('2', 10);
			await h.api.setFeed('2', [], 10);
			await h.message({ type: 'accessChanged' });
			await h.idle();
			// The fixture's rows are library 1's; library 2's copy is made its own.
			await h.sql(
				'2',
				'UPDATE tracks SET library_id = 2; UPDATE albums SET library_id = 2, image_id = 41 WHERE id = 101'
			);
			await h.api.failAfter('/libraries/2/images/', 0, status, true, { 'retry-after': '1' });
			await h.pinAsk('1', 'album', '101');
			await h.pinAsk('2', 'album', '101');
			await h.idle();
			await until(async () =>
				Object.values(await h.downloadRows('2')).every((row) => row.state === 'done')
			);
			await h.idle();
			expect(await h.api.asked('/libraries/2/images/')).toHaveLength(asked);

			// Past the hour a missing image waits, and the backoff of the library's art.
			await h.setClock(61 * 60 * 1000);
			await h.api.setLibraries(['1']);
			await h.message({ type: 'accessChanged' });
			await h.idle();
			await new Promise((resolve) => setTimeout(resolve, 1500));
			const told = (await h.progress()).length;
			await new Promise((resolve) => setTimeout(resolve, 1000));
			expect((await h.progress()).length).toBe(told);
		});
	}

	it('works the wanted art out again at a start: the art a row needs is fetched, and art none needs goes', async () => {
		await downloaded();
		await h.sql(
			'1',
			"DELETE FROM dl.art WHERE image_key = '41'; INSERT INTO dl.art (image_key, wanted, done, bytes) VALUES ('77', 1, 1, 10)"
		);
		await h.stop();
		const asked = (await images()).length;
		await h.start();
		await h.idle();
		await until(async () => (await h.artRows('1'))['41']?.done === 1);
		await until(async () => (await h.artRows('1'))['77'] === undefined);

		expect((await images()).slice(asked).sort()).toEqual(['41?size=1024', '41?size=256']);
		expect(Object.keys(await h.artRows('1')).sort()).toEqual(ART);
	});

	it('a re-key deletes the art with the audio and fetches it again under the account’s key', async () => {
		await downloaded();
		await h.sql('1', "UPDATE dl.state SET value = x'00000000'");
		await h.stop();
		await h.api.hold('/images/');
		await h.start();
		await until(() => h.api.holding());

		for (const key of ART) {
			expect(await h.artFile('1', key, 256)).toBeNull();
			expect((await h.artRows('1'))[key]).toEqual({ wanted: 1, done: 0, bytes: 0 });
		}
		await h.api.release();
		await until(artHeld);
		await h.idle();
		const check = await h.deviceCheck();
		for (const key of ART)
			expect(await h.artFile('1', key, 1024)).toMatchObject({ check, whole: true });
		expect(await h.rekeyed()).toEqual(['1']);
	});
});

describe('the room the downloads may take', () => {
	const hello = { type: 'hello', deviceId: '1', serverTime: '' };
	/** The tracks `unwantedFiles` gives rows to, the first `n`. */
	const extra = (n: number) => Array.from({ length: n }, (_, i) => String(100001 + i));

	/** Starts the sync with album 101's files the size the server sends and no art to fetch. */
	async function sized() {
		await started();
		await h.sql(
			'1',
			`UPDATE tracks SET file_size = ${AUDIO_BYTES} WHERE id IN (1001, 1003); UPDATE artists SET image_id = NULL`
		);
	}

	/** Gives `track` a row no longer wanted and still in its grace (D51), of `bytes`, with a file. */
	async function inGrace(track: string, bytes: number) {
		await h.sql(
			'1',
			`INSERT INTO dl.downloads (track_id, wanted, state, size, bytes, etag, unwanted_at)
			 VALUES (${track}, 0, 'done', ${bytes}, ${bytes}, 'e', unixepoch('subsec') * 1000)`
		);
		await h.putAudio('1', track, bytes);
	}

	it('does not start a file that would pass the budget, and says how much more it needs', async () => {
		await sized();
		await h.setBudget(AUDIO_BYTES + 20_000);
		await pinned();

		const rows = await h.fullRows('1');
		expect(rows['1001']).toMatchObject({ state: 'done' });
		expect(rows['1003']).toMatchObject({ state: 'queued', attempts: 0, bytes: 0, etag: null });
		expect(await h.api.audioRanges()).toEqual([{ track: '1001', range: '' }]);
		expect(await h.hasAudio('1', '1003')).toBe(false);
		expect((await lastProgress())?.paused).toEqual({
			reason: 'budget',
			need: AUDIO_BYTES - 20_000,
			free: 20_000
		});
		expect(await h.reported()).toEqual([]);
	});

	it('goes on, without a reload, once the budget is raised', async () => {
		await sized();
		await h.setBudget(AUDIO_BYTES);
		await pinned();
		expect((await lastProgress())?.paused?.reason).toBe('budget');

		await h.setBudget(2 * AUDIO_BYTES);
		await until(all('done'));
		await h.idle();
		expect((await lastProgress())?.paused).toBeUndefined();
	});

	it('goes on with the other library once a library lost while the budget holds the queue frees its room', async () => {
		await sized();
		await h.api.setLibraries(['1', '2']);
		await h.api.setPosition('2', 10);
		await h.api.setFeed('2', [], 10);
		await h.message({ type: 'accessChanged' });
		await h.idle();
		// The fixture's rows are library 1's; library 2's copy is made its own.
		await h.sql(
			'2',
			`UPDATE tracks SET library_id = 2; UPDATE tracks SET file_size = ${AUDIO_BYTES} WHERE id IN (1001, 1003); UPDATE albums SET library_id = 2 WHERE id = 101; UPDATE artists SET image_id = NULL`
		);
		await h.setBudget(2 * AUDIO_BYTES + 20_000);
		await h.pinAsk('2', 'album', '101');
		await h.idle();
		await until(async () =>
			Object.values(await h.downloadRows('2')).every((row) => row.state === 'done')
		);
		await h.pinAsk('1', 'album', '101');
		await h.idle();
		expect((await lastProgress())?.paused?.reason).toBe('budget');

		await h.api.setLibraries(['1']);
		await h.message({ type: 'accessChanged' });
		await until(all('done'));
		await h.idle();
		expect((await lastProgress())?.paused).toBeUndefined();
	});

	it('removes nothing wanted to make room', async () => {
		await sized();
		await h.setBudget(AUDIO_BYTES);
		await pinned();
		await h.message(hello);
		await h.idle();

		expect((await lastProgress())?.paused?.reason).toBe('budget');
		expect((await h.deletions()).forgets).toBe(0);
		expect(await h.fullRows('1')).toMatchObject({
			'1001': { wanted: 1, state: 'done' },
			'1003': { wanted: 1, state: 'queued' }
		});
		expect(await h.audioFile('1', '1001')).toMatchObject({ whole: true });
	});

	for (const over of ['budget', 'device'] as const)
		it(`deletes a row still in its grace, once the next file needs its room, rather than pause for the ${over}`, async () => {
			await sized();
			await inGrace('100001', 50_000);
			if (over === 'budget') await h.setBudget(150_000);
			else await h.deviceRoom(150_000);
			await pinned();
			await until(all('done'));
			await h.idle();

			// Kept while the first file had room, gone before the second.
			expect(await h.events()).toEqual(['audio closed', 'forgot 100001', 'audio closed']);
			expect(await h.hasAudio('1', '100001')).toBe(false);
			expect((await h.progress()).some((progress) => progress.paused)).toBe(false);
		});

	it('pauses for the budget once its rows in grace are gone, keeping one wanted again meanwhile', async () => {
		await sized();
		await inGrace('100001', 30_000);
		await inGrace('100002', 30_000);
		await h.setBudget(AUDIO_BYTES + 10_000);
		await h.wantAfterNextRemoval('1', '100002');
		await pinned();

		expect(await h.events()).toEqual(['forgot 100001']);
		const rows = await h.fullRows('1');
		expect(rows['100001']).toBeUndefined();
		expect(rows['100002']).toMatchObject({ wanted: 1, state: 'done' });
		expect(await h.hasAudio('1', '100002')).toBe(true);
		expect(rows['1001']).toMatchObject({ state: 'queued', attempts: 0 });
		expect(await h.api.audioRanges()).toEqual([]);
		expect((await lastProgress())?.paused).toEqual({
			reason: 'budget',
			need: 20_000,
			free: 40_000
		});
	});

	it('counts the bytes a file cut short holds as room the device already gave it', async () => {
		await sized();
		await h.deviceRoom(AUDIO_BYTES);
		await h.api.cutAudio(HELD_AT);
		await pinned();
		await until(async () => (await lastProgress())?.paused?.reason === 'offline');
		expect((await h.audioFile('1', '1001'))!.held).toBeGreaterThan(0);

		// The hello alone asks again: the feeds it pulls are down, so no catch-up does.
		await h.api.failAfter('changes', 0, 500);
		await h.message(hello);
		await until(async () => (await h.fullRows('1'))['1001']?.state === 'done');
		expect(await h.audioFile('1', '1001')).toMatchObject({ whole: true });
	});

	it('starts no file for a row un-wanted while the room was checked', async () => {
		await sized();
		await h.deviceRoom(1e12);
		await h.unwantDuringNextEstimate('1', '1001');
		await pinned();
		await until(async () => (await h.fullRows('1'))['1003']?.state === 'done');
		await h.idle();

		expect(await h.api.audioRanges()).toEqual([{ track: '1003', range: '' }]);
		expect(await h.hasAudio('1', '1001')).toBe(false);
		expect((await h.fullRows('1'))['1001']).toBeUndefined();
	});

	it('fetches no art and no extras while the budget is full, and both once it is raised', async () => {
		await started();
		for (const track of ALBUM_101)
			await h.api.setExtras(track, 0, { kind: 'none', lines: null, plain: null });
		await h.setBudget(0);
		await pinned();
		expect((await lastProgress())?.paused?.reason).toBe('budget');
		const extrasAsked = (await h.api.asked('/track-extras')).length;

		// Extras due again, and asked by a kick: they wait with the queue.
		await h.sql('1', 'UPDATE dl.downloads SET extras_rev = NULL');
		await h.message(hello);
		await h.idle();
		expect(await h.api.asked('/track-extras')).toHaveLength(extrasAsked);
		expect(await h.api.asked('/images/')).toEqual([]);
		expect(await h.api.audioRanges()).toEqual([]);

		await h.setBudget(null);
		await until(all('done'));
		await until(async () => (await h.artRows('1'))['40']?.done === 1);
		await h.idle();
		expect((await h.api.asked('/track-extras')).length).toBeGreaterThan(extrasAsked);
		expect((await h.fullRows('1'))['1001'].extras_rev).not.toBeNull();
	});

	for (const [name, fill] of [
		['writing', () => h.fillAudio(true)],
		['creating its shard directory', () => h.failCreate('directory')],
		['creating the file', () => h.failCreate('file')],
		['creating its access handle', () => h.failCreate('handle')]
	] as const)
		it(`a device full when ${name} an audio file pauses the queue once, failing no row`, async () => {
			await sized();
			await fill();
			await pinned();
			await new Promise((resolve) => setTimeout(resolve, 300));

			const rows = await h.fullRows('1');
			for (const track of ALBUM_101)
				expect(rows[track]).toMatchObject({ state: 'queued', attempts: 0, error: null });
			expect((await lastProgress())?.paused).toEqual({ reason: 'device' });
			expect(await h.reported()).toEqual([]);
			// One try, the request or the file it would have gone into, and none again until asked.
			expect((await h.api.audioRanges()).length + (await h.createRefusals())).toBe(1);

			await h.fillAudio(false);
			await h.failCreate();
			await h.message(hello);
			await until(all('done'));
		});

	for (const at of ['directory', 'file', 'handle'] as const)
		it(`a device full when creating an art file’s ${at} pauses the queue once, the image still due`, async () => {
			await started();
			// The audio's shard directories are there already: only the art's are created.
			for (const track of ALBUM_101) await h.putAudio('1', track);
			await h.failCreate(at, true);
			await pinned();

			expect((await lastProgress())?.paused).toEqual({ reason: 'device' });
			expect(await h.reported()).toEqual([]);
			expect(await h.createRefusals()).toBe(1);
			expect((await h.artRows('1'))['40']).toMatchObject({ done: 0 });
			expect((await h.fullRows('1'))['1003']).toMatchObject({ attempts: 0, error: null });

			await h.failCreate();
			await h.message(hello);
			await until(async () => (await h.artRows('1'))['40']?.done === 1);
			await until(all('done'));
		});

	it('a device found full by a write takes a row in its grace and holds the extras', async () => {
		await sized();
		await inGrace('100001', 50_000);
		await h.fillAudio(true);
		await pinned();
		await new Promise((resolve) => setTimeout(resolve, 300));

		expect((await lastProgress())?.paused).toEqual({ reason: 'device' });
		expect(await h.events()).toContain('forgot 100001');
		const extrasAsked = (await h.api.asked('/track-extras')).length;
		await h.sql('1', 'UPDATE dl.downloads SET extras_rev = NULL');
		await h.message(hello);
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(await h.api.asked('/track-extras')).toHaveLength(extrasAsked);
	});

	it('tries the queue again for files that went, not for art looked through with none to delete', async () => {
		await sized();
		// More held art than one look of the deletion pass takes in, all of it still wanted: the
		// images of artists a pinned track credits.
		await h.sql(
			'1',
			`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2100)
			 INSERT INTO artists (id, library_id, sort_key, added_at, image_id)
			 SELECT 200000 + i, 1, x'', 0, 300000 + i FROM n;
			 INSERT INTO track_artists (library_id, track_id, position, artist_id)
			 SELECT 1, 1001, id, id FROM artists WHERE id > 200000;
			 INSERT INTO dl.art (image_key, wanted, done, bytes)
			 SELECT image_id, 1, 1, 1 FROM artists WHERE id > 200000`
		);
		await h.fillAudio(true);
		await pinned();
		await until(async () => (await lastProgress())?.paused?.reason === 'device');
		expect(await h.api.audioRanges()).toHaveLength(1);

		// A file that goes while the queue waits for room has the art worked out again, and all of
		// it looked through: the queue is tried once more for the file, not again for the art.
		const told = (await h.progress()).length;
		await h.unwantedFiles('1', 1);
		// The hello alone asks again: the feeds it pulls are down, so no catch-up does.
		await h.api.failAfter('changes', 0, 500);
		await h.message(hello);
		await until(async () => (await h.progress()).length > told && !!(await lastProgress())?.paused);
		await new Promise((resolve) => setTimeout(resolve, 500));
		expect((await h.deletions()).forgets).toBe(1);
		expect(Object.keys(await h.artRows('1'))).toHaveLength(2100);
		expect(await h.api.audioRanges()).toHaveLength(2);
	});

	it('a device found full by an art write takes a row in its grace', async () => {
		await started();
		for (const track of ALBUM_101) await h.putAudio('1', track);
		await inGrace('100001', 50_000);
		await h.failCreate('file', true);
		await pinned();
		await new Promise((resolve) => setTimeout(resolve, 300));

		expect((await lastProgress())?.paused).toEqual({ reason: 'device' });
		expect(await h.events()).toContain('forgot 100001');
	});

	for (const [kind, hold] of [
		[
			'art',
			async () => {
				await until(async () => (await h.artRows('1'))['41']?.done === 1);
				await h.sql('1', 'UPDATE dl.art SET bytes = 900000 WHERE image_key = 41');
			}
		],
		[
			'an unplayable row',
			() =>
				h.sql(
					'1',
					`UPDATE dl.downloads SET state = 'unplayable', bytes = 950000 WHERE track_id = 1001`
				)
		]
	] as const)
		it(`counts ${kind} held toward the budget`, async () => {
			await sized();
			await h.sql('1', 'UPDATE albums SET image_id = 41 WHERE id = 101');
			await h.setBudget(1_000_000);
			await h.pinAsk('1', 'track', '1001');
			await h.idle();
			await hold();
			await h.pinAsk('1', 'track', '1003');
			await h.idle();

			// The second file fits beside the first alone, and not beside the bytes the art or the row holds.
			expect((await lastProgress())?.paused?.reason).toBe('budget');
			expect(await h.hasAudio('1', '1003')).toBe(false);
		});

	it('takes rows in their grace a slice at a time, keeping the rest once the next file fits', async () => {
		await sized();
		for (let i = 1; i <= 20; i++) await inGrace(String(100000 + i), 10_000);
		// Both files fit once ten rows have gone, so the other ten are kept.
		await h.setBudget(2 * AUDIO_BYTES + 100_000);
		await pinned();
		await until(all('done'));
		await h.idle();

		expect(await h.audioCount('1', extra(20))).toBe(10);
		expect(Object.keys(await h.downloadRows('1')).filter((track) => +track > 100000)).toHaveLength(
			10
		);
	});

	describe('keeps every row in its grace while the queue stops for no want of room', () => {
		/** Pauses album 101's second file for the budget, then adds 20 rows in their grace. */
		async function heldForRoom() {
			await sized();
			await h.setBudget(AUDIO_BYTES);
			await pinned();
			expect((await lastProgress())?.paused?.reason).toBe('budget');
			for (let i = 1; i <= 20; i++) await inGrace(String(100000 + i), 10_000);
		}

		it('a stream waiting, then a slice at a time once it plays', async () => {
			await heldForRoom();
			await h.setStreaming('waiting');
			// Both files fit once ten rows have gone.
			await h.setBudget(2 * AUDIO_BYTES + 100_000);
			await h.idle();
			expect(await h.audioCount('1', extra(20))).toBe(20);

			await h.setStreaming('playing');
			await until(all('done'));
			await h.idle();
			expect(await h.audioCount('1', extra(20))).toBe(10);
		});

		it('offline, then a slice at a time once back', async () => {
			await heldForRoom();
			await h.setOnline(false);
			await h.setBudget(2 * AUDIO_BYTES + 100_000);
			await h.idle();
			expect(await h.audioCount('1', extra(20))).toBe(20);

			await h.setOnline(true);
			await h.message(hello);
			await until(all('done'));
			await h.idle();
			expect(await h.audioCount('1', extra(20))).toBe(10);
		});
	});

	it('fetches the extras again once the queued rows of a budget pause are unpinned', async () => {
		await sized();
		await h.pinAsk('1', 'track', '1003');
		await h.idle();
		await h.setBudget(AUDIO_BYTES);
		await h.pinAsk('1', 'track', '1001');
		await h.idle();
		expect((await lastProgress())?.paused?.reason).toBe('budget');
		const extrasAsked = (await h.api.asked('/track-extras')).length;

		await h.sql('1', 'UPDATE dl.downloads SET extras_rev = NULL');
		await h.unpinAsk('1', 'track', '1001');
		await until(async () => (await h.api.asked('/track-extras')).length > extrasAsked);
	});

	it('forgets together the rows of a slice whose files went with the gate open, and keeps the one it closed during', async () => {
		const like = { id: 'm1/0', name: 'like', args: { trackId: '1001', likedId: '9001' }, at: 1 };
		await started();
		await h.unwantedFiles('1', 3);
		await h.writeAfterNextRemoval('1', [like], 2);
		await h.message(hello);
		await h.idle();

		expect(await h.deletions()).toMatchObject({ forgets: 1, commits: 1 });
		expect(Object.keys(await h.downloadRows('1')).sort()).toEqual(['100002', '100003']);
		expect(await h.audioCount('1', extra(3))).toBe(1);

		await h.answered('1', [like]);
		await h.idle();
		expect(await h.downloadRows('1')).toEqual({});
	});

	it('an unpin of 500 done files forgets each slice’s rows in one transaction, the gate read before each file', async () => {
		await started();
		await h.unwantedFiles('1', 500);
		const gates = await h.gateCount();
		await h.unpinAsk('1', 'album', '101');
		await until(async () => Object.keys(await h.downloadRows('1')).length === 0, 60_000);

		const { forgets, commits } = await h.deletions();
		expect(forgets).toBe(500);
		expect(commits).toBeLessThanOrEqual(55);
		expect((await h.gateCount()) - gates).toBeGreaterThanOrEqual(500);
		expect(await h.audioCount('1', extra(500))).toBe(0);
	}, 90_000);
});

describe('what the engine asks of the network', () => {
	const hello = { type: 'hello', deviceId: '1', serverTime: '' };
	/** The engine's own paths: the key, the lyrics and waveforms, the art and the audio. */
	const ENGINE = ['/me/download-key', '/track-extras', '/images/', '/audio'];
	/** The requests each of the engine's paths has had. */
	const counts = async () => Promise.all(ENGINE.map((path) => h.api.asked(path)));
	/** Whether each of the engine's paths has been asked since `before`. */
	const askedEach = (before: string[][]) => async () =>
		(await counts()).every((asked, i) => asked.length > before[i].length);
	/** Whether library 1 has art rows and holds every one. */
	const artHeld = async () => {
		const rows = Object.values(await h.artRows('1'));
		return rows.length > 0 && rows.every((row) => row.done === 1);
	};
	/** Lets whatever the engine would do now come about. */
	const settle = async () => {
		await h.idle();
		await new Promise((resolve) => setTimeout(resolve, 300));
		await h.idle();
	};

	/**
	 * Album 101 downloaded with its art, then left with every path due at the next start: the key
	 * gone, the extras of both tracks, the art of image 41 and the audio of track 1003.
	 */
	async function allDue() {
		await started();
		await h.sql('1', 'UPDATE albums SET image_id = 41 WHERE id = 101');
		await pinned();
		await until(all('done'));
		await until(artHeld);
		await h.idle();
		await h.sql(
			'1',
			"DELETE FROM dl.art WHERE image_key = '41'; UPDATE dl.downloads SET extras_rev = NULL"
		);
		await h.cutAudioFile('1', '1003');
		await h.forgetKey();
		await h.stop();
	}

	it('makes no request working offline, though the key, extras, art and audio are all due, and makes each once back', async () => {
		await allDue();
		const before = await counts();
		await h.setOnline(false);
		await h.start();
		await settle();
		expect(await counts()).toEqual(before);
		expect((await lastProgress())?.paused).toEqual({ reason: 'offline' });

		await h.setOnline(true);
		await h.message(hello);
		await until(askedEach(before));
		await until(all('done'));
		await until(artHeld);
	});

	it('asks for the key, extras, art and audio at low priority and kept out of the browser’s cache, and pulls the catalog as before', async () => {
		await allDue();
		const before = await counts();
		await h.start();
		await until(askedEach(before));
		await until(all('done'));
		await until(artHeld);
		await h.idle();
		for (const path of ENGINE) {
			const asked = await h.api.asked(path);
			expect(asked.length, path).toBeGreaterThan(0);
			expect(await h.api.askedLow(path)).toEqual(asked);
			expect(await h.api.askedUnkept(path)).toEqual(asked);
		}
		expect(await h.api.asked('changes')).not.toEqual([]);
		expect(await h.api.askedLow('changes')).toEqual([]);
		expect(await h.api.askedUnkept('changes')).toEqual([]);
	});

	describe('while a player waits on a stream', () => {
		it('cuts the file under way, failing nothing, and goes on from its bytes once the stream plays', async () => {
			await started();
			await h.api.holdAudio(HELD_AT);
			await h.pinAsk('1', 'album', '101');
			await until(() => h.api.audioHeld());
			await h.setStreaming('waiting');
			await until(async () => (await h.fullRows('1'))['1001'].state === 'queued');
			await settle();

			const rows = await h.fullRows('1');
			for (const track of ALBUM_101)
				expect(rows[track]).toMatchObject({ state: 'queued', attempts: 0, error: null });
			const held = (await h.audioFile('1', '1001'))!.held;
			expect(held).toBeGreaterThan(0);
			expect(await h.api.audioRanges()).toHaveLength(1);
			// Nothing the page is told of: the wait is over in moments.
			expect(await lastProgress()).toMatchObject({ active: 0 });
			expect((await lastProgress())?.paused).toBeUndefined();

			await h.setStreaming('playing');
			await until(all('done'));
			expect((await h.api.audioRanges())[1]).toEqual({ track: '1001', range: from(held) });
			expect(await h.audioFile('1', '1001')).toMatchObject({ whole: true });
			expect(await h.reported()).toEqual([]);
		});

		it('asks for nothing, though the key, extras, art and audio are all due, and for each once none waits', async () => {
			await allDue();
			const before = await counts();
			await h.setStreaming('waiting');
			await h.start();
			await settle();
			expect(await counts()).toEqual(before);

			await h.setStreaming('none');
			await until(askedEach(before));
			await until(all('done'));
			await until(artHeld);
		});

		/** Has album 101 pinned with an image of its own, the key to fetch, and `path` held. */
		async function pinnedHolding(path: string) {
			await started();
			await h.sql('1', 'UPDATE albums SET image_id = 41 WHERE id = 101');
			await h.forgetKey();
			await h.api.hold(path);
			await h.pinAsk('1', 'album', '101');
		}

		for (const [name, path, due] of [
			['the key', '/me/download-key', pinnedHolding],
			['the extras', '/track-extras', pinnedHolding],
			['an image', '/images/', pinnedHolding],
			[
				'the extras, with art and audio due after them,',
				'/track-extras',
				async (path: string) => {
					await allDue();
					await h.api.hold(path);
					await h.start();
				}
			],
			[
				'the extras, with art due after them and no audio,',
				'/track-extras',
				async (path: string) => {
					await started();
					await h.sql('1', 'UPDATE albums SET image_id = 41 WHERE id = 101');
					await pinned();
					await until(all('done'));
					await until(artHeld);
					await h.idle();
					await h.sql(
						'1',
						"DELETE FROM dl.art WHERE image_key = '41'; UPDATE dl.downloads SET extras_rev = NULL"
					);
					await h.stop();
					await h.api.hold(path);
					await h.start();
				}
			]
		] as const) {
			it(`cuts ${name} under way and asks again once the stream plays, backing nothing off`, async () => {
				await due(path);
				await until(() => h.api.holding());
				const before = await counts();
				const cut = Date.now();
				await h.setStreaming('waiting');
				await h.idle();
				// Let go at once, not when the held answer would come, ten seconds on.
				expect(Date.now() - cut).toBeLessThan(5000);
				await settle();
				expect(await counts()).toEqual(before);
				const asked = (await h.api.asked(path)).length;
				expect((await lastProgress())?.paused).toBeUndefined();

				await h.setStreaming('playing');
				// Well inside the backoff after a failed request.
				await until(async () => (await h.api.asked(path)).length > asked, 5000);
				await until(all('done'));
				await until(artHeld);
				expect(await h.reported()).toEqual([]);
			});
		}

		it('goes on while a stream plays', async () => {
			await started();
			await h.setStreaming('playing');
			await pinned();
			await until(all('done'));
			expect(await h.api.audioRanges()).toHaveLength(ALBUM_101.length);
		});
	});
});

describe('a stream another tab waits on', () => {
	/**
	 * Opens the tab that owns the catalog on the channel `name`, its worker standing in for the
	 * harness's sync: it starts and pauses at once and tells the sync what the tabs' streams come to.
	 */
	async function owner(name: string) {
		let started = false;
		const worker = {
			onmessage: null as ((event: MessageEvent<FromWorker>) => void) | null,
			onerror: null,
			postMessage(message: ToWorker) {
				const say = (data: FromWorker) =>
					queueMicrotask(() => worker.onmessage?.({ data } as MessageEvent<FromWorker>));
				if (message.type === 'start') {
					started = true;
					say({ type: 'started' });
				} else if (message.type === 'pause') say({ type: 'paused' });
				else if (message.type === 'streaming') void h.setStreaming(message.value);
			},
			terminate() {}
		};
		claim('1');
		const client = new CatalogClient(
			() => worker as unknown as Worker,
			name,
			() => false
		);
		client.connect({ on: () => () => {} }, '1');
		onTestFinished(() => {
			client.disconnect();
			localStorage.clear();
		});
		await until(async () => started);
	}

	/** Album 101 pinned, its first file part-way and held there. */
	async function midFile() {
		await started();
		await h.api.holdAudio(HELD_AT);
		await h.pinAsk('1', 'album', '101');
		await until(() => h.api.audioHeld());
	}

	/** Whether the file under way was cut, its row queued again with nothing failed. */
	const cut = async () => {
		const row = (await h.fullRows('1'))['1001'];
		return row.state === 'queued' && row.attempts === 0 && row.error === null;
	};

	it('pauses the owner’s downloads while a tab that does not own the catalog waits, until it plays', async () => {
		const name = `engine-stream-${Math.random()}`;
		await owner(name);
		const other = new CatalogClient(
			() => {
				throw new Error('this tab never owns the catalog');
			},
			name,
			() => false
		);
		onTestFinished(() => other.disconnect());
		await midFile();

		// As the player says it, through the catalog client's router to the owner.
		other.setStreaming('waiting');
		await until(cut);
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(await h.api.audioRanges()).toHaveLength(1);

		other.setStreaming('playing');
		await until(all('done'));
	});

	it('goes on once a tab closes while it waits, though it never said so', async () => {
		const name = `engine-stream-${Math.random()}`;
		await owner(name);
		const tab = new Worker(new URL('../catalog/fake-tab-worker.ts', import.meta.url), {
			type: 'module'
		});
		await midFile();
		tab.postMessage({ name, value: 'waiting' });
		await until(cut);
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(await h.api.audioRanges()).toHaveLength(1);

		tab.terminate();
		await until(all('done'));
	});
});
