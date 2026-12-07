import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { Catalog } from '$lib/catalog-wasm/jewelcase_catalog_wasm.js';
import { LyricSearch } from '$lib/core-wasm/jewelcase_core_wasm.js';

test('catalog-wasm opens an in-memory database and creates the schema', () => {
	const catalog = Catalog.openInMemory();
	expect(catalog.schemaVersion()).toBe(11);
	expect(catalog.tables()).toEqual(
		expect.arrayContaining([
			'albums',
			'artists',
			'images',
			'libraries',
			'tags',
			'tracks',
			'track_tags',
			'playlists',
			'playlist_items'
		])
	);
	catalog.free();
});

test('the staging table is a rowid table', () => {
	const catalog = Catalog.openInMemory();
	expect(() => catalog.sql('SELECT rowid FROM staged_changes')).not.toThrow();
	expect(() => catalog.sql('SELECT rowid FROM feed_cursors')).toThrow();
	catalog.free();
});

test('the planner’s statistics are gathered once the feed grows the library to real size', () => {
	const catalog = Catalog.openInMemory();
	/** Applies the library's counts saying it holds `tracks`, at feed position `position`. */
	const counted = (tracks: number, position: number) => {
		const rows = {
			libraries: [{ id: '1', track_count: tracks, album_count: 0, artist_count: 0 }]
		};
		const change = { position, op: 'upsert', kind: 'library', id: '1', key: 0, rows };
		catalog.stage('library:1', '1', JSON.stringify([change]));
		catalog.commit('library:1', BigInt(position), 100);
	};
	const gathered = () => {
		try {
			catalog.sql('SELECT 1 FROM sqlite_stat1');
			return true;
		} catch {
			return false;
		}
	};
	expect(catalog.attachDownloads('dl-1-statistics.db')).toBe('ok');
	counted(50, 1);
	expect(gathered()).toBe(false);
	counted(1000, 2);
	expect(gathered()).toBe(true);
	// The sidecar is not the catalog's to write.
	expect(() => catalog.sql('SELECT 1 FROM dl.sqlite_stat1')).toThrow('no such table');
	catalog.free();
});

/** The parsed golden file `name` from the catalog crate's parity folder. */
const parity = (name: string) =>
	JSON.parse(
		readFileSync(new URL(`../../../crates/catalog/parity/${name}`, import.meta.url), 'utf8')
	);

/** An entity's rows in `library.json`, as the parity test exported them from the server. */
type Rows = { kind: string; id: string; key: number; tables: Record<string, unknown[]> };

/**
 * A device database built from `library.json` as a device syncs it: each entity's rows become an
 * upsert in its feed's response, staged and committed, the playlists from the account feed and
 * the rest from the library's. The search index is built.
 */
function device(): Catalog {
	const catalog = Catalog.openInMemory();
	const feeds: Record<string, Rows[]> = { 'library:1': [], account: [] };
	for (const rows of parity('library.json') as Rows[]) {
		feeds[rows.kind.startsWith('playlist') ? 'account' : 'library:1'].push(rows);
	}
	for (const [feed, entities] of Object.entries(feeds)) {
		const changes = entities.map(({ kind, id, key, tables }, at) => ({
			position: at + 1,
			op: 'upsert',
			kind,
			id,
			key,
			rows: tables
		}));
		catalog.stage(feed, '1', JSON.stringify(changes));
		catalog.commit(feed, BigInt(changes.length), changes.length);
	}
	catalog.buildIndex('1');
	return catalog;
}

/** Stores a one-byte lyrics body in the sidecar for each of `tracks`, as a device holding them does. */
function holdLyrics(catalog: Catalog, tracks: string[]): void {
	for (const track of tracks) {
		catalog.sql(
			`INSERT OR IGNORE INTO dl.downloads (track_id, wanted, state) VALUES (${track}, 1, 'done')`
		);
	}
	const none = new Uint32Array(tracks.length);
	catalog.putExtras(
		tracks,
		new Float64Array(tracks.length).fill(NaN),
		new Uint32Array(tracks.length).fill(1),
		none,
		new Uint8Array(tracks.length).fill(1)
	);
}

