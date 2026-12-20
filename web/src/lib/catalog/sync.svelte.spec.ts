import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import snapshotUrl from '../../../../crates/catalog/parity/library.db?url';
import library from '../../../../crates/catalog/parity/library.json';
import searchCases from '../../../../crates/catalog/parity/search.json';
import recipeCases from '../../../../crates/catalog/parity/recipes.json';
import type { Harness } from './fake-worker';
import { ALL } from './kinds';
import { artPath } from '$lib/downloads/art';
import { path } from '$lib/downloads/files';
import init, { schemaVersion } from '$lib/catalog-wasm/jewelcase_catalog_wasm.js';

/** What a test asks of the worker, each call answered when the worker is done. */
type Remote<T> = {
	[K in keyof T]: T[K] extends (...args: infer A) => infer R
		? (...args: A) => Promise<Awaited<R>>
		: Remote<T[K]>;
};

// OPFS file handles exist only in a dedicated worker, so the sync runs in one (`fake-worker.ts`),
// against a fake server, and the tests ask it what it did.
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

/** Calls `path` of the harness of `worker` with `args`. */
function call(worker: Worker, path: string, args: unknown[]) {
	return new Promise((resolve, reject) => {
		const id = ++calls;
		waiting.set(id, { resolve, reject });
		worker.postMessage({ id, path, args });
	});
}

/** A proxy whose calls go to the worker, by the path of names they were reached by. */
function remote<T>(worker: () => Worker, path: string[] = []): Remote<T> {
	return new Proxy(() => {}, {
		get: (_, key) => remote(worker, [...path, String(key)]),
		apply: (_, __, args) => call(worker(), path.join('.'), args)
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

/**
 * The libraries' database files on the device, not counting their journals or the sidecars, each
 * journal having its file.
 */
const dbs = async () => {
	const names = await h.files();
	for (const name of names) {
		if (name.endsWith('-journal')) expect(names).toContain(name.slice(0, -'-journal'.length));
	}
	return names.filter((name) => name.startsWith('lib-') && !name.endsWith('-journal'));
};

/** The feed position the fake server's snapshots are current to. */
const POSITION = 10;

/** A tag's upsert at `position`, as the library feed carries it. */
const tag = (position: number, id: string, name: string) => ({
	position,
	op: 'upsert',
	kind: 'tag',
	id,
	rows: {
		tags: [
			{
				id,
				library_id: '1',
				type: 'genre',
				name,
				sort_key: btoa(name),
				track_count: 0,
				album_count: 0,
				artist_count: 0
			}
		],
		tag_types: [{ key: 'genre', name: 'Genre' }]
	}
});

/**
 * The account's own rows in the golden library, as the account feed carries them: its playlists,
 * Liked Songs among them, their items, the tracks it hid, and its recent searches.
 */
const playlists = library
	.filter((rows) => ['playlist', 'playlistItem', 'hiddenTrack', 'recentSearch'].includes(rows.kind))
	.map((rows, i) => ({
		position: i + 1,
		op: 'upsert',
		kind: rows.kind,
		id: rows.id,
		key: rows.key,
		rows: rows.tables as unknown as Record<string, Record<string, unknown>[]>
	}));
/** The account's Road Trip, a saved playlist, which the tests rename. */
const roadTrip = playlists.find((change) => change.kind === 'playlist' && change.id === '501')!;
/** The same account's playlist in another library, which this library's file must not hold. */
const elsewhere = {
	position: playlists.length + 1,
	op: 'upsert',
	kind: 'playlist',
	id: '504',
	rows: {
		playlists: [{ ...roadTrip.rows.playlists[0], id: '504', library_id: '2' }]
	}
};
const accountHead = playlists.length + 1;

/** A server with libraries `ids`, each at `POSITION` with nothing newer. */
async function serve(...ids: string[]) {
	await h.api.setLibraries(ids);
	for (const id of ids) {
		await h.api.setPosition(id, POSITION);
		await h.api.setFeed(id, [], POSITION);
	}
	await h.api.setAccount([...playlists, elsewhere], accountHead);
}

/** Starts the worker's sync on the served libraries and waits for it to settle. */
async function started(...ids: string[]) {
	await serve(...ids);
	await h.start();
	await h.idle();
}

/** The feed position `grown` moves a library to. */
const BASE = POSITION + 1;

/**
 * Moves the started library on to `BASE`, a catch-up of one change that gives it `tracks` tracks,
 * so the catch-ups that follow are each well under a tenth of it.
 */
async function grown(tracks = 1000) {
	const counts = {
		position: BASE,
		op: 'upsert',
		kind: 'library',
		id: '1',
		rows: { libraries: [{ id: '1', track_count: tracks, album_count: 0, artist_count: 0 }] }
	};
	await h.api.setFeed('1', [counts], BASE);
	await h.message(libraryChanged(BASE));
	await h.idle();
}

/** An album's upsert at `position`, as the library feed carries it. */
const album = (position: number, id: string, title: string) => ({
	position,
	op: 'upsert',
	kind: 'album',
	id,
	rows: {
		albums: [
			{
				added_at: 5000,
				artist_sort_key: '',
				available_track_count: 0,
				disc_count: 1,
				disc_total: null,
				duration_us: 0,
				id,
				image_id: null,
				labels: '[]',
				library_id: '1',
				loudness_lufs: null,
				peak_dbtp: null,
				release_date: null,
				sort_key: btoa(title.toLowerCase()),
				title,
				track_count: 0,
				track_total: null,
				type: 'album'
			}
		]
	}
});

/**
 * A track's upsert at `position`, as the library feed carries it: the golden library's track `from`
 * as track `id` on album `albumId`.
 */
const track = (position: number, id: string, albumId: string, from = id) => {
	const golden = library.find((rows) => rows.kind === 'track' && rows.id === from)!;
	const rows = structuredClone(golden.tables) as unknown as Record<
		string,
		Record<string, unknown>[]
	>;
	for (const row of Object.values(rows).flat()) if ('track_id' in row) row.track_id = id;
	rows.tracks[0] = { ...rows.tracks[0], id, album_id: albumId };
	return { position, op: 'upsert', kind: 'track', id, rows };
};

const hello = { type: 'hello', deviceId: '1', serverTime: '' };
/** The realtime hint that `libraryId`'s feed reached `position`. */
const libraryChanged = (position: number, libraryId = '1') => ({
	type: 'libraryChanged',
	libraryId,
	position
});
/** The name the device's catalog holds for tag `id`, or undefined when it has none. */
const tagName = async (id: string) =>
	((await h.query('1', 'getTag', { tagId: id })) as { name: string } | null)?.name;
/** The golden library's tracks the account sees: its seven, less the two it hid. */
const SHOWN = 5;

/**
 * The device's answer to the query `name` of library `library` with `params`, or `{ error }` where
 * it refuses, as the parity test writes a refusal in the golden files.
 */
async function answer(library: string, name: string, params: object) {
	try {
		return await h.query(library, name, params);
	} catch (error) {
		return { error: (error as Error).message };
	}
}

/**
 * Has library `library`'s tracks hold no lyrics, so a device that downloaded none misses none and
 * answers a search as the server does, saying nothing of lyrics it did not search.
 */
const noLyricsMissed = (library: string) =>
	h.sql(library, "UPDATE tracks SET lyrics_kind = 'none'");

/** The total of the device's catalog answer to the list query `name`. */
const total = async (name: string) =>
	((await h.query('1', name, { limit: 1 })) as { total: number }).total;

/** The number of changes in a catch-up large enough to apply in many chunks. */
const LARGE = 2000;

/** The `LARGE` changes of a catch-up: new tags after `BASE`. */
const largeFeed = () =>
	Array.from({ length: LARGE }, (_, i) => tag(BASE + 1 + i, `${100 + i}`, `Tag ${i}`));

/** Starts library 1, large enough that `LARGE` changes are a catch-up, and serves them. */
async function largeCatchUp() {
	await started('1');
	await grown(100 * LARGE);
	const before = await total('listTags');
	await h.api.setFeed('1', largeFeed(), BASE + LARGE);
	await h.message(libraryChanged(BASE + LARGE));
	return before;
}

describe('catalog sync', () => {
	it('a library appears only after its snapshot is swapped in', async () => {
		await serve('1');
		await h.api.hold('/catalog');
		await h.start();
		await expect.poll(() => h.api.holding()).toBe(true);
		expect(await h.libraries()).toEqual([]);
		expect(await h.files()).toEqual([]);

		await h.api.release();
		await h.idle();
		expect(await h.libraries()).toEqual(['1']);
		expect(await total('listTracks')).toBe(SHOWN);
		expect([await h.cursor('1', 'library'), await h.cursor('1', 'account')]).toEqual([
			POSITION,
			accountHead
		]);
		expect(await h.reported()).toEqual([]);
	});

	it('catch-up after a hint fetches only newer changes and applies them at the head', async () => {
		await started('1');
		await grown();
		await h.api.setPageSize(1);
		await h.api.setFeed('1', [tag(BASE + 1, '90', 'Rock'), tag(BASE + 2, '91', 'Jazz')], BASE + 2);
		const asked = (await h.api.asked('/')).length;

		await h.message(libraryChanged(BASE + 2));
		await h.idle();
		// Who is signed in is not asked: each answer names its account.
		expect((await h.api.asked('/')).slice(asked)).toEqual([
			`/libraries/1/changes?after=${BASE}&epoch=1&limit=1000`,
			`/libraries/1/changes?after=${BASE + 1}&epoch=1&limit=1000`
		]);
		expect([await tagName('90'), await tagName('91')]).toEqual(['Rock', 'Jazz']);
		expect(await h.cursor('1', 'library')).toBe(BASE + 2);

		// A hint of a position the device already holds asks for nothing.
		await h.message(libraryChanged(BASE + 2));
		await h.idle();
		expect((await h.api.asked('/')).length).toBe(asked + 2);
	});

	it('a catch-up interrupted mid-way resumes from its last page', async () => {
		await started('1');
		await grown();
		await h.api.setPageSize(1);
		const feed = [
			tag(BASE + 1, '90', 'Rock'),
			tag(BASE + 2, '91', 'Jazz'),
			tag(BASE + 3, '92', 'Soul')
		];
		await h.api.setFeed('1', feed, BASE + 3);
		// Two requests of the feed were made before this catch-up, and two pages of it are served.
		await h.api.failAfter('/libraries/1/changes', 4);

		await h.message(libraryChanged(BASE + 3));
		await h.idle();
		// The two pages are kept but not shown, and the failure is told.
		expect(await tagName('90')).toBeUndefined();
		expect([await h.cursor('1', 'library'), await h.pulled('1', 'library')]).toEqual([
			BASE,
			BASE + 2
		]);
		expect(await h.reported()).toHaveLength(1);

		await h.api.healed();
		const asked = (await h.api.asked('/')).length;
		await h.start();
		await h.idle();
		const resumed = (await h.api.asked('/'))
			.slice(asked)
			.filter((p) => p.includes('/libraries/1/'));
		expect(resumed).toEqual([`/libraries/1/changes?after=${BASE + 2}&epoch=1&limit=1000`]);
		expect([await tagName('90'), await tagName('91'), await tagName('92')]).toEqual([
			'Rock',
			'Jazz',
			'Soul'
		]);
		expect(await h.cursor('1', 'library')).toBe(BASE + 3);
	});

	it('a hint during a pull triggers another pull', async () => {
		await started('1');
		await grown();
		await h.api.setPageSize(1);
		await h.api.setFeed('1', [tag(BASE + 1, '90', 'Rock')], BASE + 1);
		await h.api.hold('/libraries/1/changes');
		await h.message(libraryChanged(BASE + 1));
		await expect.poll(() => h.api.holding()).toBe(true);

		const feed = [tag(BASE + 1, '90', 'Rock'), tag(BASE + 2, '91', 'Jazz')];
		await h.api.setFeed('1', feed, BASE + 2);
		await h.message(libraryChanged(BASE + 2));
		await h.api.release();
		await h.idle();
		expect(await tagName('91')).toBe('Jazz');
		expect(await h.cursor('1', 'library')).toBe(BASE + 2);
		expect((await h.api.asked('/libraries/1/changes')).slice(2)).toEqual([
			`/libraries/1/changes?after=${BASE}&epoch=1&limit=1000`,
			`/libraries/1/changes?after=${BASE + 1}&epoch=1&limit=1000`
		]);
	});

	it('a library is on the device only once its snapshot is swapped in', async () => {
		await serve('1');
		await h.api.hold('/catalog');
		await h.start();
		await expect.poll(() => h.api.holding()).toBe(true);
		expect(await h.onDevice('1')).toBe(false);
		await h.api.release();
		await h.idle();
		expect(await h.onDevice('1')).toBe(true);
		expect(await h.onDevice('2')).toBe(false);
	});

	it('tells the page what each library stands at whenever it changes: on the device, applying, indexed, gone', async () => {
		await started('1');
		const here = { onDevice: true, applying: false, indexed: false, downloads: 'ok' };
		expect((await h.states()).at(-1)).toEqual({ '1': here });

		await h.query('1', 'search', { q: 'a', sectionLimit: 5 });
		expect((await h.states()).at(-1)).toEqual({ '1': { ...here, indexed: true } });

		// A catch-up of one chunk is done at once: never told as applying.
		await grown(100 * LARGE);
		expect((await h.states()).some((libraries) => libraries['1']?.applying)).toBe(false);
		// Nor is a pull that applies nothing, or a hint of what the device holds.
		const count = (await h.states()).length;
		await h.message(hello);
		await h.idle();
		await h.message(libraryChanged(BASE));
		await h.idle();
		expect((await h.states()).length).toBe(count);

		// A catch-up of many chunks says so while it applies, and not once it is done.
		await h.api.setFeed('1', largeFeed(), BASE + LARGE);
		await h.message(libraryChanged(BASE + LARGE));
		await h.idle();
		const told = await h.states();
		expect(told.slice(count).some((libraries) => libraries['1']?.applying)).toBe(true);
		expect(told.at(-1)?.['1'].applying).toBe(false);

		await h.api.setLibraries([]);
		await h.message({ type: 'accountChanged', position: accountHead + 1 });
		await h.idle();
		expect((await h.states()).at(-1)).toEqual({});
	});

	it('says when the worker enters and leaves a call that holds it: a snapshot install and an index build', async () => {
		await started('1');
		// The install of the snapshot.
		expect(await h.heavy()).toEqual([true, false]);
		await h.query('1', 'search', { q: 'a', sectionLimit: 5 });
		expect(await h.heavy()).toEqual([true, false, true, false]);
	});

	it('queries made while a new library makes room in the pool wait for it and do not fail', async () => {
		await started('1');
		await serve('1', '2');
		await h.message(hello);
		// The new library's bootstrap reserves pool files and opens its file; the queries land
		// throughout. Offline ones: the hello also re-applies library 1's account feed in chunks, and a
		// query made online while its file is part-way through an apply is refused, so the server
		// answers it.
		const answers = Array.from({ length: 150 }, () =>
			h.query('1', 'listTracks', { limit: 1 }, true)
		);
		await expect(Promise.all(answers)).resolves.toHaveLength(150);
		await h.idle();
		expect(await h.libraries()).toEqual(['1', '2']);
		expect(await h.reported()).toEqual([]);
	});

	it('hints for a library arrive while others bootstrap, and none fails', async () => {
		await started('1');
		await grown();
		const others = Array.from({ length: 5 }, (_, i) => `${i + 2}`);
		await h.api.setLibraries(['1', ...others]);
		for (const id of others) {
			await h.api.setPosition(id, POSITION);
			await h.api.setFeed(id, [], POSITION);
		}
		await h.api.setPageSize(1);
		await h.message(hello);
		// Each hint is a further page of changes, staged and applied while the others bootstrap.
		for (let i = 0; i < 40; i++) {
			const position = BASE + 1 + i;
			const changes = Array.from({ length: i + 1 }, (_, j) =>
				tag(BASE + 1 + j, `${90 + j}`, `Tag ${j}`)
			);
			await h.api.setFeed('1', changes, position);
			await h.message(libraryChanged(position));
		}
		await h.idle();
		expect(await h.reported()).toEqual([]);
		expect(await h.libraries()).toEqual(['1', ...others]);
		expect(await tagName('129')).toBe('Tag 39');
	});

	it('a corrupt or missing database bootstraps again', async () => {
		await started('1');
		await h.stop();
		const [file] = await dbs();
		await h.remove(file);
		await h.start();
		await h.idle();
		expect(await h.libraries()).toEqual(['1']);
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(2);

		// A file that no longer opens, as SQLite finds its schema malformed.
		await h.stop();
		const [again] = await dbs();
		await h.run(again, [
			'PRAGMA writable_schema = ON',
			"UPDATE sqlite_schema SET sql = 'CREATE TABLE feed_cursors (' WHERE name = 'feed_cursors'"
		]);
		await h.start();
		await h.idle();
		expect(await h.libraries()).toEqual(['1']);
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(3);
		expect(await total('listTracks')).toBe(SHOWN);
		expect(await dbs()).toHaveLength(1);
	});

	it('a database of an older schema version is deleted and bootstrapped again', async () => {
		await started('1');
		await h.stop();
		const [file] = await dbs();
		await h.run(file, ['PRAGMA user_version = 1']);

		// A file the worker deletes itself is still one it found, so it is not missing.
		expect(await h.start()).toEqual(['1']);
		await h.idle();
		expect(await h.libraries()).toEqual(['1']);
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(2);
		expect(await total('listTracks')).toBe(SHOWN);
	});

	it('says at its start which libraries had a file: a kept one, and not a journal left alone', async () => {
		expect(await h.start()).toEqual([]);
		await h.stop();
		await started('1');
		await h.stop();
		// Library 2 is only a crash's leftover journal.
		await h.run('lib-2-1.db', ['CREATE TABLE stray (a)']);
		await h.remove('lib-2-1.db');
		expect(await h.files()).toContain('lib-2-1.db-journal');
		expect(await h.start()).toEqual(['1']);
	});

	it('a database of a newer schema version is kept for the build that wrote it, and its library left to the server', async () => {
		await started('1');
		await h.stop();
		const [file] = await dbs();
		await h.run(file, ['PRAGMA user_version = 99']);

		await h.start();
		await h.idle();
		expect(await dbs()).toEqual([file]);
		expect(await h.libraries()).toEqual([]);
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(1);
	});

	it('a corruption error from a query bootstraps that library again', async () => {
		await started('1', '2');
		await h.damage('1');
		await expect(h.query('1', 'listTracks', {})).rejects.toThrow(/malformed/);
		await h.idle();

		expect(await h.libraries()).toEqual(['1', '2']);
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(2);
		expect(await h.api.asked('/libraries/2/catalog')).toHaveLength(1);
		expect(await total('listTracks')).toBe(SHOWN);
	});

	it('a library no longer listed is deleted', async () => {
		await started('1', '2');
		expect(await dbs()).toHaveLength(2);

		await h.api.setLibraries(['1']);
		await h.message({ type: 'accountChanged', position: accountHead + 1 });
		await h.idle();
		expect(await h.libraries()).toEqual(['1']);
		expect(await dbs()).toHaveLength(1);
	});

	it('a newly listed library is bootstrapped', async () => {
		await started('1');
		await h.api.setLibraries(['1', '2']);
		await h.api.setPosition('2', 7);
		await h.api.setFeed('2', [], 7);
		await h.message({ type: 'accountChanged', position: accountHead + 1 });
		await h.idle();

		expect(await h.libraries()).toEqual(['1', '2']);
		expect(await h.cursor('2', 'library')).toBe(7);
		expect(await dbs()).toHaveLength(2);
	});

	it('a change of access reads the library list once, and once more after the download, deleting the library lost and downloading the one gained', async () => {
		await started('1', '2');
		const listed = () =>
			h.api.asked('/libraries').then((paths) => paths.filter((path) => path === '/libraries'));
		const before = (await listed()).length;
		await h.api.setLibraries(['1', '3']);
		await h.api.setPosition('3', 7);
		await h.api.setFeed('3', [], 7);
		await h.message({ type: 'accessChanged' });
		await h.idle();

		// Once for the change, and once as the account feed is asked again after the download.
		expect(await listed()).toHaveLength(before + 2);
		expect(await h.libraries()).toEqual(['1', '3']);
		expect(await h.lost()).toEqual(['2']);
		expect(await h.cursor('3', 'library')).toBe(7);
		expect(await dbs()).toHaveLength(2);
	});

	it('a library the account no longer lists loses its sidecar, audio and art, and another library keeps its own', async () => {
		await started('1', '2');
		await h.putAudio('1', '81');
		await h.putAudio('2', '82');
		await h.putFile(artPath('1', '1', 'k', 256));
		await h.putFile(artPath('1', '2', 'k', 256));
		await h.api.setLibraries(['1']);
		await h.message({ type: 'accessChanged' });
		await h.idle();

		expect(await h.lost()).toEqual(['2']);
		expect((await h.files()).filter((name) => name.startsWith('dl-1-2'))).toEqual([]);
		expect(await h.files()).toContain('dl-1-1.db');
		expect(await h.opfs()).toEqual(
			[artPath('1', '1', 'k', 256), path('1', '1', '81')].map((names) => names.join('/')).sort()
		);
	});

	it('a kept-downloads sign-out followed by a sign-in that no longer lists a library leaves nothing of it', async () => {
		await started('1', '2');
		await h.putAudio('1', '81');
		await h.putAudio('2', '82');
		await h.putFile(artPath('1', '1', 'k', 256));
		await h.putFile(artPath('1', '2', 'k', 256));
		await h.signOut(true);
		expect(await h.files()).toContain('dl-1-2.db');
		// Library 3 held only by a sidecar, library 4 only by art.
		await h.run('dl-1-3.db', ['CREATE TABLE t (a)']);
		await h.putFile(artPath('1', '4', 'k', 256));

		await serve('1');
		await h.start('1', false);
		await h.idle();
		expect((await h.lost()).sort()).toEqual(['2', '3', '4']);
		expect((await h.files()).filter((name) => /^dl-1-[234]\b/.test(name))).toEqual([]);
		expect(await h.files()).toContain('dl-1-1.db');
		expect(await h.opfs()).toEqual(
			[artPath('1', '1', 'k', 256), path('1', '1', '81')].map((names) => names.join('/')).sort()
		);
	});

	it('an account pull deleting the libraries it does not list stops once another pull is asked for, whose list names one of them again', async () => {
		await started('1', '2');
		await h.api.setLibraries(['1', '2', '3']);
		await h.api.setPosition('3', POSITION);
		await h.api.setFeed('3', [], POSITION);
		await h.message({ type: 'accessChanged' });
		await h.idle();
		await h.putAudio('2', '82');
		await h.putAudio('3', '83');
		await h.putFile(artPath('1', '3', 'k', 256));

		// Library 3 is granted again while library 2, lost with it, is being deleted.
		await h.listAfterNextRemoval(['1', '3']);
		await h.api.setLibraries(['1']);
		await h.message({ type: 'accessChanged' });
		await h.idle();

		expect(await h.lost()).toEqual(['2']);
		expect(await h.libraries()).toEqual(['1', '3']);
		const sidecars = (await h.files()).filter(
			(name) => name.endsWith('.db') && name.startsWith('dl-')
		);
		expect(sidecars.sort()).toEqual(['dl-1-1.db', 'dl-1-3.db']);
		expect(await h.opfs()).toEqual(
			[artPath('1', '3', 'k', 256), path('1', '3', '83')].map((names) => names.join('/')).sort()
		);
	});

	it('a file runs with the journalling the pool needs: a kept lock and journal, memory for temporaries, FULL syncs', async () => {
		await started('1');
		expect(await h.pragmas('1')).toEqual({
			journal_mode: 'persist',
			locking_mode: 'exclusive',
			journal_size_limit: '16777216',
			cache_size: '-32768',
			temp_store: '2',
			synchronous: '2'
		});
	});

	it('the next owner of the pool opens a file the last one paused with a lock and a journal kept, and can delete it', async () => {
		await started('1');
		await h.api.setFeed('1', [tag(BASE, '99', 'Late')], BASE);
		await h.message(libraryChanged(BASE));
		await h.idle();
		const [file, journal] = (await h.files()).filter((name) => name.startsWith('lib-')).sort();
		expect(journal).toBe(`${file}-journal`);
		await h.pause();

		const next = spawn();
		try {
			const other = remote<Harness>(() => next);
			await init();
			expect(await other.inspect(file)).toMatchObject({ version: schemaVersion(), position: BASE });
			await other.remove(journal);
			await other.remove(file);
			// The sidecar is the user's, which deleting the library's file leaves.
			expect((await other.files()).sort()).toEqual(['dl-1-1.db', 'dl-1-1.db-journal']);
		} finally {
			next.terminate();
			// The paused worker must not touch the pool again, so the next test starts a new one.
			worker.terminate();
			worker = spawn();
		}
	});

	it('a failed install leaves nothing in the pool, however often it fails, and a later one succeeds', async () => {
		await serve('1');
		for (let i = 0; i < 6; i++) {
			await h.failNextCommit('disk full');
			await h.start();
			await h.idle();
			expect(await h.files()).toEqual([]);
		}
		await h.message(hello);
		await h.idle();
		expect(await h.libraries()).toEqual(['1']);
	});

	it('a journal left without its database file, as a crash leaves it, is deleted at the start', async () => {
		await h.run('lib-1-1.db', ['CREATE TABLE stray (a)']);
		await h.remove('lib-1-1.db');
		expect(await h.files()).toEqual(['lib-1-1.db-journal']);
		await h.start();
		await h.idle();
		expect(await h.files()).toEqual([]);
	});

	it('sign-out deletes the database', async () => {
		await started('1', '2');
		expect(await dbs()).toHaveLength(2);

		await h.signOut();
		expect(await h.files()).toEqual([]);
		expect(await h.libraries()).toEqual([]);
	});

	it('sign-out deletes a download cut short', async () => {
		await serve('1');
		await h.api.cutBody();
		await h.start();
		await h.idle();
		expect(await h.downloads()).toHaveLength(1);

		await h.signOut();
		expect(await h.downloads()).toEqual([]);
	});

	it('sign-out keeping the downloads deletes the libraries’ files and a download cut short, and leaves the sidecars, audio and art whole', async () => {
		await started('1', '2');
		await h.putAudio('1', '81');
		await h.putFile(artPath('1', '1', 'k', 256));
		await h.leaveDownload(`download-3-${'a'.repeat(64)}.tmp`);
		const sidecars = (await h.files()).filter((name) => name.startsWith('dl-')).sort();
		expect(sidecars.filter((name) => name.endsWith('.db'))).toEqual(['dl-1-1.db', 'dl-1-2.db']);
		const held = await h.opfs();
		expect(held).toHaveLength(2);

		await h.signOut(true);
		expect((await h.files()).sort()).toEqual(sidecars);
		expect(await h.downloads()).toEqual([]);
		expect(await h.opfs()).toEqual(held);
	});

	it('sign-out deletes the audio, art and sidecars of every account', async () => {
		await started('1');
		await h.putAudio('1', '81');
		await h.run('dl-2-1.db', ['CREATE TABLE t (a)']);
		await h.putFile(path('2', '1', '81'));
		await h.putFile(artPath('2', '1', 'k', 256));
		// An account with art and no audio.
		await h.putFile(artPath('3', '1', 'k', 256));

		await h.signOut();
		expect(await h.files()).toEqual([]);
		expect(await h.opfs()).toEqual([]);
	});

	it('a start deletes the downloads another account kept, before its own are kept, and keeps its own', async () => {
		await h.run('dl-2-1.db', ['CREATE TABLE t (a)']);
		await h.putFile(path('2', '1', '81'));
		await h.putFile(artPath('2', '2', 'k', 256));
		await h.run('dl-1-1.db', ['CREATE TABLE t (a)']);
		await h.putAudio('1', '82');
		await serve('1');
		await h.start('1', false);
		await h.idle();

		expect((await h.files()).filter((name) => name.startsWith('dl-')).sort()).toEqual([
			'dl-1-1.db',
			'dl-1-1.db-journal'
		]);
		expect(await h.opfs()).toEqual([path('1', '1', '82').join('/')]);
	});

	it('a file kept for another account is deleted', async () => {
		await started('1');
		await h.stop();
		await h.api.setSession('2');
		await h.start('2');
		await h.idle();
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(2);
		expect(await dbs()).toHaveLength(1);
	});

	it('a pull asks no one who is signed in', async () => {
		await started('1');
		await h.message(hello);
		await h.message(libraryChanged(POSITION + 1));
		await h.idle();
		expect(await h.api.asked('/me')).toEqual(await h.api.asked('/me/changes'));
	});

	it('a worker whose session is now another account’s pulls nothing of it', async () => {
		await started('1');
		const before = (await h.api.asked('/me/changes')).length;
		await h.api.setSession('2');
		await h.api.setLibraries(['1', '2']);
		await h.message(hello);
		await h.idle();
		expect(await h.api.asked('/libraries/2')).toEqual([]);
		expect(await h.api.asked('/me/changes')).toHaveLength(before);
		expect(await h.libraries()).toEqual(['1']);
	});

	it('a worker whose session is now another account’s applies no library feed it is sent', async () => {
		await started('1');
		await h.api.setSession('2');
		await h.api.setFeed('1', [tag(POSITION + 1, '90', 'Rock')], POSITION + 1);
		await h.message(libraryChanged(POSITION + 1));
		await h.idle();

		expect(await tagName('90')).toBeUndefined();
		expect(await h.cursor('1', 'library')).toBe(POSITION);
		expect(await h.libraries()).toEqual(['1']);
		expect(await dbs()).toHaveLength(1);
	});

	it('a worker whose session is now another account’s deletes nothing on its 404', async () => {
		await started('1', '2');
		await h.api.setSession('2');
		await h.api.setLibraries(['1']);
		await h.message(libraryChanged(POSITION + 1, '2'));
		await h.message(hello);
		await h.idle();

		expect(await h.libraries()).toEqual(['1', '2']);
		expect(await dbs()).toHaveLength(2);
		expect(await h.lost()).toEqual([]);
	});

	it('a worker whose session is now another account’s downloads no library again', async () => {
		await started('1');
		await h.api.setSession('2');
		await h.api.setPosition('1', 5);
		await h.api.setFeed('1', [], 5);
		await h.message(libraryChanged(POSITION + 1));
		await h.idle();

		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(1);
		expect(await h.libraries()).toEqual(['1']);
	});

	it('410 bootstraps again', async () => {
		await started('1');
		// The server's feed is now behind the device's position, as after a restored backup.
		await h.api.setPosition('1', 5);
		await h.api.setFeed('1', [], 5);
		await h.message(libraryChanged(POSITION + 1));
		await h.idle();

		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(2);
		expect(await h.cursor('1', 'library')).toBe(5);
		expect(await h.libraries()).toEqual(['1']);
	});

	it('404 from a feed deletes the library, which the account no longer reaches', async () => {
		await started('1', '2');
		await h.api.setLibraries(['1']);
		await h.message(libraryChanged(POSITION + 1, '2'));
		await h.idle();

		expect(await h.libraries()).toEqual(['1']);
		expect(await dbs()).toHaveLength(1);
		expect(await h.lost()).toEqual(['2']);
	});

	it('a library the account’s list no longer holds is deleted and reported lost', async () => {
		await started('1', '2');
		await h.api.setLibraries(['1']);
		await h.message({ type: 'accountChanged', position: accountHead + 1 });
		await h.idle();

		expect(await h.libraries()).toEqual(['1']);
		expect(await h.lost()).toEqual(['2']);
	});

	it('a lost library is reported while its files are still on the device, so a loss cut short is found again', async () => {
		await started('1', '2');
		await h.api.setLibraries(['1']);
		await h.message({ type: 'accountChanged', position: accountHead + 1 });
		await h.idle();

		const ofLost = (names: string[]) =>
			names.filter((name) => /^\/?(lib-2-|dl-\d+-2\.db)/.test(name));
		const [held] = await h.heldAtLoss();
		expect(ofLost(held)).not.toEqual([]);
		expect(ofLost(await h.files())).toEqual([]);
	});

	it('a library whose snapshot the server refuses is reported lost', async () => {
		await started('1');
		await serve('1', '2');
		await h.api.hold('/catalog');
		await h.message(hello);
		await expect.poll(() => h.api.holding()).toBe(true);
		// The account loses the library while its snapshot is being asked for.
		await h.api.setLibraries(['1']);
		await h.api.release();
		await h.idle();

		expect(await h.lost()).toEqual(['2']);
		expect(await h.libraries()).toEqual(['1']);
	});

	it('a library downloaded again because its feed expired is not reported lost', async () => {
		await started('1');
		await h.api.setPosition('1', 5);
		await h.api.setFeed('1', [], 5);
		await h.message(libraryChanged(POSITION + 1));
		await h.idle();

		expect(await h.lost()).toEqual([]);
	});

	it('410 from the account feed bootstraps the library again', async () => {
		await started('1');
		expect(await total('listPlaylists')).toBe(5);
		// The server's account feed is behind the device's position, and holds no playlists now.
		await h.api.setAccount([], 1);
		await h.message({ type: 'accountChanged', position: accountHead + 1 });
		await h.idle();

		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(2);
		expect(await total('listPlaylists')).toBe(0);
		expect(await h.cursor('1', 'account')).toBe(1);
	});

	it('410 from the account feed on a hello downloads the library once, though the hello pulls it too', async () => {
		await started('1');
		await h.api.setAccount([], 1);
		await h.message(hello);
		await h.idle();

		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(2);
		expect(await h.cursor('1', 'account')).toBe(1);
	});

	it('410 keeps the old copy until the new snapshot is in', async () => {
		await started('1');
		await h.api.setPosition('1', 5);
		await h.api.setFeed('1', [], 5);
		await h.api.failAfter('/libraries/1/catalog', 1);
		await h.message(libraryChanged(POSITION + 1));
		await h.idle();

		expect(await h.libraries()).toEqual(['1']);
		expect(await total('listTracks')).toBe(SHOWN);
		expect(await h.reported()).toHaveLength(1);
	});

	it("asks each feed from the epoch of its last page, and takes on a restarted server's", async () => {
		await started('1');
		await grown();
		expect([await h.epoch('1', 'library'), await h.epoch('1', 'account')]).toEqual(['1', '1']);
		const account = `/me/changes?after=${accountHead}&epoch=1`;
		const before = (await h.api.asked(account)).length;

		await h.api.restart('2');
		await h.api.setFeed('1', [tag(BASE + 1, '90', 'Rock')], BASE + 1);
		await h.message(libraryChanged(BASE + 1));
		await h.message({ type: 'accountChanged', position: accountHead + 1 });
		await h.idle();
		expect(await h.api.asked(`/libraries/1/changes?after=${BASE}&epoch=1`)).toHaveLength(1);
		expect(await h.api.asked(account)).toHaveLength(before + 1);
		expect([await h.epoch('1', 'library'), await h.epoch('1', 'account')]).toEqual(['2', '2']);

		await h.api.setFeed('1', [tag(BASE + 2, '91', 'Jazz')], BASE + 2);
		await h.message(libraryChanged(BASE + 2));
		await h.idle();
		expect(await h.api.asked(`/libraries/1/changes?after=${BASE + 1}&epoch=2`)).toHaveLength(1);
		expect(await tagName('91')).toBe('Jazz');
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(1);
	});

	it('a restored server that does not know the epoch is downloaded again', async () => {
		await started('1');
		// The restored feed has moved past the device's position, so only the epoch tells.
		await h.api.restart('9', true);
		await h.api.setPosition('1', POSITION + 5);
		await h.api.setFeed('1', [], POSITION + 5);
		await h.message(libraryChanged(POSITION + 5));
		await h.idle();

		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(2);
		expect([await h.cursor('1', 'library'), await h.epoch('1', 'library')]).toEqual([
			POSITION + 5,
			'9'
		]);
		expect(await h.reported()).toEqual([]);
	});

	it('a file kept before feeds had epochs is deleted and bootstrapped again', async () => {
		await started('1');
		await h.stop();
		const [file] = await dbs();
		// Schema version 4 kept a feed's position alone.
		await h.run(file, [
			'DROP TABLE feed_cursors',
			'CREATE TABLE feed_cursors (feed TEXT PRIMARY KEY, seq INTEGER NOT NULL) WITHOUT ROWID',
			`INSERT INTO feed_cursors VALUES ('library', ${POSITION}), ('account', ${accountHead}), ('owner', 1)`,
			'PRAGMA user_version = 4'
		]);

		await h.start();
		await h.idle();
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(2);
		await h.api.setFeed('1', [tag(POSITION + 1, '90', 'Rock')], POSITION + 1);
		await h.message(libraryChanged(POSITION + 1));
		await h.idle();
		expect(await tagName('90')).toBe('Rock');
		expect(await h.reported()).toEqual([]);
	});

	it('a snapshot whose hash does not match its ETag is discarded and downloaded again', async () => {
		await serve('1');
		await h.api.wrongEtag(1);
		await h.start();
		await h.idle();

		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(2);
		expect(await h.libraries()).toEqual(['1']);
		expect(await dbs()).toHaveLength(1);
		expect(await h.reported()).toEqual([]);
	});

	// The import is sized from the database's own header: page size (offset 16) times page count
	// (offset 28), which counts only while "version-valid-for" (offset 92) is the change counter
	// (offset 24). Whatever the header does not give is a damaged snapshot, downloaded again.
	it.each([
		['more pages than the file has', (v: DataView) => v.setUint32(28, v.getUint32(28) + 1)],
		['fewer pages than the file has', (v: DataView) => v.setUint32(28, v.getUint32(28) - 1)],
		['a page count its writer did not keep', (v: DataView) => v.setUint32(92, v.getUint32(24) + 1)],
		['no page count', (v: DataView) => v.setUint32(28, 0)],
		['not SQLite', (v: DataView) => v.setUint8(0, 0x58)]
	])('a snapshot with %s is damaged and never shown', async (_, damage) => {
		const bytes = snapshot.slice();
		damage(new DataView(bytes.buffer));
		await h.api.setSnapshot(bytes);
		await h.api.setLibraries(['1']);
		await h.api.setFeed('1', [], POSITION);
		await h.api.setPosition('1', POSITION);
		await h.api.setAccount([...playlists, elsewhere], accountHead);
		await h.start();
		await h.idle();

		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(3);
		expect(await h.libraries()).toEqual([]);
		expect(await h.files()).toEqual([]);
		expect(await h.reported()).toHaveLength(1);
	});

	it('a snapshot install that throws, and an index build that throws, still say the worker is free again', async () => {
		// The copy into the pool is refused part-way through.
		await h.failNextImportWrite('the device is full');
		await serve('1');
		await h.start();
		await h.idle();
		// Every entry is followed by its exit, and the last word is that the worker is free.
		/** Whether `told` goes true, false, true, false and so on: each entry followed by its exit. */
		const alternates = (told: boolean[]) => told.every((on, i) => on === (i % 2 === 0));
		let told = await h.heavy();
		expect(told.length).toBeGreaterThan(0);
		expect(told.length % 2).toBe(0);
		expect(alternates(told)).toBe(true);

		await serve('1');
		await h.start();
		await h.idle();
		h.damage('1');
		await expect(h.query('1', 'search', { q: 'a', sectionLimit: 5 })).rejects.toThrow();
		await h.idle();
		told = await h.heavy();
		expect(told.length % 2).toBe(0);
		expect(alternates(told)).toBe(true);
	});

	it('a snapshot that ends before a database header is damaged and never shown', async () => {
		await h.api.setSnapshot(snapshot.slice(0, 60));
		await h.api.setLibraries(['1']);
		await h.api.setFeed('1', [], POSITION);
		await h.api.setPosition('1', POSITION);
		await h.api.setAccount([...playlists, elsewhere], accountHead);
		await h.start();
		await h.idle();

		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(3);
		expect(await h.libraries()).toEqual([]);
		expect(await h.reported()).toHaveLength(1);
	});

	it('a snapshot that never matches its ETag is never shown', async () => {
		await serve('1');
		await h.api.wrongEtag(5);
		await h.start();
		await h.idle();

		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(3);
		expect(await h.libraries()).toEqual([]);
		expect(await h.files()).toEqual([]);
		expect(await h.reported()).toHaveLength(1);
	});

	it('a catch-up over 10% of the library downloads the snapshot', async () => {
		await started('1');
		// The library holds 14 tracks, albums and artists: one change is a catch-up, three are not.
		await h.api.setFeed('1', [tag(11, '90', 'Rock')], 11);
		await h.message(libraryChanged(11));
		await h.idle();
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(1);
		expect(await tagName('90')).toBe('Rock');

		const more = [tag(12, '91', 'Jazz'), tag(13, '92', 'Soul'), tag(14, '93', 'Folk')];
		await h.api.setFeed('1', more, 14);
		// As the server does, the first ask gets the stale snapshot and starts a newer one.
		await h.api.rebuild('1', 14);
		await h.message(libraryChanged(14));
		await h.idle();
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(3);
		expect(await h.cursor('1', 'library')).toBe(14);
		// The changes came with the newer snapshot, which this one stands in for, not the feed.
		expect(await tagName('91')).toBeUndefined();
		expect(await h.libraries()).toEqual(['1']);
		// The copy it replaced is gone, so the storage is not doubled.
		expect(await dbs()).toHaveLength(1);
	});

	it("a re-downloaded snapshot keeps the library's playlists", async () => {
		await started('1');
		expect(await total('listPlaylists')).toBe(5);

		const more = [tag(12, '91', 'Jazz'), tag(13, '92', 'Soul'), tag(14, '93', 'Folk')];
		await h.api.setFeed('1', more, 14);
		await h.api.setPosition('1', 14);
		await h.message(libraryChanged(14));
		await h.idle();
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(2);
		expect(await h.api.asked('/me/changes?after=0')).toHaveLength(2);
		expect(await total('listPlaylists')).toBe(5);
		expect(await h.cursor('1', 'account')).toBe(accountHead);
	});

	it("takes only a library's own playlists from the account feed, and later changes to them", async () => {
		await started('1');
		expect(await total('listPlaylists')).toBe(5);
		// The playlist of library 2 is in no row of library 1's file.
		expect(await h.queryAs('1', '2', 'listPlaylists', {})).toMatchObject({ total: 0 });

		const renamed = structuredClone(roadTrip);
		(renamed.rows.playlists[0] as { title: string }).title = 'Renamed';
		renamed.position = accountHead + 1;
		const deleted = { position: accountHead + 2, op: 'delete', kind: 'playlist', id: '502' };
		await h.api.setAccount([renamed, deleted], accountHead + 2);
		await h.message({ type: 'accountChanged', position: accountHead + 2 });
		await h.idle();
		const titles = (await h.query('1', 'listPlaylists', {})) as { items: { title: string }[] };
		expect(titles.items.map((item) => item.title)).toEqual([
			'Liked Songs',
			'Renamed',
			'Road Songs',
			'Back Roads'
		]);
		expect(await h.cursor('1', 'account')).toBe(accountHead + 2);
	});

	it('announces a library when its rows change: a snapshot, a catch-up, its playlists, and not a quiet pull', async () => {
		await started('1');
		expect(await h.changes()).toEqual(['1']);

		await h.message(libraryChanged(POSITION));
		await h.idle();
		expect(await h.changes()).toEqual(['1']);

		await h.api.setFeed('1', [tag(11, '90', 'Rock')], 11);
		await h.message(libraryChanged(11));
		await h.idle();
		expect(await h.changes()).toEqual(['1', '1']);

		// Another library's playlist is not this library's change.
		const other = { ...elsewhere, position: accountHead + 1 };
		await h.api.setAccount([other], accountHead + 1);
		await h.message({ type: 'accountChanged', position: accountHead + 1 });
		await h.idle();
		expect(await h.changes()).toEqual(['1', '1']);

		const renamed = structuredClone(roadTrip);
		renamed.position = accountHead + 2;
		await h.api.setAccount([renamed], accountHead + 2);
		await h.message({ type: 'accountChanged', position: accountHead + 2 });
		await h.idle();
		expect(await h.changes()).toEqual(['1', '1', '1']);
	});

	it("announces the kinds a commit changed: a like is not another playlist's edit, and a snapshot is everything", async () => {
		await started('1');
		const told = async () => (await h.changedKinds()).map((kinds) => [...kinds].sort());
		expect((await told())[0]).toEqual([...ALL].sort());

		let position = accountHead;
		const account = async (...changes: Record<string, unknown>[]) => {
			position += changes.length;
			const stamped = changes.map((change, i) => ({
				...change,
				position: position - changes.length + 1 + i
			})) as typeof playlists;
			await h.api.setAccount(stamped, position);
			await h.message({ type: 'accountChanged', position });
			await h.idle();
		};
		const last = async () => (await told()).at(-1);

		await h.api.setFeed('1', [tag(11, '90', 'Rock')], 11);
		await h.message(libraryChanged(11));
		await h.idle();
		expect(await last()).toEqual(['tags']);

		// An item of Road Trip, a saved playlist, and a rename of it.
		await account({ op: 'delete', kind: 'playlistItem', id: '501', key: 100 });
		expect(await last()).toEqual(['playlists']);
		await account(structuredClone(roadTrip));
		expect(await last()).toEqual(['playlists']);

		// An item of Liked Songs, which the device knows by its row, and a track hidden.
		await account({ op: 'delete', kind: 'playlistItem', id: '500', key: 100 });
		expect(await last()).toEqual(['liked', 'playlists']);
		await account({ op: 'delete', kind: 'hiddenTrack', id: '1004' });
		expect(await last()).toEqual(['hidden']);
		// A recent search gone, which no list shows.
		await account({ op: 'delete', kind: 'recentSearch', id: '601' });
		expect(await last()).toEqual(['searches']);

		// A Liked Songs the device does not know, as the server makes a new one after a delete.
		const liked = structuredClone(playlists[0]) as (typeof playlists)[number];
		await account({ op: 'delete', kind: 'playlist', id: '500' });
		await account({
			...liked,
			id: '600',
			rows: { playlists: [{ ...liked.rows.playlists[0], id: '600' }] }
		});
		expect(await last()).toEqual(['liked', 'playlists']);
	});

	it('a 503 catalog_building waits and asks again', async () => {
		await serve('1');
		await h.api.building(2);
		await h.start();
		await h.idle();

		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(3);
		expect(await h.libraries()).toEqual(['1']);
	});

	it('another library answers while a snapshot downloads', async () => {
		await started('1');
		await h.api.setLibraries(['1', '2']);
		await h.api.setPosition('2', 7);
		await h.api.setFeed('2', [], 7);
		await h.api.holdBody();
		await h.message({ type: 'accountChanged', position: accountHead + 1 });
		await expect.poll(() => h.api.bodyHeld()).toBe(true);

		expect(await h.busy()).toBe(true);
		expect(await total('listTracks')).toBe(SHOWN);
		expect(await dbs()).toHaveLength(1);
		await h.api.setFeed('1', [tag(11, '90', 'Rock')], 11);
		await h.message(libraryChanged(11));
		await expect.poll(() => tagName('90')).toBe('Rock');
		expect(await h.libraries()).toEqual(['1']);

		await h.api.releaseBody();
		await h.idle();
		expect(await h.busy()).toBe(false);
		expect(await h.libraries()).toEqual(['1', '2']);
		expect(await dbs()).toHaveLength(2);
	});

	it('one change after a gap in the sequence stays a catch-up', async () => {
		await started('1');
		await grown();
		// Other libraries used the numbers in between.
		await h.api.setFeed('1', [tag(BASE + 500, '90', 'Rock')], BASE + 500);
		await h.message(libraryChanged(BASE + 500));
		await h.idle();

		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(1);
		expect(await tagName('90')).toBe('Rock');
	});

	it('a far catch-up whose snapshot stays no newer is made from the feed, after asking again', async () => {
		await started('1');
		await grown();
		const [file] = await dbs();
		await h.api.setPageSize(150);
		const many = Array.from({ length: 300 }, (_, i) => tag(BASE + 1 + i, `${100 + i}`, `Tag ${i}`));
		await h.api.setFeed('1', many, BASE + 300);
		await h.message(libraryChanged(BASE + 300));
		await h.idle();

		// The snapshot stays at POSITION, behind the copy's position: asked for while the server might
		// build a newer one, then never imported.
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(11);
		expect(await dbs()).toEqual([file]);
		expect(await h.cursor('1', 'library')).toBe(BASE + 300);
		expect(await tagName('399')).toBe('Tag 299');
	});

	it('a hint during a pull that brings nothing is not lost', async () => {
		await started('1');
		await h.api.hold('/libraries/1/changes');
		await h.message(hello);
		await expect.poll(() => h.api.holding()).toBe(true);

		await h.api.setFeed('1', [tag(11, '90', 'Rock')], 11);
		await h.message(libraryChanged(11));
		await h.api.release();
		await h.idle();
		expect(await tagName('90')).toBe('Rock');

		const renamed = structuredClone(roadTrip);
		(renamed.rows.playlists[0] as { title: string }).title = 'Renamed';
		renamed.position = accountHead + 1;
		await h.api.hold('/me/changes');
		await h.message(hello);
		await expect.poll(() => h.api.holding()).toBe(true);
		await h.api.setAccount([renamed], accountHead + 1);
		await h.message({ type: 'accountChanged', position: accountHead + 1 });
		await h.api.release();
		await h.idle();
		expect(await h.cursor('1', 'account')).toBe(accountHead + 1);
	});

	it('a bootstrap that keeps failing is tried again only at a start or a hello', async () => {
		await serve('1');
		await h.api.wrongEtag(10);
		await h.start();
		await h.idle();
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(3);

		await h.message({ type: 'accountChanged', position: accountHead + 1 });
		await h.message(libraryChanged(POSITION + 1));
		await h.idle();
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(3);

		await h.message(hello);
		await h.idle();
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(6);
	});

	it('changes pulled add up across pages towards the 10% that downloads the snapshot', async () => {
		await started('1');
		await grown();
		await h.api.setPageSize(60);
		const many = Array.from({ length: 120 }, (_, i) => tag(BASE + 1 + i, `${100 + i}`, `Tag ${i}`));
		await h.api.setFeed('1', many, BASE + 120);
		await h.api.setPosition('1', BASE + 120);
		await h.message(libraryChanged(BASE + 120));
		await h.idle();

		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(2);
		expect(await h.cursor('1', 'library')).toBe(BASE + 120);
	});

	it('clears the downloads a closed worker left behind of the libraries it holds', async () => {
		await started('1');
		await h.stop();
		await h.leaveDownload(`download-1-${'a'.repeat(64)}.tmp`, new Uint8Array(8));
		expect(await h.downloads()).toHaveLength(1);
		await h.start();
		await h.idle();
		expect(await h.downloads()).toEqual([]);
	});

	/**
	 * The bytes a first download of the golden library needs room for: its gzip, its database and a
	 * 16 MiB journal.
	 */
	const needed = async () => (await h.api.snapshot()).gzip.length + snapshot.length + (16 << 20);

	it('a download that would not fit is skipped and reported to the page, and tried again only at a start or a hello', async () => {
		await serve('1');
		const need = await needed();
		await h.storage(1000 + need - 1, 1000);
		await h.start();
		await h.idle();
		expect(await h.libraries()).toEqual([]);
		expect(await h.api.asked('/libraries/1/catalog')).toEqual([]);
		expect(await h.heads()).toEqual(['/libraries/1/catalog']);
		expect((await h.states()).at(-1)).toEqual({
			'1': {
				onDevice: false,
				applying: false,
				indexed: false,
				downloads: 'unavailable',
				noRoom: { need, free: need - 1 }
			}
		});
		// Said by the page, so not also as a failure to log or toast.
		expect(await h.reported()).toEqual([]);

		await h.message({ type: 'accountChanged', position: accountHead + 1 });
		await h.message(libraryChanged(POSITION + 1));
		await h.idle();
		expect(await h.heads()).toHaveLength(1);

		// Room may have come by the next hello, which downloads and clears what was said.
		await h.storage(1000 + need, 1000);
		await h.message(hello);
		await h.idle();
		expect(await h.libraries()).toEqual(['1']);
		expect((await h.states()).at(-1)).toEqual({
			'1': { onDevice: true, applying: false, indexed: false, downloads: 'ok' }
		});
	});

	it('what was said of a library’s room is dropped once its snapshot is in, however it got there', async () => {
		await serve('1');
		await h.storage(1000, 1000);
		await h.start();
		await h.idle();
		expect((await h.states()).at(-1)!['1']).toMatchObject({ noRoom: { free: 0 } });

		// Without an estimate there is nothing to check, so the next try goes on to the download.
		await h.noEstimate();
		await h.message(hello);
		await h.idle();
		expect(await h.libraries()).toEqual(['1']);
		expect((await h.states()).at(-1)!['1']).not.toHaveProperty('noRoom');
	});

	it('a library on the device whose newer snapshot would not fit is caught up from the feed instead, and says so', async () => {
		await started('1');
		await h.storage(1000, 1000);
		await h.api.setFeed(
			'1',
			[tag(12, '91', 'Jazz'), tag(13, '92', 'Soul'), tag(14, '93', 'Folk')],
			14
		);
		await h.message(libraryChanged(14));
		await h.idle();
		// Only the first download was asked for.
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(1);
		expect(await h.libraries()).toEqual(['1']);
		expect((await h.states()).at(-1)!['1']).toMatchObject({ onDevice: true, noRoom: { free: 0 } });
		// The feed's changes were applied, so the next hint finds nothing to pull.
		expect(await h.cursor('1', 'library')).toBe(14);
		expect(await tagName('91')).toBe('Jazz');
		expect(await total('listTracks')).toBe(SHOWN);
	});

	it('the part of a snapshot already downloaded needs no room again', async () => {
		await serve('1');
		await h.api.cutBody();
		await h.start();
		await h.idle();
		expect((await h.downloads()).length).toBe(1);

		// 1024 bytes of the gzip are kept, and the origin's usage already counts them.
		const need = await needed();
		await h.storage(5000 + need, 5000);
		await h.start();
		await h.idle();
		expect(await h.libraries()).toEqual(['1']);
	});

	it('a first sync from a server still building is checked once the build is done, and refused if it will not fit', async () => {
		await serve('1');
		await h.api.building(1);
		await h.storage(1000, 1000);
		await h.start();
		await h.idle();
		// The one GET answered `503`; the download behind it was never asked for.
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(1);
		expect(await h.libraries()).toEqual([]);
		expect((await h.states()).at(-1)!['1']).toMatchObject({ onDevice: false, noRoom: { free: 0 } });
	});

	it('a damaged library with no room for a new copy is not caught up from the feed, which it was discarded from', async () => {
		await started('1');
		await h.storage(1000, 1000);
		await h.damage('1');
		await h.message(hello);
		await h.idle();
		expect(await h.libraries()).toEqual([]);
		expect(await h.reported()).toEqual([]);
		expect((await h.states()).at(-1)!['1']).toMatchObject({ onDevice: false, noRoom: { free: 0 } });
	});

	it('a download kept of another file is deleted before the check, and the room it held counts as free', async () => {
		await serve('1');
		await h.api.cutBody();
		await h.start();
		await h.idle();
		const changed = snapshot.slice();
		changed[68] = 1;
		await h.api.setSnapshot(changed);

		// One byte short of the room the new file needs once the old partial is gone, then exactly it.
		const need = await needed();
		await h.storage(5000 + need - 1, 5000);
		await h.message(hello);
		await h.idle();
		expect(await h.libraries()).toEqual([]);
		await h.storage(5000 + need, 5000);
		await h.message(hello);
		await h.idle();
		expect(await h.libraries()).toEqual(['1']);
		expect(await h.downloads()).toEqual([]);
	});

	it('a library the account loses before it is downloaded drops what was said of its room', async () => {
		await serve('1');
		await h.storage(1000, 1000);
		await h.start();
		await h.idle();
		expect((await h.states()).at(-1)).toHaveProperty('1.noRoom');

		await h.api.setLibraries([]);
		await h.message(hello);
		await h.idle();
		expect((await h.states()).at(-1)).toEqual({});
	});

	it('an interrupted first download goes on from where it broke off, in the next worker too', async () => {
		await serve('1');
		const { gzip, etag } = await h.api.snapshot();
		await h.api.cutBody();
		await h.start();
		await h.idle();
		expect(await h.libraries()).toEqual([]);
		expect(await h.downloads()).toEqual([`download-1-${etag}.tmp`]);
		expect(await h.reported()).toEqual([]);

		await h.start();
		await h.idle();
		expect(await h.libraries()).toEqual(['1']);
		expect(await total('listTracks')).toBe(SHOWN);
		expect(await h.api.ranges()).toEqual(['', 'bytes=1024-']);
		expect(await h.api.sent()).toBe(gzip.length);
		expect(await h.downloads()).toEqual([]);
		expect(await h.reported()).toEqual([]);
	});

	it('a download goes on at the next hello in the same worker', async () => {
		await serve('1');
		await h.api.cutBody();
		await h.start();
		await h.idle();
		expect(await h.libraries()).toEqual([]);

		await h.message(hello);
		await h.idle();
		expect(await h.libraries()).toEqual(['1']);
		expect(await h.api.ranges()).toEqual(['', 'bytes=1024-']);
	});

	it('a download whose file changed on the server since starts over', async () => {
		await serve('1');
		const before = (await h.api.snapshot()).etag;
		await h.api.cutBody();
		await h.start();
		await h.idle();
		const changed = snapshot.slice();
		// The database header's application ID, which nothing reads.
		changed[68] = 1;
		await h.api.setSnapshot(changed);
		const { gzip, etag } = await h.api.snapshot();
		expect(etag).not.toBe(before);

		await h.message(hello);
		await h.idle();
		expect(await h.libraries()).toEqual(['1']);
		// The room check deleted the old part, so the new file came whole without a range.
		expect(await h.api.ranges()).toEqual(['', '']);
		expect(await h.api.sent()).toBe(1024 + gzip.length);
		expect(await h.downloads()).toEqual([]);
		expect(await h.reported()).toEqual([]);
	});

	it('a whole download whose import was cut short is downloaded again whole', async () => {
		await serve('1');
		const { gzip, etag } = await h.api.snapshot();
		await h.leaveDownload(`download-1-${etag}.tmp`, gzip);
		await h.start();
		await h.idle();
		expect(await h.libraries()).toEqual(['1']);
		expect(await h.api.ranges()).toEqual([`bytes=${gzip.length}-`, '']);
		expect(await h.reported()).toEqual([]);
	});

	it('a resumed download that will not inflate is discarded and downloaded again', async () => {
		await serve('1');
		const { gzip, etag } = await h.api.snapshot();
		await h.leaveDownload(`download-1-${etag}.tmp`, new Uint8Array(100).fill(0xab));
		await h.start();
		await h.idle();
		expect(await h.libraries()).toEqual(['1']);
		expect(await h.api.ranges()).toEqual(['bytes=100-', '']);
		expect(await h.api.sent()).toBe(gzip.length - 100 + gzip.length);
		expect(await h.downloads()).toEqual([]);
		expect(await h.reported()).toEqual([]);
	});

	it('a part of another file than the download holds is not appended to it', async () => {
		await serve('1');
		// With no estimate the room check does not delete it first, so the import's own guard is what
		// holds.
		await h.noEstimate();
		await h.leaveDownload(`download-1-${'a'.repeat(64)}.tmp`, new Uint8Array(100));
		await h.api.ignoreIfRange();
		await h.start();
		await h.idle();
		expect(await h.libraries()).toEqual([]);
		expect(await h.downloads()).toEqual([]);
		expect(await h.reported()).toHaveLength(1);

		await h.message(hello);
		await h.idle();
		expect(await h.libraries()).toEqual(['1']);
		expect(await h.api.ranges()).toEqual(['bytes=100-', '']);
	});

	it('the download of a library the account no longer reaches is deleted', async () => {
		await serve('1');
		await h.api.cutBody();
		await h.start();
		await h.idle();
		expect(await h.downloads()).toHaveLength(1);

		await h.api.setLibraries([]);
		await h.message(hello);
		await h.idle();
		expect(await h.downloads()).toEqual([]);
		expect(await h.libraries()).toEqual([]);
	});

	it("a new library's download does not hold up the playlists of the libraries held", async () => {
		await started('1');
		await h.api.setLibraries(['1', '2']);
		await h.api.setPosition('2', 7);
		await h.api.setFeed('2', [], 7);
		await h.api.holdBody();
		const renamed = structuredClone(roadTrip);
		(renamed.rows.playlists[0] as { title: string }).title = 'Renamed';
		renamed.position = accountHead + 1;
		await h.api.setAccount([renamed], accountHead + 1);
		await h.message({ type: 'accountChanged', position: accountHead + 1 });
		await expect.poll(() => h.api.bodyHeld()).toBe(true);

		await expect.poll(() => h.cursor('1', 'account')).toBe(accountHead + 1);
		await h.api.releaseBody();
		await h.idle();
		expect(await h.libraries()).toEqual(['1', '2']);
	});

	it('a large catch-up applies in several chunks and stays invisible until the end', async () => {
		const before = await largeCatchUp();
		const mid = await h.midApply('1', 'listTags', { limit: 1 });
		expect(mid.partial.total).toBeGreaterThan(before);
		expect(mid.partial.total).toBeLessThan(before + LARGE);
		expect(mid.through).toBe(BASE + LARGE);
		// A person's read made meanwhile answers only once all of it is in.
		expect(mid.offline.total).toBe(before + LARGE);

		await h.idle();
		expect(await h.onDevice('1')).toBe(true);
		expect(await h.cursor('1', 'library')).toBe(BASE + LARGE);
	});

	it('a query during an apply throws at once online, and offline waits for the apply', async () => {
		const before = await largeCatchUp();
		const mid = await h.midApply('1', 'listTags', { limit: 1 });
		expect(mid.online).toEqual({ error: 'the library is being updated on this device' });
		expect(mid.offline.total).toBe(before + LARGE);
		await h.idle();
		expect(await total('listTags')).toBe(before + LARGE);
	});

	it('a read of another library during a large apply waits at most one slice', async () => {
		await started('1', '2');
		await grown(100 * LARGE);
		await h.api.setFeed('1', largeFeed(), BASE + LARGE);
		await h.message(libraryChanged(BASE + LARGE));
		const read = await h.readDuringApply('1', '2', 'listTracks', { limit: 1 });
		expect(read).toEqual({ commits: expect.any(Number), applying: true });
		expect(read.commits).toBeLessThanOrEqual(1);
		await h.idle();
		expect((await h.commits()).length).toBeGreaterThan(2);
	});

	it('sizes each slice of an apply to the time the last one took, never below the first: smaller after a slow one, larger after a fast one', async () => {
		await started('1');
		await grown(100 * LARGE);
		await h.api.setFeed('1', largeFeed(), BASE + LARGE);
		await h.slowCommitAfter(2, 1000);
		await h.message(libraryChanged(BASE + LARGE));
		await h.idle();
		const [first, second, third, slow, after] = await h.commits();
		expect(second).toBeGreaterThan(first);
		expect(third).toBeGreaterThan(second);
		// A thousand milliseconds for 200 changes would call for 10: the floor holds it at the first
		// slice's size.
		expect(slow).toBe(first);
		expect(after).toBeGreaterThan(slow);
	});

	it('an apply a closed worker left part-way is finished before the library answers', async () => {
		const before = await largeCatchUp();
		await h.stopMidApply('1');
		const asked = (await h.api.asked('/')).length;

		await h.start();
		await expect(h.query('1', 'listTags', { limit: 1 })).rejects.toThrow(/being updated/);
		expect(await h.query('1', 'listTags', { limit: 1 }, true)).toMatchObject({
			total: before + LARGE
		});
		await h.idle();
		expect(await h.cursor('1', 'library')).toBe(BASE + LARGE);
		expect(await h.pulled('1', 'library')).toBe(BASE + LARGE);
		// Nothing of the catch-up was pulled again: the finish and the start's pull ask after it.
		const pulls = (await h.api.asked('/'))
			.slice(asked)
			.filter((p) => p.includes('/libraries/1/changes'));
		expect(new Set(pulls)).toEqual(
			new Set([`/libraries/1/changes?after=${BASE + LARGE}&epoch=1&limit=1000`])
		);
	});

	it('an apply left part-way by a worker terminated mid-apply, as a closed tab leaves it, is finished by the next', async () => {
		const before = await largeCatchUp();
		await h.untilMidApply('1');
		// Killed with its journal, its exclusive lock and the pool still held: nothing is closed.
		worker.terminate();
		worker = spawn();
		await h.api.setLibraries(['1']);
		await h.api.setPosition('1', POSITION);
		await h.api.setFeed('1', largeFeed(), BASE + LARGE);
		await h.api.setAccount([...playlists, elsewhere], accountHead);

		expect(await h.start()).toEqual(['1']);
		expect(await h.query('1', 'listTags', { limit: 1 }, true)).toMatchObject({
			total: before + LARGE
		});
		await h.idle();
		expect(await h.cursor('1', 'library')).toBe(BASE + LARGE);
		expect((await h.api.asked('/')).filter((path) => path.includes('/catalog'))).toEqual([]);
		expect(await h.reported()).toEqual([]);
	});

	it('a catch-up that will not apply bootstraps again, and its part is never read', async () => {
		await started('1');
		await grown(100 * LARGE);
		const before = await total('listTags');
		const feed = largeFeed();
		// A NULL name breaks the table's constraint, in the last chunk.
		(feed[LARGE - 1].rows.tags[0] as { name: string | null }).name = null;
		await h.api.setFeed('1', feed, BASE + LARGE);
		// The snapshot downloaded again is current to the feed's head.
		await h.api.setPosition('1', BASE + LARGE);
		await h.message(libraryChanged(BASE + LARGE));

		const mid = await h.midApply('1', 'listTags', { limit: 1 });
		expect(mid.partial.total).toBeGreaterThan(before);
		expect(mid.online).toEqual({ error: 'the library is being updated on this device' });
		expect(mid.offline).toEqual({ error: 'the library is not on this device' });
		await h.idle();
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(2);
		expect(await h.cursor('1', 'library')).toBe(BASE + LARGE);
		expect(await total('listTags')).toBe(before);
		expect(await dbs()).toHaveLength(1);
	});

	it('a full device during an apply keeps the copy, and a later pull finishes it', async () => {
		await started('1');
		await grown();
		await h.api.setFeed('1', [tag(BASE + 1, '90', 'Rock')], BASE + 1);
		await h.failNextCommit('database or disk is full');
		await h.message(libraryChanged(BASE + 1));
		await h.idle();
		expect(await h.reported()).toMatchObject([{ quota: true }]);
		expect(await h.libraries()).toEqual(['1']);
		expect(await dbs()).toHaveLength(1);
		expect(await h.onDevice('1')).toBe(false);
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(1);

		await h.message(libraryChanged(BASE + 1));
		await h.idle();
		expect(await h.onDevice('1')).toBe(true);
		expect(await tagName('90')).toBe('Rock');
		expect(await h.cursor('1', 'library')).toBe(BASE + 1);
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(1);
	});

	it('a full device part-way through a library apply keeps the copy unread though the account feed then applies', async () => {
		await started('1');
		await grown(100 * LARGE);
		await h.api.setFeed('1', largeFeed(), BASE + LARGE);
		// Full once the first chunk is in.
		await h.failNextCommit('database or disk is full', 1);
		await h.message(libraryChanged(BASE + LARGE));
		await h.idle();
		expect(await h.onDevice('1')).toBe(false);

		// The user's own change applies in full; the library's is still part-way.
		const mix = { ...roadTrip, position: accountHead + 1, id: '505' };
		mix.rows = { playlists: [{ ...roadTrip.rows.playlists[0], id: '505', title: 'Mix' }] };
		await h.api.setAccount([...playlists, elsewhere, mix], accountHead + 1);
		await h.message({ type: 'accountChanged', position: accountHead + 1 });
		await h.idle();
		expect(await h.onDevice('1')).toBe(false);

		await h.message(libraryChanged(BASE + LARGE));
		await h.idle();
		expect(await h.onDevice('1')).toBe(true);
		expect(await h.cursor('1', 'library')).toBe(BASE + LARGE);
	});

	it('a copy whose server moved to another schema version answers only offline', async () => {
		await started('1');
		// Three changes are more than a tenth of the library, so its snapshot is asked for.
		const more = [tag(11, '91', 'Jazz'), tag(12, '92', 'Soul'), tag(13, '93', 'Folk')];
		await h.api.setFeed('1', more, 13);
		await h.api.setSchema(99);
		await h.message(libraryChanged(13));
		await h.idle();
		expect(await h.reported()).toHaveLength(1);
		expect(await h.libraries()).toEqual(['1']);
		await expect(total('listTracks')).rejects.toThrow(/being updated/);
		expect(await h.query('1', 'listTracks', { limit: 1 }, true)).toMatchObject({ total: SHOWN });
	});

	it('a snapshot of another schema version is not imported, and is not asked for again', async () => {
		await serve('1');
		await h.api.setSchema(99);
		await h.start();
		await h.idle();
		expect(await h.libraries()).toEqual([]);
		expect(await h.files()).toEqual([]);
		expect(await h.reported()).toHaveLength(1);

		await h.message(hello);
		await h.message(libraryChanged(POSITION + 1));
		await h.message({ type: 'accountChanged', position: accountHead + 1 });
		await h.idle();
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(1);
		expect(await h.reported()).toHaveLength(1);
	});

	it('pulls on hello', async () => {
		await started('1');
		await h.api.setFeed('1', [tag(11, '90', 'Rock')], 11);
		await h.message(hello);
		await h.idle();
		expect(await tagName('90')).toBe('Rock');
	});

	it('device search equals the golden server results', async () => {
		await started('1');
		await noLyricsMissed('1');
		// Recipes first, so a search recipe is what builds the index.
		const searches = [
			...recipeCases.filter((c) => c.params.recipe?.type === 'search'),
			...searchCases
		];
		expect(searches.length).toBeGreaterThan(10);
		for (const golden of searches)
			expect(await answer('1', golden.query, golden.params), JSON.stringify(golden.params)).toEqual(
				golden.answer
			);
	});

	it('a section searched first, on a device with no index yet, builds it and answers as the server does', async () => {
		await started('1');
		expect(await h.indexed('1')).toBe(false);
		// A tab's first page, ranked, as a tab opened offline after a reload asks for it.
		const [golden] = searchCases.filter(
			(c) => c.query === 'searchSection' && !('error' in c.answer) && !('sort' in c.params)
		);
		expect(await answer('1', golden.query, golden.params), JSON.stringify(golden.params)).toEqual(
			golden.answer
		);
		expect(await h.indexed('1')).toBe(true);
	});

	it('a lyrics section builds no names index for it', async () => {
		await started('1');
		await noLyricsMissed('1');
		const [golden] = searchCases.filter(
			(c) =>
				c.query === 'searchSection' &&
				(c.params as { section?: string }).section === 'lyrics' &&
				!('error' in c.answer)
		);
		expect(await answer('1', golden.query, golden.params)).toEqual(golden.answer);
		expect(await h.indexed('1')).toBe(false);
	});

	it('a read of another library during an index build waits at most one slice, and the worker says it is busy throughout', async () => {
		await started('1', '2');
		await h.sliceIndexBy(1);
		const read = await h.readDuringBuild('1', '2', 'listTracks', { limit: 1 });
		// Answered before the build's next slice began, while its index was not yet built.
		expect(read).toEqual({ steps: 3, indexed: false, heavy: true });
		expect((await h.builds()).steps).toBeGreaterThan(10);
		expect(await h.indexed('1')).toBe(true);
		// After the two installs', one stretch for the whole build.
		expect((await h.heavy()).slice(4)).toEqual([true, false]);
	});

	it('an index built a few documents at a time answers as the golden server does', async () => {
		await started('1');
		await noLyricsMissed('1');
		await h.sliceIndexBy(1);
		for (const golden of searchCases)
			expect(await answer('1', golden.query, golden.params), JSON.stringify(golden.params)).toEqual(
				golden.answer
			);
		expect((await h.builds()).steps).toBeGreaterThan(10);
	});

	it('a commit to the library during an index build restarts the build, and the index has what the commit brought', async () => {
		await started('1');
		await h.sliceIndexBy(1);
		const search = h.query('1', 'search', { q: 'zebra', sectionLimit: 5 });
		await expect.poll(async () => (await h.builds()).steps).toBeGreaterThan(3);
		await h.api.setFeed('1', [album(POSITION + 1, '900', 'Zebra Crossing')], POSITION + 1);
		await h.message(libraryChanged(POSITION + 1));
		const found = (await search) as { sections: unknown[] };
		expect(found.sections.length).toBe(1);
		expect((await h.builds()).begins).toBe(2);
		// Busy while it builds, not while it waits for the commit to end.
		expect(await h.heavy()).toEqual([true, false, true, false, true, false]);
	});

	it('two libraries searched at once with no index of either both answer', async () => {
		await started('1', '2');
		const search = (library: string) =>
			h.query(library, 'search', { q: 'a', sectionLimit: 5 }, true);
		const answers = Promise.all([search('1'), search('2')]);
		const timeout = new Promise((resolve) => setTimeout(() => resolve('timed out'), 5000));
		expect(await Promise.race([answers, timeout])).not.toBe('timed out');
	});

	it('a library signed out during its index build answers nothing, and the build stops', async () => {
		await started('1');
		await h.sliceIndexBy(1);
		const search = h.query('1', 'search', { q: 'a', sectionLimit: 5 }, true);
		const rejected = expect(search).rejects.toThrow('the library is not on this device');
		await expect.poll(async () => (await h.builds()).steps).toBeGreaterThan(3);
		await h.signOut();
		await rejected;
		const { steps } = await h.builds();
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect((await h.builds()).steps).toBe(steps);
		expect(await h.reported()).toEqual([]);
	});

	it('a build that a large apply interrupts begins again once, when the apply is over, not at every slice', async () => {
		await started('1');
		await grown(100 * LARGE);
		await h.sliceIndexBy(1);
		const search = h.query('1', 'search', { q: 'a', sectionLimit: 5 }, true);
		await expect.poll(async () => (await h.builds()).steps).toBeGreaterThan(3);
		await h.api.setFeed('1', largeFeed(), BASE + LARGE);
		await h.message(libraryChanged(BASE + LARGE));
		await search;
		expect((await h.builds()).begins).toBe(2);
	});

	it('a search finds what a catch-up added once the index is rebuilt', async () => {
		await started('1');
		const found = async () =>
			(
				(await h.query('1', 'search', { q: 'zebra', sectionLimit: 5 })) as {
					sections: unknown[];
				}
			).sections.length;
		expect(await found()).toBe(0);
		await h.api.setFeed('1', [album(POSITION + 1, '900', 'Zebra Crossing')], POSITION + 1);
		await h.message(libraryChanged(POSITION + 1));
		await h.idle();
		await expect.poll(async () => await found(), { timeout: 5000 }).toBe(1);
	});

	it("keeps one search index: building another library's lets the first go", async () => {
		await started('1', '2');
		const search = (library: string) => h.query(library, 'search', { q: 'a', sectionLimit: 5 });
		expect(await h.indexed('1')).toBe(false);
		await search('1');
		expect(await h.indexed('1')).toBe(true);
		await search('2');
		expect(await h.indexed('2')).toBe(true);
		expect(await h.indexed('1')).toBe(false);
		// The file itself holds none any more, not only the sync's record of it.
		await expect(h.queryAs('1', '1', 'search', { q: 'a', sectionLimit: 5 })).rejects.toThrow(
			'search index is not built'
		);
		await search('1');
		expect(await h.indexed('1')).toBe(true);
	});

	it("a changed library's rebuild is dropped when another library's index replaced it meanwhile", async () => {
		await started('1', '2');
		await h.query('1', 'search', { q: 'a', sectionLimit: 5 });
		await h.api.setFeed('1', [album(POSITION + 1, '900', 'Zebra Crossing')], POSITION + 1);
		await h.message(libraryChanged(POSITION + 1));
		await h.idle();
		// Past the rebuild's spacing, so the search of 1 schedules one, which 2's build overtakes.
		await new Promise((resolve) => setTimeout(resolve, 200));
		await h.searchTogether(['1', '2']);
		expect(await h.indexed('2')).toBe(true);
		expect(await h.indexed('1')).toBe(false);
	});

	it('builds a search index ahead of the first search when asked, and skips a library not on the device', async () => {
		await started('1');
		expect(await h.indexed('1')).toBe(false);
		await h.prepareIndex('9');
		await h.prepareIndex('1');
		await expect.poll(() => h.indexed('1'), { timeout: 5000 }).toBe(true);
		expect(await h.reported()).toEqual([]);
	});
});

describe('the device’s own writes', () => {
	/** When the writes were made, which a replay makes them at again. */
	const at = 1_700_000_000_000;
	/** A like of track 1001, which is not in Liked Songs. */
	const like = { id: 'm1/0', name: 'like', args: { trackId: '1001', likedId: '9001' }, at };
	/** A hide of track 1002, which is not hidden. */
	const hide = { id: 'm2/0', name: 'hide', args: { trackId: '1002' }, at };
	/** A rename of Road Trip made at `version`. */
	const rename = (version: number) => ({
		id: 'm3/0',
		name: 'editPlaylist',
		args: { playlistId: '501', baseVersion: version, title: 'Mine' },
		at
	});
	type Items = { items: { id?: string; title?: string; track?: { id: string } }[] };
	/** Road Trip as the device has it. */
	const roadTrip501 = async () =>
		(await h.query('1', 'getPlaylist', { playlistId: '501' })) as {
			version: number;
			title: string;
		};
	/** The IDs of a playlist's tracks as the device lists them. */
	const itemsOf = async (playlistId: string) =>
		((await h.query('1', 'listPlaylistItems', { playlistId, limit: 100 })) as Items).items.map(
			(item) => item.track?.id
		);
	/** Whether the like, the hide and the rename each show on every list of the device that has them. */
	async function shown() {
		const track = (await h.query('1', 'getTrack', { trackId: '1001' })) as { liked: boolean };
		const hidden = (await h.query('1', 'listHiddenTracks', {})) as Items;
		const tracks = (await h.query('1', 'listTracks', { limit: 100 })) as Items;
		const lists = (await h.query('1', 'listPlaylists', {})) as Items;
		return {
			liked: track.liked && (await itemsOf('500')).includes('1001'),
			hidden:
				hidden.items.some((t) => t.id === '1002') && !tracks.items.some((t) => t.id === '1002'),
			renamed: (await roadTrip501()).title === 'Mine' && lists.items.some((p) => p.title === 'Mine')
		};
	}
	const all = { liked: true, hidden: true, renamed: true };
	const none = { liked: false, hidden: false, renamed: false };

	/** Serves `changes` after the account feed's head, moving it on, and has the device pull them. */
	let head = accountHead;
	let feed: Record<string, unknown>[] = [];
	async function account(...changes: Record<string, unknown>[]) {
		feed = [...feed, ...changes.map((change, i) => ({ ...change, position: head + 1 + i }))];
		head += changes.length;
		await h.api.setAccount([...playlists, elsewhere, ...feed] as typeof playlists, head);
		await h.message({ type: 'accountChanged', position: head });
		await h.idle();
	}
	beforeEach(() => {
		head = accountHead;
		feed = [];
	});

	it('shows a pending like, hide and playlist edit on every list, through a feed apply and a new snapshot', async () => {
		await started('1');
		expect(await shown()).toEqual(none);
		const calls = [like, hide, rename((await roadTrip501()).version)];
		await h.setLog('1', calls);
		await h.mutate('1', calls);
		expect(await shown()).toEqual(all);
		// Asked again, as a tab adopting it would: nothing is made twice.
		await h.mutate('1', calls);
		expect(await h.applied('1')).toBe(3);

		// The server's rows for the same Liked Songs, as another device liked a track meanwhile.
		const liked = structuredClone(playlists[0]);
		const row = liked.rows.playlists[0] as { version: number; track_count: number };
		row.version += 1;
		row.track_count += 1;
		const item = {
			op: 'upsert',
			kind: 'playlistItem',
			id: '500',
			key: 50,
			rows: {
				playlist_items: [
					{ added_at: 9000, key: 50, library_id: '1', playlist_id: '500', track_id: '1005' }
				]
			}
		};
		await account(liked, item);
		expect(await shown()).toEqual(all);
		expect(await itemsOf('500')).toEqual(['1001', '1005', '1003']);

		// A catch-up too large for the feed, so a new snapshot replaces the file.
		const more = [tag(12, '91', 'Jazz'), tag(13, '92', 'Soul'), tag(14, '93', 'Folk')];
		await h.api.setFeed('1', more, 14);
		await h.api.setPosition('1', 14);
		await h.message(libraryChanged(14));
		await h.idle();
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(2);
		expect(await shown()).toEqual(all);
		expect(await h.applied('1')).toBe(3);
	});

	it('takes back an append sent before the server’s rows of it arrive, so it is there once', async () => {
		await started('1');
		const before = await itemsOf('501');
		const append = {
			id: 'm4/0',
			name: 'appendToPlaylist',
			args: { playlistId: '501', items: ['1005'] },
			at
		};
		await h.setLog('1', [append]);
		await h.mutate('1', [append]);
		expect(await itemsOf('501')).toEqual([...before, '1005']);

		// Sent: it leaves the log, and the account feed brings what the server made of it.
		await h.setLog('1', []);
		const playlist = structuredClone(roadTrip);
		const row = playlist.rows.playlists[0] as { version: number; track_count: number };
		row.version += 1;
		row.track_count += 1;
		const item = {
			op: 'upsert',
			kind: 'playlistItem',
			id: '501',
			key: 900,
			rows: {
				playlist_items: [
					{ added_at: 9000, key: 900, library_id: '1', playlist_id: '501', track_id: '1005' }
				]
			}
		};
		await account(playlist, item);
		expect(await itemsOf('501')).toEqual([...before, '1005']);
		expect(await h.applied('1')).toBe(0);
	});

	it('makes an append once whose server rows came while it was still in the log', async () => {
		await started('1');
		const before = await itemsOf('501');
		const { version } = await roadTrip501();
		const append = {
			id: 'm4/0',
			name: 'appendToPlaylist',
			args: { playlistId: '501', items: ['1005'] },
			at
		};
		await h.setLog('1', [append]);
		await h.mutate('1', [append]);

		// The server applied it, and the feed brings its rows before its answer leaves the log, so
		// the replay makes it again over them.
		const playlist = structuredClone(roadTrip);
		const row = playlist.rows.playlists[0] as { version: number; track_count: number };
		row.version = version + 1;
		row.track_count += 1;
		const item = {
			op: 'upsert',
			kind: 'playlistItem',
			id: '501',
			key: 900,
			rows: {
				playlist_items: [
					{ added_at: 9000, key: 900, library_id: '1', playlist_id: '501', track_id: '1005' }
				]
			}
		};
		await account(playlist, item);
		expect(await itemsOf('501')).toEqual([...before, '1005', '1005']);

		// Its answer, at the server's version, leaves the log.
		await h.setLog('1', []);
		await h.confirmed('1', '501', version + 1);
		expect(await itemsOf('501')).toEqual([...before, '1005']);
		expect((await roadTrip501()).version).toBe(version + 1);
		// Answered with nothing made twice, it takes nothing back.
		const announced = (await h.changes()).length;
		await h.confirmed('1', '501', version + 1);
		expect((await h.changes()).length).toBe(announced);
	});

	it('makes an append once whose server rows came before its answer, through later rebases too', async () => {
		await started('1');
		const before = await itemsOf('501');
		const { version } = await roadTrip501();
		const append = {
			id: 'm4/0',
			name: 'appendToPlaylist',
			args: { playlistId: '501', items: ['1005'] },
			at
		};
		await h.setLog('1', [append]);
		await h.mutate('1', [append]);
		const playlist = structuredClone(roadTrip);
		const row = playlist.rows.playlists[0] as { version: number; track_count: number };
		row.version = version + 1;
		row.track_count += 1;
		const item = {
			op: 'upsert',
			kind: 'playlistItem',
			id: '501',
			key: 900,
			rows: {
				playlist_items: [
					{ added_at: 9000, key: 900, library_id: '1', playlist_id: '501', track_id: '1005' }
				]
			}
		};
		await account(playlist, item);
		expect(await itemsOf('501')).toEqual([...before, '1005', '1005']);

		// Answered, as the sender tells the device, so the copy made over the feed's rows is kept as
		// answered; the check of its version drops it, and a later rebase does not make it again.
		await h.answered('1', [append]);
		await h.setLog('1', []);
		await h.confirmed('1', '501', version + 1);
		expect(await itemsOf('501')).toEqual([...before, '1005']);
		await h.rebase('1');
		expect(await itemsOf('501')).toEqual([...before, '1005']);
	});

	it('makes nothing of an answer told after the feed brought the write, as from a tab closing', async () => {
		await started('1');
		const before = await itemsOf('501');
		const { version } = await roadTrip501();
		const append = {
			id: 'm4/0',
			name: 'appendToPlaylist',
			args: { playlistId: '501', items: ['1005'] },
			at
		};
		await h.setLog('1', [append]);
		await h.mutate('1', [append]);
		// It left the log, and the feed brought the server's rows before the device heard the answer.
		await h.setLog('1', []);
		const playlist = structuredClone(roadTrip);
		const row = playlist.rows.playlists[0] as { version: number; track_count: number };
		row.version = version + 1;
		row.track_count += 1;
		const item = {
			op: 'upsert',
			kind: 'playlistItem',
			id: '501',
			key: 900,
			rows: {
				playlist_items: [
					{ added_at: 9000, key: 900, library_id: '1', playlist_id: '501', track_id: '1005' }
				]
			}
		};
		await account(playlist, item);
		await h.answered('1', [append]);
		await h.rebase('1');
		expect(await itemsOf('501')).toEqual([...before, '1005']);
		expect(await h.applied('1')).toBe(0);
	});

	it('takes nothing back of an append answered at the version the device made it to', async () => {
		await started('1');
		const before = await itemsOf('501');
		const { version } = await roadTrip501();
		const append = {
			id: 'm4/0',
			name: 'appendToPlaylist',
			args: { playlistId: '501', items: ['1005'] },
			at
		};
		await h.setLog('1', [append]);
		await h.mutate('1', [append]);
		// Answered before the feed brought its rows, at the version the device's copy is at.
		await h.setLog('1', []);
		const announced = (await h.changes()).length;
		await h.confirmed('1', '501', version + 1);
		expect(await itemsOf('501')).toEqual([...before, '1005']);
		expect(await h.applied('1')).toBe(1);
		expect((await h.changes()).length).toBe(announced);
	});

	it('deals with an append’s answer only once an apply under way is over', async () => {
		await largeCatchUp();
		expect(await h.confirmedMidApply('1', '501', 1)).toBe(false);
		await h.idle();
	});

	it('tells the page a recent search changed, and nothing a list shows', async () => {
		await started('1');
		const search = {
			id: 'm9/0',
			name: 'recordSearch',
			args: { id: '9101', query: 'Help' },
			at
		};
		await h.mutate('1', [search]);
		expect((await h.changedKinds()).at(-1)).toEqual(['searches']);
		const listed = (await h.query('1', 'listRecentSearches', {})) as { items: { query: string }[] };
		expect(listed.items.map((s) => s.query)).toEqual(['Help', 'Signal', 'Abbey']);
	});

	it('tells the page the kinds of rows a write changed, as the shared code reports them', async () => {
		await started('1');
		await h.mutate('1', [hide]);
		const likeHidden = { ...like, id: 'm5/0', args: { trackId: '1002' } };
		await h.mutate('1', [likeHidden]);
		// The like unhid it, so lists that leave hidden songs out are told too.
		expect([...(await h.changedKinds()).at(-1)!].sort()).toEqual(['hidden', 'liked', 'playlists']);
	});

	it('tells the page what it took back of a write that left the log unsent', async () => {
		await started('1');
		await h.setLog('1', [hide]);
		await h.mutate('1', [hide]);
		const announced = (await h.changedKinds()).length;
		await h.setLog('1', []);
		await h.rebase('1');
		expect((await shown()).hidden).toBe(false);
		const kinds = await h.changedKinds();
		expect(kinds).toHaveLength(announced + 1);
		expect([...kinds.at(-1)!].sort()).toEqual(['hidden', 'liked', 'playlists', 'searches']);
	});

	it('leaves the device’s own writes alone through a library feed, a sent one not yet in a feed too', async () => {
		await started('1');
		await grown();
		const before = await itemsOf('501');
		const append = {
			id: 'm4/0',
			name: 'appendToPlaylist',
			args: { playlistId: '501', items: ['1005'] },
			at
		};
		await h.setLog('1', [append]);
		await h.mutate('1', [append]);
		// Answered, and not yet in the account feed.
		await h.setLog('1', []);
		await h.api.setFeed('1', [tag(BASE + 1, '90', 'Rock')], BASE + 1);
		await h.message(libraryChanged(BASE + 1));
		await h.idle();
		expect(await tagName('90')).toBe('Rock');
		expect(await itemsOf('501')).toEqual([...before, '1005']);
		expect(await h.applied('1')).toBe(1);
	});

	it('keeps showing a write the server answered through rebases and a restart, until the account feed brings it', async () => {
		await started('1');
		await h.setLog('1', [like]);
		await h.mutate('1', [like]);
		// Answered, so it leaves the log, and no feed has come.
		await h.answered('1', [like]);
		await h.setLog('1', []);
		await h.rebase('1');
		expect((await shown()).liked).toBe(true);
		await h.stop();
		await h.start();
		await h.idle();
		await h.rebase('1');
		expect((await shown()).liked).toBe(true);

		// The feed brings the server's rows of it: it is there once, and nothing is kept to make again.
		const liked = structuredClone(playlists[0]);
		const row = liked.rows.playlists[0] as { version: number; track_count: number };
		row.version += 1;
		row.track_count += 1;
		const item = {
			op: 'upsert',
			kind: 'playlistItem',
			id: '500',
			key: 1,
			rows: {
				playlist_items: [
					{ added_at: at, key: 1, library_id: '1', playlist_id: '500', track_id: '1001' }
				]
			}
		};
		await account(liked, item);
		expect((await itemsOf('500')).filter((id) => id === '1001')).toHaveLength(1);
		expect(await h.applied('1')).toBe(0);
		await h.rebase('1');
		expect((await itemsOf('500')).filter((id) => id === '1001')).toHaveLength(1);
	});

	it('keeps showing a write answered while a page of the account feed was asked for, which the page predates', async () => {
		await started('1');
		await h.setLog('1', [like]);
		await h.mutate('1', [like]);
		// A rename of Road Trip on the server: the page asked for brings it alone.
		const renamed = structuredClone(roadTrip);
		const playlist = renamed.rows.playlists[0] as { version: number; title: string };
		playlist.version += 1;
		playlist.title = 'Theirs';
		await h.api.setAccount(
			[...playlists, elsewhere, { ...renamed, position: accountHead + 1 }] as typeof playlists,
			accountHead + 1
		);
		await h.api.hold('/me/changes');
		await h.message({ type: 'accountChanged', position: accountHead + 1 });
		await expect.poll(() => h.api.holding()).toBe(true);

		// The like is answered meanwhile: on the server after the page was read, and out of the log.
		const liked = structuredClone(playlists[0]);
		const row = liked.rows.playlists[0] as { version: number; track_count: number };
		row.version += 1;
		row.track_count += 1;
		const item = {
			op: 'upsert',
			kind: 'playlistItem',
			id: '500',
			key: 1,
			rows: {
				playlist_items: [
					{ added_at: at, key: 1, library_id: '1', playlist_id: '500', track_id: '1001' }
				]
			}
		};
		await h.answered('1', [like]);
		await h.setLog('1', []);
		await h.api.setAccount(
			[
				...playlists,
				elsewhere,
				{ ...renamed, position: accountHead + 1 },
				{ ...liked, position: accountHead + 2 },
				{ ...item, position: accountHead + 3 }
			] as typeof playlists,
			accountHead + 3
		);
		await h.api.release();
		await h.idle();
		expect((await roadTrip501()).title).toBe('Theirs');
		expect((await shown()).liked).toBe(true);
		expect((await itemsOf('500')).filter((id) => id === '1001')).toHaveLength(1);
	});

	it('shows a write answered while its library was downloaded, which Offline and downloads asked for predate', async () => {
		// Made with the library not on the device, so the download is what makes it, from the log.
		await serve('1');
		await h.setLog('1', [like]);
		await h.api.hold('/me/changes');
		await h.start();
		await expect.poll(() => h.api.holding()).toBe(true);

		// The like is answered meanwhile: on the server after the page was read, and out of the log
		// before the download reads it. No device is told, as none holds the library yet.
		const liked = structuredClone(playlists[0]);
		const row = liked.rows.playlists[0] as { version: number; track_count: number };
		row.version += 1;
		row.track_count += 1;
		const item = {
			op: 'upsert',
			kind: 'playlistItem',
			id: '500',
			key: 1,
			rows: {
				playlist_items: [
					{ added_at: at, key: 1, library_id: '1', playlist_id: '500', track_id: '1001' }
				]
			}
		};
		await h.setLog('1', []);
		await h.api.setAccount(
			[
				...playlists,
				elsewhere,
				{ ...liked, position: accountHead + 1 },
				{ ...item, position: accountHead + 2 }
			] as typeof playlists,
			accountHead + 2
		);
		await h.api.release();
		await h.idle();
		expect((await shown()).liked).toBe(true);
		expect((await itemsOf('500')).filter((id) => id === '1001')).toHaveLength(1);
	});

	it('makes the log again in a few transactions, not one each', async () => {
		await started('1');
		const calls = Array.from({ length: 200 }, (_, i) => ({
			id: `m${i}/0`,
			name: i % 2 ? 'unlike' : 'like',
			args: { trackId: '1001' },
			at
		}));
		await h.setLog('1', calls);
		await h.rebase('1');
		const batches = await h.batches();
		expect(batches.reduce((sum, n) => sum + n, 0)).toBe(200);
		expect(batches.length).toBeLessThanOrEqual(4);
		expect(await h.applied('1')).toBe(200);
	});

	it('makes a write asked for during an apply only once the apply is over', async () => {
		await largeCatchUp();
		expect(await h.mutateMidApply('1', [hide])).toBe(false);
		await h.idle();
		expect((await shown()).hidden).toBe(true);
		expect(await h.applied('1')).toBe(1);
	});

	it('takes back a write that left the log unsent, and makes the rest again', async () => {
		await started('1');
		const calls = [like, hide];
		await h.setLog('1', calls);
		await h.mutate('1', calls);
		// The hide was refused: it leaves the log, and the device is asked to take it back.
		await h.setLog('1', [like]);
		await h.rebase('1');
		expect(await shown()).toEqual({ liked: true, hidden: false, renamed: false });
		expect(await h.applied('1')).toBe(1);
	});

	it('makes on a start what the log holds that the file does not, and takes back what it does not', async () => {
		await started('1');
		await h.setLog('1', [hide]);
		await h.mutate('1', [hide]);
		// Closed; meanwhile the hide was answered, and a like was made in a tab with no worker.
		await h.stop();
		await h.setLog('1', [like]);
		await h.start();
		await h.idle();
		await expect.poll(async () => (await shown()).liked).toBe(true);
		expect((await shown()).hidden).toBe(false);
	});

	it('leaves unshown a write the device refuses on replay, and shows the others', async () => {
		await started('1');
		const stale = rename((await roadTrip501()).version - 1);
		await h.setLog('1', [stale, like]);
		await h.rebase('1');
		expect(await shown()).toEqual({ liked: true, hidden: false, renamed: false });
		expect(await h.applied('1')).toBe(1);
	});

	it('makes nothing of a library not on the device, and makes the log’s writes as it arrives', async () => {
		await serve('1');
		await h.setLog('1', [like]);
		await h.start();
		await h.idle();
		expect((await shown()).liked).toBe(true);
		expect(await h.applied('1')).toBe(1);
	});
});

describe('the sidecar', () => {
	/** Library 1's sidecar for the account the tests sign in as. */
	const SIDECAR = 'dl-1-1.db';
	/** The names in the pool, sorted. */
	const files = async () => (await h.files()).sort();
	/** Has library 1's server feed fall behind the device's, so the device downloads it again. */
	const expire = async () => {
		await h.api.setPosition('1', 5);
		await h.api.setFeed('1', [], 5);
		await h.message(libraryChanged(POSITION + 1));
		await h.idle();
	};

	it('is attached to every library on the device, and a write to it adds no file to the pool', async () => {
		await started('1', '2');
		expect(await h.sidecars()).toEqual({ '1': 'ok', '2': 'ok' });
		const before = await files();
		expect(before).toEqual(expect.arrayContaining([SIDECAR, 'dl-1-2.db']));

		await h.pin('1', 'album', '101');
		expect(await files()).toEqual(before);
		expect(await h.pinless('1')).toBe(false);
		expect(await h.pinless('2')).toBe(true);
	});

	it('keeps a pin through a snapshot swap, the old file letting go of it before the new one attaches it', async () => {
		await started('1');
		await h.pin('1', 'track', '1001');
		const seen = (await h.connected()).length;
		await expire();

		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(2);
		expect((await h.connected()).slice(seen)).toEqual(['free', 'attach']);
		expect(await h.sidecars()).toEqual({ '1': 'ok' });
		expect(await h.pinless('1')).toBe(false);
		expect(await files()).toEqual(expect.arrayContaining([SIDECAR, 'lib-1-2.db']));
		expect(await h.reported()).toEqual([]);
	});

	it('keeps its pins when a damaged library file is downloaded again', async () => {
		await started('1');
		await h.pin('1', 'album', '101');
		await h.damage('1');
		await expect(h.query('1', 'listTracks', {})).rejects.toThrow(/malformed/);
		await h.idle();

		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(2);
		expect(await h.sidecars()).toEqual({ '1': 'ok' });
		expect(await h.pinless('1')).toBe(false);
		expect(await h.downloadsLost()).toEqual([]);
	});

	it('keeps its pins when a library file it cannot trust is deleted at the start', async () => {
		await started('1');
		await h.pin('1', 'album', '101');
		await h.stop();
		const [file] = await dbs();
		await h.run(file, ['PRAGMA user_version = 1']);
		await h.start();
		await h.idle();

		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(2);
		expect(await h.pinless('1')).toBe(false);
	});

	it('damaged, is replaced with an empty one and reported, and its library is not downloaded again', async () => {
		await started('1', '2');
		await h.pin('1', 'album', '101');
		await h.pin('2', 'album', '101');
		// The download engine a pin starts is over before the damage, so the read finds it first.
		await h.idle();
		await h.putAudio('1', '1001');
		await h.putAudio('2', '1001');
		await h.damageSidecar('1');
		await expect(h.query('1', 'listTracks', {})).rejects.toThrow(/malformed/);
		await h.idle();

		expect(await h.downloadsLost()).toEqual(['1']);
		expect(await h.hasAudio('1', '1001')).toBe(false);
		expect(await h.hasAudio('2', '1001')).toBe(true);
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(1);
		expect(await h.sidecars()).toEqual({ '1': 'ok', '2': 'ok' });
		expect(await h.pinless('1')).toBe(true);
		expect(await h.pinless('2')).toBe(false);
		expect(await total('listTracks')).toBe(SHOWN);
		expect(await h.reported()).toEqual([]);
	});

	it('damaged, found by a pull, is replaced and both feeds caught up', async () => {
		await started('1');
		await h.putAudio('1', '1001');
		await h.damageSidecar('1');
		await h.api.setFeed('1', [tag(BASE, '99', 'Late')], BASE);
		const renamed = { ...roadTrip.rows.playlists[0], title: 'Long Drive' };
		await h.api.setAccount(
			[...playlists, { ...roadTrip, position: accountHead + 1, rows: { playlists: [renamed] } }],
			accountHead + 1
		);
		await h.message(hello);
		await h.idle();

		expect(await h.downloadsLost()).toEqual(['1']);
		expect(await tagName('99')).toBe('Late');
		expect(await h.query('1', 'getPlaylist', { playlistId: '501' })).toMatchObject({
			title: 'Long Drive'
		});
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(1);
		expect(await h.reported()).toEqual([]);
	});

	it('of a newer version is left on disk as it is, and its library answers', async () => {
		await started('1');
		await h.stop();
		await h.onSidecar(SIDECAR, ['PRAGMA s.user_version = 99']);
		await h.start();
		await h.idle();

		expect(await h.sidecars()).toEqual({ '1': 'newer' });
		expect(await total('listTracks')).toBe(SHOWN);
		await h.stop();
		expect(await h.onSidecar(SIDECAR, [])).toBe('99');
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(1);
	});

	it('that will not attach leaves its library answering, with its downloads unavailable', async () => {
		await started('1');
		await h.stop();
		// Its tables are there, so they cannot be created again.
		await h.onSidecar(SIDECAR, ['PRAGMA s.user_version = 0']);
		await h.start();
		await h.idle();

		expect(await h.sidecars()).toEqual({ '1': 'failed' });
		expect((await h.states()).at(-1)?.['1'].downloads).toBe('unavailable');
		expect(await total('listTracks')).toBe(SHOWN);
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(1);
		expect(await files()).toContain(SIDECAR);
	});

	it('of garbage bytes is replaced with an empty one and reported once, and its library is not downloaded again', async () => {
		await started('1');
		await h.pin('1', 'album', '101');
		await h.putAudio('1', '1001');
		await h.stop();
		await h.garbleSidecar(SIDECAR);
		await h.start();
		await h.idle();

		await expect.poll(() => h.downloadsLost()).toEqual(['1']);
		expect(await h.sidecars()).toEqual({ '1': 'ok' });
		expect((await h.states()).at(-1)?.['1'].downloads).toBe('ok');
		expect(await h.pinless('1')).toBe(true);
		expect(await total('listTracks')).toBe(SHOWN);
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(1);
		expect(await h.reported()).toEqual([]);
	});

	it('that the store refuses to read is left as it is, and nothing is reported', async () => {
		await started('1');
		await h.pin('1', 'album', '101');
		await h.stop();
		await h.refuseNextAttach();
		await h.start();
		await h.idle();

		expect(await h.sidecars()).toEqual({ '1': 'failed' });
		expect(await total('listTracks')).toBe(SHOWN);
		expect(await h.downloadsLost()).toEqual([]);
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(1);
		// The next start finds the pins where they were.
		await h.stop();
		await h.start();
		await h.idle();
		expect(await h.sidecars()).toEqual({ '1': 'ok' });
		expect(await h.pinless('1')).toBe(false);
		expect(await h.downloadsLost()).toEqual([]);
	});

	it('of a library the account no longer reaches is deleted with it', async () => {
		await started('1', '2');
		await h.api.setLibraries(['1']);
		await h.message({ type: 'accountChanged', position: accountHead + 1 });
		await h.idle();

		expect((await files()).filter((name) => name.startsWith('dl-'))).toEqual([
			SIDECAR,
			`${SIDECAR}-journal`
		]);
	});

	it('is deleted with its library on the server’s own 404 from the feed', async () => {
		await started('1');
		await h.pin('1', 'album', '101');
		await h.api.failAfter('/libraries/1/changes', 0, 404);
		await h.message(libraryChanged(POSITION + 1));
		await h.idle();

		expect(await h.lost()).toEqual(['1']);
		expect(await files()).not.toContain(SIDECAR);
	});

	it('and its pins outlive a 404 from the feed that names no account, as a proxy answers', async () => {
		await started('1');
		await h.pin('1', 'album', '101');
		await h.api.failAfter('/libraries/1/changes', 0, 404, false);
		await h.message(libraryChanged(POSITION + 1));
		await h.idle();

		expect(await h.lost()).toEqual([]);
		expect(await h.libraries()).toEqual(['1']);
		expect(await files()).toContain(SIDECAR);
		expect(await h.pinless('1')).toBe(false);
	});

	it('and its pins outlive a 404 for the snapshot that names no account, as a proxy answers', async () => {
		await started('1');
		await h.pin('1', 'album', '101');
		await h.api.failAfter('/libraries/1/catalog', 0, 404, false);
		await expire();

		expect(await h.lost()).toEqual([]);
		expect(await h.libraries()).toEqual(['1']);
		expect(await files()).toContain(SIDECAR);
		expect(await h.pinless('1')).toBe(false);
	});

	it('has room in the pool, with its journal, beside the files of three libraries while one is downloaded again', async () => {
		await started('1', '2', '3');
		await expire();

		expect(await h.reported()).toEqual([]);
		expect(await h.sidecars()).toEqual({ '1': 'ok', '2': 'ok', '3': 'ok' });
		expect(await files()).toHaveLength(12);
		// Four files a library, two for the import, and a spare.
		expect(await h.capacity()).toBeGreaterThanOrEqual(4 * 3 + 2 + 1);
	});

	it('has that room too beside the sidecars a sign-out kept of libraries it does not hold', async () => {
		const ids = ['40', '41', '42', '43', '44', '45'];
		const kept = ids.map((id) => `dl-1-${id}.db`);
		for (const name of kept) await h.run(name, ['CREATE TABLE t (a)']);
		// Listed, so their sidecars stay, but not downloaded: their snapshots cannot be reached.
		await serve('1', '2', '3', ...ids);
		await h.api.unreachable('/libraries/4');
		await h.start();
		await h.idle();
		await expire();

		expect(await h.reported()).toEqual([]);
		expect(await h.libraries()).toEqual(['1', '2', '3']);
		expect(await files()).toEqual(expect.arrayContaining(kept));
		// Each kept sidecar with its journal.
		expect(await files()).toHaveLength(12 + 2 * kept.length);
		expect(await h.capacity()).toBeGreaterThanOrEqual(4 * 3 + 2 * kept.length + 2 + 1);
	});

	it('and its library are opened as they were by a worker that waits out a pool refused for two seconds', async () => {
		await started('1');
		await h.pin('1', 'album', '101');
		const before = await files();
		await h.pause();
		// The paused worker must not touch the pool again.
		worker.terminate();
		worker = spawn();

		await h.refuseHandles(2000);
		await h.api.setSnapshot(snapshot);
		await serve('1');
		await h.start();
		await h.idle();
		expect(await h.libraries()).toEqual(['1']);
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(0);
		expect(await files()).toEqual(before);
		expect(await h.pinless('1')).toBe(false);
		expect(await h.reported()).toEqual([]);
	});
});

describe('downloads through the library feed', () => {
	/** Has the device pull library 1's feed served as `changes`, up to the last of them. */
	async function pull(...changes: { position: number; [key: string]: unknown }[]) {
		const head = changes.at(-1)!.position;
		await h.api.setFeed('1', changes as never, head);
		await h.message(libraryChanged(head));
		await h.idle();
	}
	/** The golden album 101's tracks the device wants: the others are missing or hidden. */
	const ALBUM_101 = ['1001', '1003'];

	it('a feed page that adds a track to a pinned album marks it wanted', async () => {
		await started('1');
		await grown();
		await h.pin('1', 'album', '101');
		expect(Object.keys(await h.downloadRows('1')).sort()).toEqual(ALBUM_101);

		await pull(track(BASE + 1, '2001', '101', '1001'));
		expect((await h.downloadRows('1'))['2001']).toMatchObject({ wanted: 1, state: 'queued' });
		expect(await h.reported()).toEqual([]);
	});

	it('a reconcile that fails is reported and the library swept, which wants what it missed', async () => {
		await started('1');
		await grown();
		await h.pin('1', 'album', '101');
		const seen = (await h.sidecarWork()).length;
		await h.failNextReconcile('the sidecar is busy');
		await pull(track(BASE + 1, '2001', '101', '1001'));

		expect(await h.reported()).toMatchObject([{ message: 'the sidecar is busy' }]);
		expect((await h.sidecarWork()).slice(seen)).toContain('sweep');
		expect((await h.downloadRows('1'))['2001']).toMatchObject({ wanted: 1 });
	});

	it('an album retitled across two slices, re-created under a new ID and its tracks moved in the next, keeps its pin, its rows and what it wants', async () => {
		await started('1');
		await grown();
		await h.pin('1', 'album', '101');
		await h.sql('1', "UPDATE dl.downloads SET state = 'done', bytes = 10, audio_rev = 0");
		const fillers = Array.from({ length: 48 }, (_, i) => tag(BASE + 1 + i, `${100 + i}`, `T${i}`));
		// An apply's first slice is 50 changes: the album goes in it, its tracks in the next.
		await pull(
			...fillers,
			{ position: BASE + 49, op: 'delete', kind: 'album', id: '101' },
			album(BASE + 50, '105', 'Abbey Road (Remastered)'),
			...['1001', '1002', '1003', '1004'].map((id, i) => track(BASE + 51 + i, id, '105'))
		);

		expect(await h.commits()).toEqual(expect.arrayContaining([50]));
		expect(await h.pins('1')).toEqual({ 'album:105': 0 });
		const rows = await h.downloadRows('1');
		expect(Object.keys(rows).sort()).toEqual(ALBUM_101);
		for (const id of ALBUM_101) expect(rows[id]).toEqual({ wanted: 1, state: 'done', bytes: 10 });
		expect(await h.gonePins()).toEqual([]);
	});

	it('an album re-created over two catch-ups keeps the tracks it moved first waiting, then wanted again', async () => {
		await started('1');
		await grown();
		await h.pin('1', 'album', '101');
		await h.sql('1', "UPDATE dl.downloads SET state = 'done', bytes = 10, audio_rev = 0");
		// The first catch-up moves one track to the new album; the pin's sample, 1001, stays.
		await pull(album(BASE + 1, '105', 'Abbey Road (Remastered)'), track(BASE + 2, '1003', '105'));

		expect(await h.pins('1')).toEqual({ 'album:101': 0 });
		expect((await h.downloadRows('1'))['1003']).toMatchObject({ wanted: 0, state: 'done' });
		const stamp = (await h.unwantedAt('1'))['1003']!;
		expect(stamp).toBeGreaterThan(0);
		expect(stamp).toBeLessThanOrEqual(Date.now());

		// The second moves the rest and deletes the old album: the pin follows its sample.
		await pull(
			{ position: BASE + 3, op: 'delete', kind: 'album', id: '101' },
			...['1001', '1002', '1004'].map((id, i) => track(BASE + 4 + i, id, '105'))
		);
		expect(await h.pins('1')).toEqual({ 'album:105': 0 });
		const rows = await h.downloadRows('1');
		for (const id of ALBUM_101) expect(rows[id]).toEqual({ wanted: 1, state: 'done', bytes: 10 });
		expect(await h.unwantedAt('1')).toEqual({ '1001': null, '1003': null });
		expect(await h.gonePins()).toEqual([]);
	});

	it('a sweep after a failed reconcile stamps what it un-wants with the time, so it waits', async () => {
		await started('1');
		await grown();
		await h.pin('1', 'album', '101');
		await h.sql('1', "UPDATE dl.downloads SET state = 'done', bytes = 10");
		await h.failNextReconcile('busy');
		await pull(album(BASE + 1, '105', 'Abbey Road (Remastered)'), track(BASE + 2, '1003', '105'));

		expect((await h.downloadRows('1'))['1003']).toMatchObject({ wanted: 0 });
		expect((await h.unwantedAt('1'))['1003']).toBeGreaterThan(0);
	});

	it('an unpin’s sweep stamps what it un-wants 0, so the deletion pass takes it at once', async () => {
		await started('1');
		await h.pin('1', 'album', '101');
		await h.sql('1', "UPDATE dl.downloads SET state = 'done', bytes = 10");
		await h.unpin('1', 'album', '101');
		await h.idle();

		expect(await h.downloadRows('1')).toEqual({});
	});

	describe('the deletion pass', () => {
		/** The account's download key, base64 of 32 bytes. */
		const KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1)));
		/** A day, the grace a row a library change un-wanted keeps its file for. */
		const GRACE_MS = 86_400_000;
		/** Library 1 grown, album 101 pinned and its tracks downloaded. */
		async function downloaded() {
			await started('1');
			await grown();
			await h.api.setKey(KEY);
			await h.pin('1', 'album', '101');
			await expect
				.poll(async () => Object.values(await h.downloadRows('1')).map((row) => row.state), {
					timeout: 8000
				})
				.toEqual(['done', 'done']);
		}
		/** The first catch-up of a re-created album: one track moved, the pin's sample left. */
		const firstHalf = () =>
			pull(album(BASE + 1, '105', 'Abbey Road (Remastered)'), track(BASE + 2, '1003', '105'));

		it('a pinned album re-created over two catch-ups, a pass between them, keeps its files and fetches nothing again', async () => {
			await downloaded();
			const fetched = (await h.api.audioRanges()).length;
			const reads = (await h.deletions()).reads;
			await firstHalf();
			expect((await h.deletions()).reads).toBeGreaterThan(reads);
			expect((await h.downloadRows('1'))['1003']).toMatchObject({ wanted: 0, state: 'done' });
			expect(await h.hasAudio('1', '1003')).toBe(true);

			await pull(
				{ position: BASE + 3, op: 'delete', kind: 'album', id: '101' },
				track(BASE + 4, '1001', '105')
			);
			expect(await h.pins('1')).toEqual({ 'album:105': 0 });
			const rows = await h.downloadRows('1');
			for (const id of ALBUM_101) {
				expect(rows[id]).toMatchObject({ wanted: 1, state: 'done' });
				expect(await h.hasAudio('1', id)).toBe(true);
			}
			expect(await h.api.audioRanges()).toHaveLength(fetched);
			expect(await h.reported()).toEqual([]);
		});

		it('takes a track a library change un-wanted once GRACE_MS has passed', async () => {
			await downloaded();
			await firstHalf();
			await h.setClock(GRACE_MS - 60_000);
			await h.message(hello);
			await h.idle();
			expect(await h.hasAudio('1', '1003')).toBe(true);

			await h.setClock(GRACE_MS + 1000);
			await h.message(hello);
			await h.idle();
			expect(await h.hasAudio('1', '1003')).toBe(false);
			expect(Object.keys(await h.downloadRows('1'))).toEqual(['1001']);
			expect(await h.hasAudio('1', '1001')).toBe(true);
		});

		it('takes it at once when the clock is set back before it was un-wanted', async () => {
			await downloaded();
			await firstHalf();
			await h.setClock(-3_600_000);
			await h.message(hello);
			await h.idle();
			expect(await h.hasAudio('1', '1003')).toBe(false);
			expect(Object.keys(await h.downloadRows('1'))).toEqual(['1001']);
		});

		it('is held while a catch-up is part-way, an unpin’s files too, and runs once it is over', async () => {
			await started('1');
			await grown(100 * LARGE);
			await h.pin('1', 'album', '101');
			await h.sql('1', "UPDATE dl.downloads SET state = 'done', bytes = 10, audio_rev = 0");
			await h.putAudio('1', '1001');
			// Full once the first chunk is in.
			await h.failNextCommit('database or disk is full', 1);
			await pull(...largeFeed());
			expect(await h.deletable('1')).toBe(false);

			await h.unpinAsk('1', 'album', '101');
			await h.idle();
			expect(await h.hasAudio('1', '1001')).toBe(true);
			expect(Object.keys(await h.downloadRows('1'))).toContain('1001');

			await h.message(libraryChanged(BASE + LARGE));
			await h.idle();
			expect(await h.hasAudio('1', '1001')).toBe(false);
			expect(await h.downloadRows('1')).toEqual({});
		});
	});

	it('a pin made while a sweep is under way is swept again from the first track', async () => {
		await started('1');
		await h.pin('1', 'track', '1001');
		// Lands once the sweep's only slice has passed the album's tracks.
		await h.pinDuringSweep('1', 'album', '101');
		await h.pin('1', 'track', '1001');

		expect(Object.keys(await h.downloadRows('1')).sort()).toEqual(ALBUM_101);
	});

	it('an album deleted outright has its pin marked gone once the catch-up is over, said once', async () => {
		await started('1');
		await grown();
		await h.pin('1', 'album', '102');
		await pull(
			{ position: BASE + 1, op: 'delete', kind: 'track', id: '1005' },
			{ position: BASE + 2, op: 'delete', kind: 'album', id: '102' }
		);

		expect(await h.pins('1')).toEqual({ 'album:102': 1 });
		expect(await h.gonePins()).toEqual([{ library: '1', kind: 'album', id: '102' }]);
		await pull(tag(BASE + 3, '99', 'Late'));
		expect(await h.gonePins()).toHaveLength(1);
	});

	it('a pin found gone while a sweep is pending is marked gone once the sweep is over', async () => {
		await started('1');
		await grown();
		await h.pin('1', 'album', '102');
		// Asks for a sweep, which waits for the apply.
		await h.failNextReconcile('busy');
		await pull(
			{ position: BASE + 1, op: 'delete', kind: 'track', id: '1005' },
			{ position: BASE + 2, op: 'delete', kind: 'album', id: '102' }
		);

		expect(await h.gonePins()).toEqual([{ library: '1', kind: 'album', id: '102' }]);
	});

	it('an album newly credited to a pinned artist has its tracks wanted', async () => {
		await started('1');
		await grown();
		await h.pin('1', 'artist', '12');
		const golden = library.find((rows) => rows.kind === 'album' && rows.id === '101')!;
		const rows = structuredClone(golden.tables) as unknown as Record<
			string,
			Record<string, unknown>[]
		>;
		rows.album_artists = [{ album_id: '101', artist_id: '12', library_id: '1', position: 0 }];
		await pull({ position: BASE + 1, op: 'upsert', kind: 'album', id: '101', rows });

		expect(await h.downloadRows('1')).toMatchObject({
			'1001': { wanted: 1 },
			'1003': { wanted: 1 }
		});
	});

	it('a sweep asked for during an apply sweeps nothing until the apply is over', async () => {
		await started('1');
		await grown(100 * LARGE);
		await h.pin('1', 'album', '101');
		const seen = (await h.sidecarWork()).length;
		// The first slice's reconcile fails, which asks for a sweep while the apply goes on.
		await h.failNextReconcile('busy');
		await pull(...largeFeed());

		expect((await h.sidecarWork()).slice(seen)).toContain('sweep');
		expect(await h.sweptMidApply()).toBe(0);
	});

	it('a new copy of the library is swept, so its downloads follow what it brings', async () => {
		await started('1');
		await h.pin('1', 'album', '101');
		// What the new copy changes stands in for a sidecar the copy held is out of step with.
		await h.sql('1', 'DELETE FROM dl.downloads');
		// The server's feed falls behind the device's, so the device downloads the library again.
		await h.api.setPosition('1', 5);
		await h.api.setFeed('1', [], 5);
		await h.message(libraryChanged(POSITION + 1));
		await h.idle();

		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(2);
		expect(Object.keys(await h.downloadRows('1')).sort()).toEqual(ALBUM_101);
	});

	it('a worker closed between a slice and its reconcile has it reconciled by the next start', async () => {
		await started('1');
		await grown();
		await h.pin('1', 'album', '101');
		await h.closeAfterCommit();
		await pull(track(BASE + 1, '2001', '101', '1001'));
		await h.start();
		await h.idle();

		expect(await h.cursor('1', 'library')).toBe(BASE + 1);
		expect((await h.downloadRows('1'))['2001']).toMatchObject({ wanted: 1 });
	});

	it('with nothing pinned, a catch-up and a start write nothing to any sidecar and ask for no key', async () => {
		await started('1', '2');
		await h.api.setKey(btoa('k'.repeat(32)));
		await grown();
		const before = [await h.sidecarPages('1'), await h.sidecarPages('2')];
		await h.stop();
		await h.start();
		await h.idle();
		await pull(track(BASE + 1, '2001', '101', '1001'));

		expect((await h.query('1', 'getTrack', { trackId: '2001' })) as object).toMatchObject({
			id: '2001'
		});
		expect([await h.sidecarPages('1'), await h.sidecarPages('2')]).toEqual(before);
		expect(await h.sidecarWork()).toEqual([]);
		expect(await h.api.asked('/me/download-key')).toEqual([]);
		// Each start's engine says once, reading no sidecar, that the device holds nothing.
		const nothing = { active: 0, done: 0, total: 0, bytes: 0, holdsFile: false };
		expect(await h.progress()).toEqual([nothing, nothing]);
	});

	it('damaged in its pages, found by a reconcile, is replaced, and the library is caught up without a new download', async () => {
		await started('1');
		await grown();
		await h.pin('1', 'album', '101');
		await h.idle();
		await h.putAudio('1', '1001');
		await h.damagePins('1');
		const announced = (await h.changes()).length;
		await pull(tag(BASE + 1, '99', 'Late'));

		expect(await h.downloadsLost()).toEqual(['1']);
		expect(await tagName('99')).toBe('Late');
		// The page is told of the tag, which the catch-up after the replacement does not bring again.
		expect((await h.changes()).slice(announced)).toEqual(['1']);
		expect(await h.cursor('1', 'library')).toBe(BASE + 1);
		expect(await h.api.asked('/libraries/1/catalog')).toHaveLength(1);
		expect(await h.pinless('1')).toBe(true);
		expect(await h.reported()).toEqual([]);
	});

	describe('the deletion gate', () => {
		it('is closed through every slice of an apply, its last included, and open once it is over', async () => {
			await started('1');
			await grown(100 * LARGE);
			await h.watchGate('1');
			await pull(...largeFeed());

			const gates = await h.gate();
			expect(gates.length).toBeGreaterThan(1);
			expect(gates).not.toContain(true);
			expect(await h.deletable('1')).toBe(true);
		});

		it('is closed while an apply is left part-way, as by a full device, and open once it is finished', async () => {
			await started('1');
			await grown(100 * LARGE);
			// Full once the first chunk is in.
			await h.failNextCommit('database or disk is full', 1);
			await pull(...largeFeed());
			expect(await h.onDevice('1')).toBe(false);
			expect(await h.deletable('1')).toBe(false);

			await h.message(libraryChanged(BASE + LARGE));
			await h.idle();
			expect(await h.onDevice('1')).toBe(true);
			expect(await h.deletable('1')).toBe(true);
		});

		it('is closed while an account apply is left part-way, and open once it is finished', async () => {
			await started('1');
			const many = Array.from({ length: 80 }, (_, i) => ({
				position: accountHead + 1 + i,
				op: 'upsert',
				kind: 'playlist',
				id: String(600 + i),
				rows: {
					playlists: [{ ...roadTrip.rows.playlists[0], id: String(600 + i), title: 'M' + i }]
				}
			}));
			await h.api.setAccount([...playlists, elsewhere, ...many], accountHead + 80);
			// Full once the first chunk is in.
			await h.failNextCommit('database or disk is full', 1);
			await h.message({ type: 'accountChanged', position: accountHead + 80 });
			await h.idle();
			expect(await h.deletable('1')).toBe(false);

			await h.message({ type: 'accountChanged', position: accountHead + 80 });
			await h.idle();
			expect(await h.deletable('1')).toBe(true);
		});

		it('is closed while a sweep is asked for or under way, and open once it is over', async () => {
			await started('1');
			await h.pin('1', 'album', '101');
			await h.stop();
			const seen = (await h.sidecarWork()).length;
			await h.watchGate('1');
			await h.start();
			await h.idle();

			expect((await h.sidecarWork()).slice(seen)).toContain('sweep');
			expect(await h.gate()).not.toContain(true);
			expect(await h.deletable('1')).toBe(true);
		});

		it('is closed while a write of the device’s own is unanswered, and open once it is answered', async () => {
			await started('1');
			const like = { id: 'm1/0', name: 'like', args: { trackId: '1001', likedId: '9001' }, at: 1 };
			await h.mutate('1', [like]);
			expect(await h.deletable('1')).toBe(false);

			await h.answered('1', [like]);
			expect(await h.deletable('1')).toBe(true);
		});
	});
});