/** One golden case: a query, its parameters and the JSON the server answered. */
type Case = { query: string; params: Record<string, unknown>; answer: unknown };

/**
 * The parsed answer to a golden case's query, or `{ error }` when it throws, as the parity test
 * records a refused playlist cursor.
 */
function ask(catalog: Catalog, { query, params }: Case): unknown {
	try {
		return JSON.parse(catalog.query('1', '1', query, JSON.stringify(params)));
	} catch (error) {
		return { error: (error as Error).message };
	}
}

test('catalog-wasm reproduces the golden parity file', () => {
	const catalog = device();
	let cases = 0;
	for (const file of ['tracks', 'browse', 'playlists', 'search', 'recipes']) {
		for (const golden of parity(`${file}.json`) as Case[]) {
			expect(ask(catalog, golden), `${golden.query} ${JSON.stringify(golden.params)}`).toEqual(
				golden.answer
			);
			cases++;
		}
	}
	expect(cases).toBeGreaterThan(200);
	catalog.free();
});

test('catalog-wasm answers the golden lyric searches in steps with a lyric index of every lyric', () => {
	const catalog = device();
	const lyrics = parity('lyrics.json') as Record<string, unknown>;
	expect(catalog.attachDownloads('dl-1-lyric-search.db')).toBe('ok');
	holdLyrics(catalog, Object.keys(lyrics));
	const index = new LyricSearch();
	for (const [id, held] of Object.entries(lyrics)) index.add(id, JSON.stringify(held));
	index.finish();
	let cases = 0;
	for (const golden of parity('lyric-search.json') as Case[]) {
		const params = JSON.stringify(golden.params);
		const plan = catalog.lyricPlan('1', '1', golden.query, params);
		expect(plan.searches).toBe(true);
		const window = index.search(
			golden.params.q as string,
			plan.exclude,
			plan.include,
			plan.phrase,
			plan.after,
			plan.limit
		);
		const tracks = [
			...new Set((JSON.parse(window) as { hits: { track: string }[] }).hits.map((h) => h.track))
		];
		const texts = tracks.map((id) => JSON.stringify(lyrics[id]));
		const answer = catalog.lyricAnswer(plan, window, tracks, texts);
		plan.free();
		expect(JSON.parse(answer), `${golden.query} ${params}`).toEqual(golden.answer);
		cases++;
	}
	expect(cases).toBeGreaterThan(10);
	index.free();
	catalog.free();
});

test('a device says what lyrics it did not search, in each of the three states', () => {
	const catalog = device();
	expect(catalog.attachDownloads('dl-1-lyric-coverage.db')).toBe('ok');
	const lyrics = parity('lyrics.json') as Record<string, unknown>;
	const index = new LyricSearch();
	for (const [id, held] of Object.entries(lyrics)) index.add(id, JSON.stringify(held));
	index.finish();
	const params = JSON.stringify({ q: 'red sky' });
	/** The coverage the answer says, searched with every lyric the device holds. */
	const searched = (): string | undefined => {
		const plan = catalog.lyricPlan('1', '1', 'search', params);
		const window = index.search(
			'red sky',
			plan.exclude,
			plan.include,
			plan.phrase,
			plan.after,
			plan.limit
		);
		const answer = catalog.lyricAnswer(plan, window, [], []);
		plan.free();
		return JSON.parse(answer).lyricCoverage;
	};
	// Nothing is held yet, though the library has lyrics.
	expect(searched()).toBe('partial');
	holdLyrics(catalog, Object.keys(lyrics));
	expect(searched()).toBeUndefined();
	const names = (indexing: boolean, asked = params) => {
		const plan = catalog.lyricPlan('1', '1', 'search', asked);
		const answer = JSON.parse(catalog.lyricUnsearched(plan, indexing));
		plan.free();
		return answer;
	};
	expect(names(true).lyricCoverage).toBe('indexing');
	expect(names(false).lyricCoverage).toBe('partial');
	const plain = JSON.parse(catalog.query('1', '1', 'search', params));
	expect(plain.lyricCoverage).toBeUndefined();
	const indexing = names(true);
	delete indexing.lyricCoverage;
	expect(indexing).toEqual(plain);
	// With no track it keeps having lyrics, the names alone miss none.
	catalog.sql("UPDATE tracks SET lyrics_kind = 'none'");
	expect(names(false).lyricCoverage).toBeUndefined();
	// A plan that searches no lyrics is answered as `query` answers it.
	const short = JSON.stringify({ q: 're' });
	expect(names(true, short)).toEqual(JSON.parse(catalog.query('1', '1', 'search', short)));
	index.free();
	catalog.free();
});

test('the lyric bindings throw a message that never quotes a lyric text', () => {
	const wrongShape = '{"lines":"MARKER-TEXT"}';
	const index = new LyricSearch();
	const catalog = device();
	const window = '{"total":1,"at":0,"hits":[]}';
	for (const call of [
		() => index.add('1', wrongShape),
		() => {
			const plan = catalog.lyricPlan('1', '1', 'search', '{"q":"red sky"}');
			try {
				return catalog.lyricAnswer(plan, window, ['1'], [wrongShape]);
			} finally {
				plan.free();
			}
		}
	]) {
		expect(call).toThrow();
		try {
			call();
		} catch (error) {
			expect(String(error)).not.toContain('MARKER-TEXT');
		}
	}
	index.free();
	catalog.free();
});

test('catalog-wasm refuses what it cannot answer with an error', () => {
	const catalog = Catalog.openInMemory();
	/** A call of the query `name` for the test to expect a throw from. */
	const query = (name: string, params: object) => () =>
		catalog.query('1', '1', name, JSON.stringify(params));
	expect(query('noSuchQuery', {})).toThrow('unknown query noSuchQuery');
	expect(query('listTracks', { sort: 'nope' })).toThrow('invalid params');
	expect(query('listAlbums', { limit: 0 })).toThrow('limit');
	expect(query('getTrack', { trackId: 'x' })).toThrow('trackId is not an ID');
	expect(() => catalog.query('1', '1', 'getTrack', '{')).toThrow('invalid params');
	expect(query('search', { q: 'a', sectionLimit: 5 })).toThrow('search index is not built');
	expect(query('resolveRecipe', { recipe: { type: 'search', q: 'a', filters: {} } })).toThrow(
		'search index is not built'
	);
	expect(() => catalog.stage('library:1', '1', '[{"kind":"track"}]')).toThrow();
	catalog.free();
});