describe('downloads through the account side', () => {
	/** When the writes were made, which a replay makes them at again. */
	const at = 1_700_000_000_000;
	/** A removal of Quiet's first item, track 1003, made on its version 1. */
	const removal = {
		id: 'm1/0',
		name: 'editPlaylist',
		args: { playlistId: '502', baseVersion: 1, ops: [{ op: 'remove', positions: [0] }] },
		at
	};
	/** A deletion of Quiet, named `id`. */
	const deletion = (id: string) => ({
		id,
		name: 'deletePlaylist',
		args: { playlistId: '502' },
		at
	});
	/** A like of track 1001, which is not in Quiet. */
	const like = { id: 'm3/0', name: 'like', args: { trackId: '1001', likedId: '9001' }, at };
	/** The account's recent search 601 again, a change to no playlist and no hide. */
	const search = playlists.find((change) => change.kind === 'recentSearch')!;
	/** Quiet's one track the account sees, which pinning Quiet wants: the other is hidden. */
	const TRACK = '1003';
	/** Whether the device wants `TRACK`: 0 too where an unwanted row holding nothing is gone. */
	const wanted = async () => (await h.downloadRows('1'))[TRACK]?.wanted ?? 0;
	/** The IDs of Quiet's tracks as the device lists them. */
	const quiet = async () =>
		(
			(await h.query('1', 'listPlaylistItems', { playlistId: '502', limit: 100 })) as {
				items: { track?: { id: string } }[];
			}
		).items.map((item) => item.track?.id);

	/** Serves `changes` after the account feed's head, moving it on, and has the device pull them. */
	let head = accountHead;
	async function account(...changes: Record<string, unknown>[]) {
		const stamped = changes.map((change, i) => ({ ...change, position: head + 1 + i }));
		head += changes.length;
		await h.api.setAccount(stamped as typeof playlists, head);
		await h.message({ type: 'accountChanged', position: head });
		await h.idle();
	}
	/** Starts library 1 with Quiet pinned. */
	async function pinned() {
		head = accountHead;
		await started('1');
		await h.pin('1', 'playlist', '502');
		expect(await wanted()).toBe(1);
	}

	it('an account-feed page that removes an item from a pinned playlist un-wants its track', async () => {
		await pinned();
		await account({ op: 'delete', kind: 'playlistItem', id: '502', key: 100 });
		expect(await quiet()).not.toContain(TRACK);
		expect(await wanted()).toBe(0);
	});

	it('an account-feed page that hides a track of a pinned playlist un-wants it', async () => {
		await pinned();
		await account({
			op: 'upsert',
			kind: 'hiddenTrack',
			id: TRACK,
			rows: {
				hidden_tracks: [{ hidden_at: 30, library_id: '1', track_id: TRACK, user_id: '1' }]
			}
		});
		expect(await wanted()).toBe(0);
	});

	it('an account-feed page that deletes a pinned playlist gives its pin up, said once, not again at the next start, and listed as gone', async () => {
		await pinned();
		await account({ op: 'delete', kind: 'playlist', id: '502' });
		expect(await wanted()).toBe(0);
		expect(await h.pins('1')).toEqual({ 'playlist:502': 1 });
		expect(await h.gonePins()).toEqual([{ library: '1', kind: 'playlist', id: '502' }]);

		await h.stop();
		await h.start();
		await h.idle();
		await account(search);
		expect(await h.gonePins()).toHaveLength(1);
		expect(await h.pins('1')).toEqual({ 'playlist:502': 1 });
	});

	it('an account-feed page staged by a worker closed before applying it un-wants its track once applied after a restart', async () => {
		await pinned();
		// One change a page, so the removal is staged while the page after it is still asked for.
		await h.api.setPageSize(1);
		await h.api.hold(`/me/changes?after=${accountHead + 1}&`);
		const pulled = account({ op: 'delete', kind: 'playlistItem', id: '502', key: 100 }, search);
		while (!(await h.api.holding())) await new Promise((resolve) => setTimeout(resolve));
		await h.stop();
		await pulled;
		const asked = (await h.api.asked('/me/changes')).length;

		await h.start();
		await h.idle();
		// The removal was staged: the next worker asks only after it.
		expect((await h.api.asked('/me/changes')).slice(asked)).toEqual([
			`/me/changes?after=${accountHead + 1}&epoch=1&limit=1000`
		]);
		expect(await h.cursor('1', 'account')).toBe(accountHead + 2);
		expect(await quiet()).not.toContain(TRACK);
		expect(await wanted()).toBe(0);
	});

	it('an account-feed page un-wants the track it removes through the rewind and replay of a write of the device’s own', async () => {
		await pinned();
		await h.setLog('1', [like]);
		await h.mutate('1', [like]);
		await account({ op: 'delete', kind: 'playlistItem', id: '502', key: 100 });

		expect(await wanted()).toBe(0);
		expect(
			((await h.query('1', 'getTrack', { trackId: '1001' })) as { liked: boolean }).liked
		).toBe(true);
		expect(await h.applied('1')).toBe(1);
	});

	it('an account-feed page of no playlist wants again the track of a removal it takes back, which left the log unsent', async () => {
		await pinned();
		await h.setLog('1', [removal]);
		await h.mutate('1', [removal]);
		expect(await wanted()).toBe(0);
		// Refused: it leaves the log, and the page comes before the rebase.
		await h.setLog('1', []);
		await account(search);

		expect(await quiet()).toContain(TRACK);
		expect(await wanted()).toBe(1);
	});

	it('an account-feed page of no playlist un-wants the track of a removal the log holds and the file did not', async () => {
		await pinned();
		// Made in a tab with no worker.
		await h.setLog('1', [removal]);
		await account(search);

		expect(await quiet()).not.toContain(TRACK);
		expect(await wanted()).toBe(0);
	});

	it('a write that removes an item un-wants its track and closes the gate, and the rebase that takes it back wants it again and opens it', async () => {
		await pinned();
		await h.setLog('1', [removal]);
		await h.mutate('1', [removal]);
		expect(await wanted()).toBe(0);
		expect(await h.deletable('1')).toBe(false);

		await h.setLog('1', []);
		await h.rebase('1');
		expect(await quiet()).toContain(TRACK);
		expect(await wanted()).toBe(1);
		expect(await h.deletable('1')).toBe(true);
	});

	it('a write that removes an item un-wants its track when a rebase posted beside it rewinds across slices', async () => {
		await pinned();
		const searches = Array.from({ length: 60 }, (_, i) => ({
			id: `s${i}/0`,
			name: 'recordSearch',
			args: { id: String(9200 + i), query: `q${i}` },
			at
		}));
		const calls = [...searches, removal];
		await h.setLog('1', calls);
		await Promise.all([h.mutate('1', calls), h.rebase('1')]);
		await h.idle();
		expect(await h.applied('1')).toBe(61);
		expect(await quiet()).not.toContain(TRACK);
		expect(await wanted()).toBe(0);
	});

	it('a recorded search, a page of searches, a player-state message, a like and a removal take no scope, and a deletion does', async () => {
		await pinned();
		const scopes = async () =>
			(await h.sidecarWork()).filter((name) => name === 'scopeMark' || name === 'scopeReconcile');
		await account(search);
		await h.message({ type: 'player', state: {} });
		const recorded = { id: 'm9/0', name: 'recordSearch', args: { id: '9101', query: 'Help' }, at };
		await h.mutate('1', [recorded]);
		await h.mutate('1', [like]);
		await h.mutate('1', [removal]);
		expect(await scopes()).toEqual([]);

		await h.mutate('1', [deletion('m2/0')]);
		expect(await scopes()).toEqual(['scopeMark', 'scopeReconcile']);
	});

	it('an edit beside another write takes the scope, as the write may move the positions it removes', async () => {
		await pinned();
		await h.mutate('1', [like, removal]);
		expect(await wanted()).toBe(0);
		expect(await h.sidecarWork()).toContain('scopeMark');
		expect(await h.sidecarWork()).not.toContain('reconcileTracks');
	});

	it('a track added to a pinned playlist is wanted and one removed by its position un-wanted, each recomputed alone', async () => {
		await pinned();
		const seen = (await h.sidecarWork()).length;
		const append = {
			id: 'm6/0',
			name: 'appendToPlaylist',
			args: { playlistId: '502', items: ['1001'] },
			at
		};
		await h.mutate('1', [append]);
		expect((await h.downloadRows('1'))['1001']?.wanted).toBe(1);
		// Quiet holds 1003, then the hidden 1006, then 1001.
		const removeAdded = {
			id: 'm7/0',
			name: 'editPlaylist',
			args: { playlistId: '502', baseVersion: 2, ops: [{ op: 'remove', positions: [2] }] },
			at
		};
		await h.mutate('1', [removeAdded]);
		expect(await quiet()).not.toContain('1001');
		expect((await h.downloadRows('1'))['1001']?.wanted ?? 0).toBe(0);
		expect(await wanted()).toBe(1);
		expect((await h.sidecarWork()).slice(seen)).toEqual(['reconcileTracks', 'reconcileTracks']);
	});

	it('with Liked Songs pinned, a like is wanted before the server hears of it', async () => {
		await started('1');
		await h.pin('1', 'playlist', '500');
		await h.mutate('1', [like]);
		expect((await h.downloadRows('1'))['1001']?.wanted).toBe(1);
		expect(await h.deletable('1')).toBe(false);
		expect(await h.sidecarWork()).not.toContain('scopeMark');
	});

	it('hiding a downloaded track un-wants it at once and frees it once answered, and unhiding a track of a pinned playlist fetches it', async () => {
		await pinned();
		await h.sql('1', `UPDATE dl.downloads SET state = 'done', bytes = 10, audio_rev = 0`);
		await h.putAudio('1', TRACK);
		const hide = { id: 'm8/0', name: 'hide', args: { trackId: TRACK }, at };
		await h.mutate('1', [hide]);
		await h.idle();
		expect((await h.downloadRows('1'))[TRACK]).toEqual({ wanted: 0, state: 'done', bytes: 10 });
		expect((await h.unwantedAt('1'))[TRACK]).toBe(0);
		expect(await h.hasAudio('1', TRACK)).toBe(true);

		await h.answered('1', [hide]);
		await h.idle();
		expect(await h.hasAudio('1', TRACK)).toBe(false);
		expect((await h.downloadRows('1'))[TRACK]).toBeUndefined();

		const unhide = { id: 'm9/1', name: 'unhide', args: { trackId: '1006' }, at };
		await h.mutate('1', [unhide]);
		expect((await h.downloadRows('1'))['1006']).toMatchObject({ wanted: 1, state: 'queued' });
		expect(await h.sidecarWork()).not.toContain('scopeMark');
	});

	it('an unlike with Liked Songs pinned frees its downloaded track through the deletion gate once answered, and not before', async () => {
		await started('1');
		await h.pin('1', 'playlist', '500');
		await h.mutate('1', [like]);
		await h.answered('1', [like]);
		await h.sql('1', `UPDATE dl.downloads SET state = 'done', bytes = 10, audio_rev = 0`);
		await h.putAudio('1', '1001');
		const unlike = { id: 'm5/0', name: 'unlike', args: { trackId: '1001' }, at };

		await h.mutate('1', [unlike]);
		await h.idle();
		expect((await h.downloadRows('1'))['1001']).toEqual({ wanted: 0, state: 'done', bytes: 10 });
		expect(await h.hasAudio('1', '1001')).toBe(true);

		await h.answered('1', [unlike]);
		await h.idle();
		expect(await h.hasAudio('1', '1001')).toBe(false);
		expect((await h.downloadRows('1'))['1001']).toBeUndefined();
		expect((await h.downloadRows('1'))['1003']).toMatchObject({ wanted: 1 });
	});

	/** An append to Quiet of 500 tracks the library lacks, then `track`: two transactions' worth. */
	const longAppend = (track: string) => ({
		id: 'm10/0',
		name: 'appendToPlaylist',
		args: {
			playlistId: '502',
			items: [...Array.from({ length: 500 }, (_, i) => String(800_000 + i)), track]
		},
		at
	});

	it('a write naming more tracks than one transaction takes wants its last ones though a catch-up lands between', async () => {
		await pinned();
		await grown();
		await h.api.setFeed('1', [tag(BASE + 1, '99', 'Late')], BASE + 1);
		await h.betweenWrittenWants('1', undefined, BASE + 1);
		await h.mutate('1', [longAppend('1001')]);
		await h.idle();
		expect(await h.cursor('1', 'library')).toBe(BASE + 1);
		expect((await h.sidecarWork()).filter((name) => name === 'reconcileTracks')).toHaveLength(2);
		expect((await h.downloadRows('1'))['1001']?.wanted).toBe(1);
	});

	it('a write naming more tracks than one transaction takes wants nothing once the playlist is unpinned between them', async () => {
		await pinned();
		await h.betweenWrittenWants('1', { kind: 'playlist', id: '502' });
		await h.mutate('1', [longAppend('1001')]);
		await h.idle();
		expect(await h.pins('1')).toEqual({});
		expect(await h.downloadRows('1')).toEqual({});
	});

	it('the device’s own deletion of a pinned playlist keeps the pin while unanswered, an Undo brings the playlist back with its pin, and only its answer and the rebase after give the pin up', async () => {
		await pinned();
		const first = deletion('m2/0');
		await h.setLog('1', [first]);
		await h.mutate('1', [first]);
		await expect(quiet()).rejects.toThrow('no such playlist');
		expect(await h.pins('1')).toEqual({ 'playlist:502': 0 });
		expect(await h.deletable('1')).toBe(false);

		// Undone: it leaves the log unsent.
		await h.setLog('1', []);
		await h.rebase('1');
		expect(await quiet()).toContain(TRACK);
		expect(await h.pins('1')).toEqual({ 'playlist:502': 0 });
		expect(await wanted()).toBe(1);

		const second = deletion('m4/0');
		await h.setLog('1', [second]);
		await h.mutate('1', [second]);
		await h.answered('1', [second]);
		await h.setLog('1', []);
		expect(await h.pins('1')).toEqual({ 'playlist:502': 0 });
		expect(await h.gonePins()).toEqual([]);
		await h.rebase('1');
		expect(await h.pins('1')).toEqual({ 'playlist:502': 1 });
		expect(await h.gonePins()).toEqual([{ library: '1', kind: 'playlist', id: '502' }]);
	});

	it('keeps the gate closed after a refused deletion leaves the log, through a catch-up, until the rebase that takes it back, which costs nothing', async () => {
		await pinned();
		await h.sql('1', `UPDATE dl.downloads SET state = 'done', bytes = 10, audio_rev = 0`);
		const refused = deletion('m2/0');
		await h.setLog('1', [refused]);
		await h.mutate('1', [refused]);
		// Refused: it leaves the log, and the rebase is held while a library catch-up runs.
		await h.setLog('1', []);
		expect(await h.deletable('1')).toBe(false);
		await grown();
		expect(await h.deletable('1')).toBe(false);
		expect(await h.pins('1')).toEqual({ 'playlist:502': 0 });
		expect(await h.gonePins()).toEqual([]);

		await h.rebase('1');
		expect(await h.deletable('1')).toBe(true);
		expect(await h.pins('1')).toEqual({ 'playlist:502': 0 });
		expect(await h.gonePins()).toEqual([]);
		expect((await h.downloadRows('1'))[TRACK]).toEqual({ wanted: 1, state: 'done', bytes: 10 });
	});
});