/** A tag entity with its rows, as a feed's upsert carries it. */
const tag = (name: string, id = '9') => ({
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
/** A feed change at `position` that upserts the tag `id` named `name`. */
const upsert = (position: number, name: string, id = '9') => ({
	position,
	op: 'upsert',
	...tag(name, id)
});

test('catalog-wasm applies staged changes only at commit, with the feed position', () => {
	const catalog = Catalog.openInMemory();
	const name = () => JSON.parse(catalog.query('1', '1', 'getTag', '{"tagId":"9"}'))?.name;
	expect(catalog.cursor('library:1')).toBe(0n);

	catalog.stage('library:1', '1', JSON.stringify([upsert(3, 'Rock')]));
	catalog.stage('library:1', '1', JSON.stringify([upsert(4, 'Rock and roll')]));
	expect([name(), catalog.cursor('library:1'), catalog.pulled('library:1')]).toEqual([
		undefined,
		0n,
		4n
	]);

	catalog.commit('library:1', 4n, 100);
	expect([name(), catalog.cursor('library:1'), catalog.pulled('library:1')]).toEqual([
		'Rock and roll',
		4n,
		4n
	]);

	catalog.stage(
		'library:1',
		'1',
		JSON.stringify([{ position: 5, op: 'delete', kind: 'tag', id: '9', rows: null }])
	);
	expect(name()).toBe('Rock and roll');
	catalog.commit('library:1', 5n, 100);
	expect([name(), catalog.cursor('library:1'), catalog.cursor('account')]).toEqual([
		undefined,
		5n,
		0n
	]);
	catalog.free();
});

test("catalog-wasm keeps the epoch of a feed's latest page, and its position until a commit", () => {
	const catalog = Catalog.openInMemory();
	expect(catalog.epoch('library:1')).toBeUndefined();
	catalog.stage('library:1', '7', JSON.stringify([upsert(3, 'Rock')]));
	expect([catalog.epoch('library:1'), catalog.cursor('library:1')]).toEqual(['7', 0n]);
	catalog.commit('library:1', 3n, 100);
	catalog.stage('library:1', '8', '[]');
	expect([catalog.epoch('library:1'), catalog.cursor('library:1')]).toEqual(['8', 3n]);
	catalog.commit('library:1', 4n, 100);
	expect([catalog.epoch('library:1'), catalog.cursor('library:1')]).toEqual(['8', 4n]);
	expect(catalog.epoch('account')).toBeUndefined();
	catalog.free();
});

test('catalog-wasm applies staged changes a chunk at a time, marked until the last', () => {
	const catalog = Catalog.openInMemory();
	const tags = () => JSON.parse(catalog.query('1', '1', 'listTags', '{"limit":1}')).total;
	catalog.stage(
		'library:1',
		'1',
		JSON.stringify([upsert(3, 'Rock', '10'), upsert(4, 'Jazz', '11'), upsert(5, 'Soul', '12')])
	);

	expect(catalog.commit('library:1', 6n, 2)).toBe(false);
	expect([tags(), catalog.applying('library:1'), catalog.cursor('library:1')]).toEqual([2, 6n, 0n]);
	// Only what is left is applied: the first chunk's changes were deleted with it.
	expect(catalog.pulled('library:1')).toBe(5n);

	expect(catalog.commit('library:1', 6n, 2)).toBe(true);
	expect([tags(), catalog.applying('library:1'), catalog.cursor('library:1')]).toEqual([
		3,
		undefined,
		6n
	]);
	catalog.free();
});

test('catalog-wasm takes the API defaults for the parameters a request leaves out', () => {
	const catalog = device();
	/** The parsed answer of the query `name` on library 1. */
	const ask = (name: string, params: object) =>
		JSON.parse(catalog.query('1', '1', name, JSON.stringify(params)));
	/** The server's recorded answer to the query `name` with exactly `params`. */
	const golden = (name: string, params: object) =>
		(parity('browse.json') as Case[]).find(
			(c) => c.query === name && JSON.stringify(c.params) === JSON.stringify(params)
		)!.answer;
	expect(ask('listAlbums', {})).toEqual(
		golden('listAlbums', { limit: 100, order: 'asc', sort: 'name' })
	);
	expect(ask('listAlbums', { sort: 'name' })).toEqual(ask('listAlbums', {}));
	expect(ask('listArtists', {})).toEqual(ask('listArtists', { sort: 'name', order: 'asc' }));
	expect(ask('listTags', {})).toEqual(ask('listTags', { sort: 'name', order: 'asc' }));
	expect(ask('listPlaylists', {}).total).toBe(5);
	expect(ask('listTracks', { albumId: '101', sort: 'album', limit: 1000 }).items.length).toBe(3);
	expect(ask('search', { q: 'a' })).toEqual(ask('search', { q: 'a', sectionLimit: 5 }));
	catalog.free();
});

test('catalog-wasm search keeps only what carries the tags', () => {
	const catalog = device();
	/** The item count of each section a search for "a" with `params` answers. */
	const ids = (params: object) =>
		JSON.parse(
			catalog.query('1', '1', 'search', JSON.stringify({ q: 'a', ...params }))
		).sections.map((section: { items: { track?: { id: string } }[] }) => section.items.length);
	expect(ids({}).length).toBeGreaterThan(0);
	expect(ids({ tagAll: '999' })).toEqual([]);
	const tracks = JSON.parse(
		catalog.query('1', '1', 'search', JSON.stringify({ q: 'come', types: 'tracks', tagAll: '30' }))
	).sections[0].items.map((item: { track: { id: string } }) => item.track.id);
	const tagged = JSON.parse(
		catalog.query('1', '1', 'listTracks', JSON.stringify({ tagAll: '30' }))
	).items.map((track: { id: string }) => track.id);
	expect(tracks.length).toBeGreaterThan(0);
	expect(tagged).toEqual(expect.arrayContaining(tracks));
	catalog.free();
});

test('catalog-wasm shows a counted total anew after a commit', () => {
	const catalog = device();
	/** The first page and total of the tracks carrying either of two tags, whose total is counted. */
	const page = () =>
		JSON.parse(
			catalog.query('1', '1', 'listTracks', JSON.stringify({ tagAny: '30,31', limit: 1 }))
		);
	const first = page();
	expect(first.total).toBe(1);
	expect(page().total).toBe(1);

	// The library feed's changes in `device()` are positions 1 to its length.
	const position = (parity('library.json') as Rows[]).filter(
		(rows) => !rows.kind.startsWith('playlist')
	).length;
	catalog.stage(
		'library:1',
		'1',
		JSON.stringify([
			{ position: position + 1, op: 'delete', kind: 'track', id: first.items[0].id, rows: null }
		])
	);
	expect(page().total).toBe(1);
	catalog.commit('library:1', BigInt(position + 1), 100);
	expect(page().total).toBe(0);
	catalog.free();
});

test('catalog-wasm commits nothing when a staged change fails, and only the feed asked for', () => {
	const catalog = Catalog.openInMemory();
	/** The name of tag `id`, or undefined when there is none. */
	const name = (id: string) =>
		JSON.parse(catalog.query('1', '1', 'getTag', `{"tagId":"${id}"}`))?.name;
	const broken = upsert(4, 'Jazz', '10');
	// A NULL name breaks the table's constraint, after the first change was applied.
	broken.rows.tags[0].name = null as unknown as string;
	catalog.stage('library:1', '1', JSON.stringify([upsert(3, 'Rock'), broken]));
	expect(() => catalog.commit('library:1', 4n, 100)).toThrow();
	expect(name('9')).toBeUndefined();
	expect([catalog.cursor('library:1'), catalog.pulled('library:1')]).toEqual([0n, 4n]);

	catalog.stage('library:1', '1', JSON.stringify([upsert(4, 'Jazz', '10')]));
	catalog.stage('account', '1', JSON.stringify([upsert(1, 'Blues', '11')]));
	catalog.commit('library:1', 7n, 100);
	expect([name('9'), name('10'), name('11')]).toEqual(['Rock', 'Jazz', undefined]);
	expect([catalog.cursor('library:1'), catalog.pulled('library:1')]).toEqual([7n, 7n]);
	expect([catalog.cursor('account'), catalog.pulled('account')]).toEqual([0n, 1n]);
	catalog.free();
});

/** Library 1's track total as `catalog` answers it: the query a sidecar must never stop. */
const tracks = (catalog: Catalog) =>
	JSON.parse(catalog.query('1', '1', 'listTracks', '{"limit":1}')).total as number;

/**
 * Breaks the schema of the database attached as `schema`, as a failing disk would, and has the
 * connection read every schema again, as a new connection would.
 */
const damageSchema = (catalog: Catalog, schema: string, table: string) =>
	catalog.sql(
		`PRAGMA writable_schema = ON; UPDATE ${schema}.sqlite_schema SET sql = 'CREATE TABLE ${table} (' WHERE name = '${table}'; PRAGMA writable_schema = RESET`
	);

test('a sidecar attaches with the journalling the pool needs, every time', () => {
	const catalog = Catalog.openInMemory();
	expect(catalog.attachDownloads('dl-1-attach.db')).toBe('ok');
	expect(
		['journal_mode', 'journal_size_limit', 'synchronous', 'user_version'].map((name) =>
			catalog.pragma(`dl.${name}`)
		)
	).toEqual(['persist', '16777216', '2', '1']);
	catalog.free();

	const again = Catalog.openInMemory();
	expect(again.attachDownloads('dl-1-attach.db')).toBe('ok');
	expect(again.pragma('dl.journal_mode')).toBe('persist');
	again.free();
});

test('pins kept in a sidecar outlive the connection, and choose what is wanted', () => {
	const catalog = device();
	expect(catalog.attachDownloads('dl-1-pins.db')).toBe('ok');
	expect(catalog.idle()).toBe(true);
	catalog.pin('album', '101', Date.now());
	expect(catalog.idle()).toBe(false);
	expect(() => catalog.pin('song', '1001', 0)).toThrow('song is not a kind of pin');
	catalog.free();

	const next = device();
	expect(next.attachDownloads('dl-1-pins.db')).toBe('ok');
	expect(next.idle()).toBe(false);
	next.unpin('album', '101');
	expect(next.idle()).toBe(true);
	next.pin('library', '1', Date.now());
	// A library pin's tracks are the sweep's, slice by slice.
	expect(next.idle()).toBe(false);
	expect(next.sweep('1', 0n, 2, Date.now())).toBe(1003n);
	expect(next.sweep('1', 1003n, 100, Date.now())).toBeUndefined();
	next.unpin('library', '1');
	expect(next.sweep('1', 0n, 100, 0)).toBeUndefined();
	expect(next.idle()).toBe(true);
	next.free();
});

test('a sidecar of a newer version is left detached and as it was, and the library answers', () => {
	const catalog = device();
	expect(catalog.attachDownloads('dl-1-newer.db')).toBe('ok');
	catalog.sql('PRAGMA dl.user_version = 99');
	catalog.detachDownloads();

	expect(catalog.attachDownloads('dl-1-newer.db')).toBe('newer');
	expect(() => catalog.pragma('dl.user_version')).toThrow('unknown database dl');
	expect(tracks(catalog)).toBe(5);
	catalog.sql("ATTACH 'dl-1-newer.db' AS kept");
	expect(catalog.pragma('kept.user_version')).toBe('99');
	catalog.free();
});

test('a sidecar that will not attach or migrate leaves the connection detached and answering', () => {
	const catalog = device();
	// The attach itself throws: the connection has as many databases attached as it may.
	for (let i = 0; i < 10; i++) catalog.sql(`ATTACH ':memory:' AS a${i}`);
	expect(catalog.attachDownloads('dl-1-full.db')).toBe('failed');
	expect(() => catalog.pragma('dl.user_version')).toThrow('unknown database dl');
	expect(tracks(catalog)).toBe(5);
	for (let i = 0; i < 10; i++) catalog.sql(`DETACH a${i}`);

	// The schema cannot be created over a table of its name.
	catalog.sql("ATTACH 'dl-1-clash.db' AS clash; CREATE TABLE clash.pins (a); DETACH clash");
	expect(catalog.attachDownloads('dl-1-clash.db')).toBe('failed');
	expect(() => catalog.pragma('dl.user_version')).toThrow('unknown database dl');
	expect(tracks(catalog)).toBe(5);
	catalog.free();
});

test('a sidecar SQLite finds malformed or not a database answers damaged, detached, and the library answers', () => {
	const catalog = device();
	expect(catalog.attachDownloads('dl-1-garbage.db')).toBe('ok');
	catalog.sql(
		"UPDATE sqlite_dbpage SET data = randomblob(length(data)) WHERE schema = 'dl'; DETACH dl"
	);
	expect(catalog.attachDownloads('dl-1-garbage.db')).toBe('damaged');
	expect(() => catalog.pragma('dl.user_version')).toThrow('unknown database dl');
	expect(tracks(catalog)).toBe(5);

	expect(catalog.attachDownloads('dl-1-schema.db')).toBe('ok');
	damageSchema(catalog, 'dl', 'pins');
	catalog.sql('PRAGMA writable_schema = ON; DETACH dl; PRAGMA writable_schema = RESET');
	expect(catalog.attachDownloads('dl-1-schema.db')).toBe('damaged');
	expect(() => catalog.pragma('dl.user_version')).toThrow('unknown database dl');
	expect(tracks(catalog)).toBe(5);
	catalog.free();
});

test('a sidecar whose schema loads but whose pages fail its creation answers damaged, detached, and the library answers', () => {
	const catalog = device();
	// A new sidecar's tables come from its freelist, whose trunk page is garbage.
	catalog.sql(
		"ATTACH 'dl-1-late.db' AS s; CREATE TABLE s.x (a); CREATE TABLE s.y (a); DROP TABLE s.x; " +
			"UPDATE sqlite_dbpage SET data = randomblob(length(data)) WHERE schema = 's' AND pgno = 2; DETACH s"
	);
	expect(catalog.attachDownloads('dl-1-late.db')).toBe('damaged');
	expect(() => catalog.pragma('dl.user_version')).toThrow('unknown database dl');
	expect(tracks(catalog)).toBe(5);
	catalog.free();
});

test('a damaged sidecar is told apart from a damaged catalog', () => {
	const sidecar = device();
	expect(sidecar.attachDownloads('dl-1-damaged.db')).toBe('ok');
	expect(sidecar.downloadsDamaged()).toBe(false);
	damageSchema(sidecar, 'dl', 'pins');
	// Every schema loads before any statement, so the catalog's queries fail too.
	expect(() => tracks(sidecar)).toThrow(/malformed/);
	expect(sidecar.downloadsDamaged()).toBe(true);
	// Detached to tell, so the catalog answers again.
	expect(tracks(sidecar)).toBe(5);
	sidecar.free();

	const catalog = device();
	expect(catalog.attachDownloads('dl-1-intact.db')).toBe('ok');
	damageSchema(catalog, 'main', 'tracks');
	expect(() => tracks(catalog)).toThrow(/malformed/);
	expect(catalog.downloadsDamaged()).toBe(false);
	catalog.free();

	const detached = Catalog.openInMemory();
	expect(detached.downloadsDamaged()).toBe(false);
	detached.free();
});

test('a commit keeps the tracks, albums and artists it touched for reconcile, which takes a limit of them a call', () => {
	const catalog = device();
	expect(catalog.attachDownloads('dl-1-touched.db')).toBe('ok');
	catalog.pin('album', '101', 0);
	catalog.sql('DELETE FROM dl.downloads');
	const wanted = () => catalog.value('SELECT count(*) FROM dl.downloads WHERE wanted = 1');
	const touched = ['track:1001', 'track:1003', 'album:101', 'artist:12'];
	const golden = (parity('library.json') as Rows[]).filter(({ kind, id }) =>
		touched.includes(`${kind}:${id}`)
	);
	const changes = golden.map(({ kind, id, tables }, at) => ({
		position: 100 + at,
		op: 'upsert',
		kind,
		id,
		rows: tables
	}));
	catalog.stage('library:1', '1', JSON.stringify(changes));
	expect(catalog.commit('library:1', 103n, 10)).toBe(true);

	// One ID a call, whatever its kind: the tracks first.
	expect(catalog.reconcile(1, Date.now())).toBe(false);
	expect(wanted()).toBe('1');
	expect(catalog.reconcile(1, Date.now())).toBe(false);
	expect(wanted()).toBe('2');
	expect(catalog.reconcile(1, Date.now())).toBe(false);
	expect(catalog.reconcile(1, Date.now())).toBe(true);
	catalog.free();
});

test('follows pins, answering those it marks gone, only when settled', () => {
	const catalog = device();
	expect(catalog.attachDownloads('dl-1-follow.db')).toBe('ok');
	catalog.pin('album', '102', 0);
	catalog.stage(
		'library:1',
		'1',
		JSON.stringify([{ position: 100, op: 'delete', kind: 'album', id: '102' }])
	);
	catalog.commit('library:1', 100n, 10);

	expect(catalog.followPins(false, Date.now())).toBe('[]');
	expect(JSON.parse(catalog.followPins(true, Date.now()))).toEqual([{ kind: 'album', id: '102' }]);
	expect(catalog.followPins(true, Date.now())).toBe('[]');
	catalog.free();
});

test('says whether it holds a write of its own the server has not answered', () => {
	const catalog = device();
	expect(catalog.unanswered()).toBe(false);
	const like = [{ id: 'm1/0', name: 'like', args: { trackId: '1001', likedId: '9001' }, at: 1 }];
	catalog.applyCalls('1', '1', JSON.stringify(like), false);
	expect(catalog.unanswered()).toBe(true);
	catalog.applyCalls('1', '1', JSON.stringify(like), true);
	expect(catalog.unanswered()).toBe(false);
	catalog.free();
});