describe('download asks', () => {
	/** The golden album 101's tracks the device wants: the others are missing or hidden. */
	const ALBUM_101 = ['1001', '1003'];

	it('a pin is answered once its row is written, and its sweep runs on: it works out the tracks, and the page is told', async () => {
		await started('1');
		const written = await h.pinAsk('1', 'album', '101');
		expect(written).toBe(0);
		expect(await h.pins('1')).toEqual({ 'album:101': 0 });

		await h.idle();
		expect(Object.keys(await h.downloadRows('1')).sort()).toEqual(ALBUM_101);
		expect(await h.summary('1')).toMatchObject({ queued: { items: 2 }, wanted: 2 });
		// Once the row is written, once the sweep is over.
		expect((await h.changedKinds()).slice(-2)).toEqual([['downloads'], ['downloads']]);
		expect(await h.reported()).toEqual([]);
	});

	it('a pin asked during an apply is answered while it is part-way, not refused, and the apply’s later changes are wanted for it', async () => {
		await started('1');
		await grown();
		const fillers = Array.from({ length: 80 }, (_, i) => tag(BASE + 1 + i, `${100 + i}`, `T${i}`));
		const added = track(BASE + 81, '2001', '101', '1001');
		await h.api.setFeed('1', [...fillers, added], BASE + 81);
		await h.message(libraryChanged(BASE + 81));

		expect(await h.pinMidApply('1', 'album', '101')).toBe(true);
		expect(await h.pins('1')).toEqual({ 'album:101': 0 });
		await h.idle();

		expect(await h.cursor('1', 'library')).toBe(BASE + 81);
		expect(Object.keys(await h.downloadRows('1')).sort()).toEqual([...ALBUM_101, '2001']);
		expect(await h.sweptMidApply()).toBe(0);
		expect(await h.reported()).toEqual([]);
	});

	it('an unpin removes the pin row, and its sweep stamps what it un-wants 0, so the deletion pass takes it at once', async () => {
		await started('1');
		await h.pinAsk('1', 'album', '101');
		await h.idle();
		await h.sql('1', "UPDATE dl.downloads SET state = 'done', bytes = 10, audio_rev = 0");
		await h.putAudio('1', '1001');

		await h.unpinAsk('1', 'album', '101');
		expect(await h.pins('1')).toEqual({});
		await h.idle();
		expect(await h.downloadRows('1')).toEqual({});
		expect(await h.hasAudio('1', '1001')).toBe(false);
	});

	it('reads an album’s status through the sync from its pin, its sweep and a completed row', async () => {
		await started('1');
		const asked = () => h.status('1', 'album', ['101', '999']);
		const zero = {
			id: '999',
			pinned: false,
			total: 0,
			wanted: 0,
			done: 0,
			active: 0,
			unplayable: 0
		};
		// With nothing wanted on the device, an entity not pinned counts nothing.
		expect(await asked()).toEqual([{ ...zero, id: '101' }, zero]);

		await h.pinAsk('1', 'album', '101');
		await h.idle();
		const counts = { id: '101', pinned: true, total: 2, active: 0, unplayable: 0 };
		expect(await asked()).toEqual([{ ...counts, wanted: 2, done: 0 }, zero]);

		await h.complete('1', '1001');
		const pages = await h.sidecarPages('1');
		expect(await asked()).toEqual([{ ...counts, wanted: 2, done: 1 }, zero]);
		// Reading writes nothing.
		expect(await h.sidecarPages('1')).toBe(pages);
	});

	it('reads what each pin holds through the sync: a track under two pins counts in both, a gone pin holds nothing', async () => {
		await started('1');
		await grown();
		await h.api.setFeed('1', [track(BASE + 1, '2001', '104', '1001')], BASE + 1);
		await h.message(libraryChanged(BASE + 1));
		await h.idle();
		// Two albums sharing no track, a track of the first, and a playlist marked gone.
		for (const [kind, id] of [
			['album', '101'],
			['album', '104'],
			['track', '1001'],
			['playlist', '500']
		] as const) {
			await h.pinAsk('1', kind, id);
			await h.idle();
		}
		await h.sql('1', "UPDATE dl.pins SET gone = 1 WHERE kind = 'playlist'");
		expect(await h.usage('1')).toEqual([
			{ kind: 'album', id: '101', tracks: 0, bytes: 0, gone: false },
			{ kind: 'album', id: '104', tracks: 0, bytes: 0, gone: false },
			{ kind: 'playlist', id: '500', tracks: 0, bytes: 0, gone: true },
			{ kind: 'track', id: '1001', tracks: 0, bytes: 0, gone: false }
		]);

		await h.complete('1', '1001');
		await h.complete('1', '2001');
		const pages = await h.sidecarPages('1');
		expect(await h.usage('1')).toEqual([
			{ kind: 'album', id: '101', tracks: 1, bytes: 10, gone: false },
			{ kind: 'album', id: '104', tracks: 1, bytes: 10, gone: false },
			{ kind: 'playlist', id: '500', tracks: 0, bytes: 0, gone: true },
			{ kind: 'track', id: '1001', tracks: 1, bytes: 10, gone: false }
		]);
		// Reading writes nothing.
		expect(await h.sidecarPages('1')).toBe(pages);
	});

	it('refuses an ask of a library that is not on the device, or whose downloads are unavailable', async () => {
		await started('1');
		await expect(h.pinAsk('2', 'album', '101')).rejects.toThrow(/no downloads/);
		await expect(h.summary('2')).rejects.toThrow(/no downloads/);
		await expect(h.status('2', 'album', ['101'])).rejects.toThrow(/no downloads/);
		await expect(h.usage('2')).rejects.toThrow(/no downloads/);
		await expect(h.local('2', '1001')).rejects.toThrow(/no downloads/);
		await expect(h.repair('2', '1001', 'e', false)).rejects.toThrow(/no downloads/);

		await h.stop();
		await h.refuseNextAttach();
		await h.start();
		await h.idle();
		expect((await h.states()).at(-1)?.['1'].downloads).toBe('unavailable');
		await expect(h.pinAsk('1', 'album', '101')).rejects.toThrow(/no downloads/);
	});

	/** Gives tracks 1001 to 1004 a download row each, `done` with the ETag `e<track>`, and a file. */
	const held = async () => {
		await started('1');
		for (const track of ['1001', '1002', '1003', '1004']) {
			await h.sql(
				'1',
				`INSERT INTO dl.downloads (track_id, wanted, state, size, bytes, etag, audio_rev) VALUES (${track}, 1, 'done', 100, 100, 'e${track}', 0)`
			);
			await h.putAudio('1', track);
		}
	};

	it('says the ETag of a done row, offline also of a whole one queued again or failed, and nothing for the rows without a whole copy', async () => {
		await held();
		await h.sql('1', "UPDATE dl.downloads SET state = 'queued' WHERE track_id = 1002");
		await h.sql('1', "UPDATE dl.downloads SET state = 'downloading' WHERE track_id = 1003");
		await h.sql('1', "UPDATE dl.downloads SET state = 'failed' WHERE track_id = 1004");
		await h.sql(
			'1',
			"INSERT INTO dl.downloads (track_id, wanted, state, etag) VALUES (1005, 1, 'unplayable', 'e1005')"
		);

		expect(await h.local('1', '1001')).toEqual({ etag: 'e1001' });
		for (const track of ['1002', '1003', '1004', '1005', '9999'])
			expect(await h.local('1', track)).toBeNull();
		await h.setOnline(false);
		for (const track of ['1001', '1002', '1004'])
			expect(await h.local('1', track)).toEqual({ etag: `e${track}` });
		for (const track of ['1003', '1005', '9999']) expect(await h.local('1', track)).toBeNull();
	});

	it('repairs a held row of that ETag: queued again and its file removed, and a row moved on is stale and keeps its file', async () => {
		await held();
		expect(await h.repair('1', '1001', 'other', false)).toBe('stale');
		expect(await h.hasAudio('1', '1001')).toBe(true);
		expect((await h.downloadRows('1'))['1001']).toMatchObject({ state: 'done' });
		// Failed once its fetch began, it holds no whole file.
		await h.sql('1', "UPDATE dl.downloads SET state = 'failed', bytes = 0 WHERE track_id = 1002");
		expect(await h.repair('1', '1002', 'e1002', false)).toBe('stale');
		expect(await h.hasAudio('1', '1002')).toBe(true);
		// Failed with its whole file still held, as one whose audio was replaced is.
		await h.sql('1', "UPDATE dl.downloads SET state = 'failed' WHERE track_id = 1004");
		expect(await h.repair('1', '1004', 'e1004', false)).toBe('repaired');
		expect(await h.hasAudio('1', '1004')).toBe(false);
		expect((await h.downloadRows('1'))['1004']).toEqual({ wanted: 1, state: 'queued', bytes: 0 });

		expect(await h.repair('1', '1001', 'e1001', false)).toBe('repaired');
		expect(await h.hasAudio('1', '1001')).toBe(false);
		expect(await h.hasAudio('1', '1003')).toBe(true);
		expect((await h.downloadRows('1'))['1001']).toEqual({ wanted: 1, state: 'queued', bytes: 0 });
		expect((await h.downloadRows('1'))['1003']).toEqual({ wanted: 1, state: 'done', bytes: 100 });
		expect(await h.local('1', '1001')).toBeNull();

		// A plain repair is no failure to decode: the same file again is repaired again.
		await h.sql('1', "UPDATE dl.downloads SET state = 'done', bytes = 100 WHERE track_id = 1001");
		expect(await h.repair('1', '1001', 'e1001', false)).toBe('repaired');
	});

	it('removes a file of this account and library only', async () => {
		await held();
		await h.putAudio('2', '1001');
		expect(await h.repair('1', '1001', 'e1001', false)).toBe('repaired');
		expect(await h.hasAudio('2', '1001')).toBe(true);
	});

	it('an undecodable file is repaired once, and when the same file comes again it is unplayable; each time its file is removed', async () => {
		await held();
		expect(await h.repair('1', '1001', 'e1001', true)).toBe('repaired');
		expect(await h.hasAudio('1', '1001')).toBe(false);
		expect((await h.downloadRows('1'))['1001']).toMatchObject({ state: 'queued' });

		// It was fetched anew, with the same ETag.
		await h.sql('1', "UPDATE dl.downloads SET state = 'done', bytes = 100 WHERE track_id = 1001");
		await h.putAudio('1', '1001');
		expect(await h.repair('1', '1001', 'e1001', true)).toBe('unplayable');
		expect(await h.hasAudio('1', '1001')).toBe(false);
		expect((await h.downloadRows('1'))['1001']).toMatchObject({ state: 'unplayable', bytes: 0 });

		await h.putAudio('1', '1001');
		expect(await h.repair('1', '1001', 'e1001', true)).toBe('stale');
		expect(await h.hasAudio('1', '1001')).toBe(true);
	});

	it('removes the file before it queues the row, so a stop between the two leaves a done row', async () => {
		await held();
		await h.failRemovals(true);
		try {
			await expect(h.repair('1', '1001', 'e1001', false)).rejects.toThrow('stopped');
			await expect(h.repair('1', '1002', 'e1002', true)).rejects.toThrow('stopped');
		} finally {
			await h.failRemovals(false);
		}
		expect((await h.downloadRows('1'))['1001']).toMatchObject({ state: 'done', bytes: 100 });
		expect((await h.downloadRows('1'))['1002']).toMatchObject({ state: 'done', bytes: 100 });
	});
});
