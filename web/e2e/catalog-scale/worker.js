// The worker of the device-catalog scale gate: one phase of the bench per worker, so each starts
// cold. Messages in: {phase, spawned (epoch ms), ...}; out: {rows: [[section, measure, value]]}.
import init, {
	Catalog,
	Import,
	storeNames,
	storeReserve
} from '/catalog-wasm/jewelcase_catalog_wasm.js';

/** The catalog's wasm build. */
const WASM = '/catalog-wasm/jewelcase_catalog_wasm_bg.wasm';
/** Bytes copied from the download into the pool at a time, as the sync does. */
const CHUNK = 1 << 20;
/** The slicing of an apply and of an index build, as the sync does (`sync.ts`). */
const SLICE_MS = 50;
const APPLY_CHUNK = 50;
const APPLY_MAX = 1000;
const INDEX_CHUNK = 2000;
const INDEX_MAX = 1 << 20;
/** The bandwidths a download is modelled at, in Mbit/s. */
const RATES = [10, 50];

/** Formats a duration in milliseconds. */
const ms = (n) => `${n.toFixed(n < 10 ? 2 : 1)} ms`;
/** Formats a byte count in megabytes. */
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
/** The high-resolution clock, in milliseconds. */
const now = () => performance.now();
/** The middle value of `a`, the upper one for an even count. */
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

/**
 * A fixed amount of integer work, so the table shows how much CPU throttling reaches the worker.
 */
function spin() {
	const start = now();
	let x = 1;
	for (let i = 0; i < 100_000_000; i++) x = (x * 1103515245 + 12345) | 0;
	return { ms: now() - start, x };
}

/** The size of the slice after one of `limit` that took `took` ms, as the sync sizes it. */
const slice = (limit, took, max) =>
	Math.max(1, Math.min(max, limit * 2, took > 0 ? Math.floor((limit * SLICE_MS) / took) : max));

/**
 * Calls `step(limit)` until it says it is done, yielding between calls and sizing each as the
 * sync does (no slice below `floor`), and resolves with how long each call held the worker.
 */
async function sliced(step, first, max, floor = 1) {
	const holds = [];
	let limit = first;
	for (let done = false; !done;) {
		const before = now();
		done = step(limit);
		const took = now() - before;
		holds.push(took);
		limit = Math.max(floor, slice(limit, took, max));
		await new Promise((resolve) => setTimeout(resolve));
	}
	return holds;
}

/** The slices' count and how long they held the worker: median, 99th percentile and longest. */
function holdsRow(holds) {
	const sorted = [...holds].sort((a, b) => a - b);
	const p99 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))];
	return `${holds.length} slices, median ${ms(median(holds))}, p99 ${ms(p99)}, longest ${ms(sorted[sorted.length - 1])}`;
}

/** Runs `fn` `times` times and reports the first (cold) run, the median and the slowest. */
function timed(fn, times) {
	const all = [];
	for (let i = 0; i < times; i++) {
		const start = now();
		fn(i);
		all.push(now() - start);
	}
	return `first ${ms(all[0])}, median ${ms(median(all))}, max ${ms(Math.max(...all))}`;
}

/** Bytes of storage the origin uses, as the browser estimates. */
async function storageUsage() {
	return (await navigator.storage.estimate()).usage;
}

/**
 * Bootstraps `import.db` as the sync does: downloads `/data/device.db.gz` into a plain OPFS file,
 * then inflates it into the pool from there, checking its hash, and opens it. The download's
 * network time is modelled from its size at each of `RATES`, since the bench serves it locally.
 */
async function importPhase(rows) {
	const section = 'bootstrap by snapshot';
	const usage = await storageUsage();
	const etag = (await (await fetch('/data/sha256')).text()).trim();
	const root = await navigator.storage.getDirectory();
	const handle = await root.getFileHandle('download.gz', { create: true });
	const download = await handle.createSyncAccessHandle();
	const start = now();
	const response = await fetch('/data/device.db.gz');
	let at = 0;
	for await (const chunk of response.body) at += download.write(chunk, { at });
	download.flush();
	const downloaded = now() - start;
	const peak = (await storageUsage()) - usage;
	const inflated = Number(
		(await fetch('/data/device.db', { method: 'HEAD' })).headers.get('content-length')
	);
	const importStart = now();
	const size = download.getSize();
	const target = await Import.begin('import.db');
	let longest = 0;
	const chunk = new Uint8Array(CHUNK);
	for (let from = 0; from < size;) {
		const read = download.read(chunk, { at: from });
		const before = now();
		target.write(chunk.subarray(0, read));
		longest = Math.max(longest, now() - before);
		from += read;
	}
	target.finish(etag);
	const imported = now() - importStart;
	download.close();
	const openStart = now();
	(await Catalog.open('import.db')).free();
	const opened = now() - openStart;
	const peakWithImport = (await storageUsage()) - usage;
	await root.removeEntry('download.gz');
	const device = downloaded + imported + opened;
	rows.push(
		[section, 'database file', mb(inflated)],
		[section, 'gzipped download', mb(size)],
		[section, 'write the download to OPFS (local fetch)', ms(downloaded)],
		[section, 'inflate, hash and import into the pool', ms(imported)],
		[section, 'longest single write call', ms(longest)],
		[section, 'open', ms(opened)],
		[section, 'device time, total', ms(device)],
		...RATES.map((rate) => [
			section,
			`end to end at ${rate} Mbit/s (download modelled)`,
			ms((size * 8) / (rate * 1000) + device)
		]),
		[section, 'OPFS grew by, download alone', mb(peak)],
		[section, 'OPFS grew by, download and import', mb(peakWithImport)],
		[section, 'OPFS grew by, after the download is deleted', mb((await storageUsage()) - usage)]
	);
}

/** Each sort the tracks list and a library recipe offer. */
const SORTS = ['name', 'artist', 'album', 'dateAdded', 'releaseDate', 'duration'];

/** Opens `db` cold and measures what a page waits for, through the catalog's shared queries. */
async function queryPhase(rows, db, spawned, library) {
	const section = `queries on ${db}`;
	const compileStart = now();
	const module = await WebAssembly.compileStreaming(fetch(WASM));
	const compiled = now() - compileStart;
	const initStart = now();
	const exports = await init({ module_or_path: module });
	const initialised = now() - initStart;
	const installStart = now();
	await storeNames();
	const installed = now() - installStart;
	const reserveStart = now();
	await storeReserve(2 * (1 + 2));
	const reserved = now() - reserveStart;
	const openStart = now();
	const catalog = await Catalog.open(db);
	const opened = now() - openStart;
	const query = (name, params) => catalog.query('1', library, name, JSON.stringify(params));
	const firstStart = now();
	const first = query('listTracks', { limit: 100 });
	const answered = now() - firstStart;
	rows.push(
		[section, 'wasm fetch and compile', ms(compiled)],
		[section, 'wasm instantiate', ms(initialised)],
		[section, 'pool install (sahpool)', ms(installed)],
		[section, 'pool reserve for one library', ms(reserved)],
		[section, 'open on OPFS', ms(opened)],
		[section, 'first page query', ms(answered)],
		[section, 'worker spawn to first answer', ms(Date.now() - spawned)],
		[section, 'first page bytes', String(first.length)]
	);

	for (const sort of SORTS) {
		const page = (cursor) => query('listTracks', { sort, limit: 100, cursor });
		const { nextCursor } = JSON.parse(page());
		rows.push(
			[section, `tracks by ${sort}: page 1 of 100`, timed(() => page(), 20)],
			[section, `tracks by ${sort}: page 2 (keyset)`, timed(() => page(nextCursor), 20)]
		);
	}

	// Totals: a single tag filtering alone and the unfiltered list have stored counts; a filter of
	// several groups counts from its smallest group.
	const tags = (params) => JSON.parse(query('listTags', { limit: 100, ...params })).items;
	const moods = tags({ type: 'mood' });
	const [genre] = tags({ type: 'genre', sort: 'trackCount', order: 'desc' });
	const mood = moods.find(({ name }) => name === 'Mood 100000ppm');
	const counted = (tagAll) => query('listTracks', { tagAll, limit: 1 });
	rows.push([section, 'total, unfiltered list (stored)', timed(() => counted(undefined), 20)]);
	for (const { id, name } of [genre, ...moods]) {
		const { total } = JSON.parse(counted(id));
		rows.push([
			section,
			`total, one tag alone: ${name} (${total} tracks)`,
			timed(() => counted(id), 10)
		]);
	}
	rows.push([
		section,
		`total, ${genre.name} + ${mood.name}, counted from the smaller group`,
		timed(() => counted(`${genre.id},${mood.id}`), 10)
	]);

	const albumTracks = (albumId) => query('listTracks', { albumId, sort: 'album', limit: 1000 });
	const albums = JSON.parse(query('listAlbums', { limit: 100 })).items;
	rows.push([
		section,
		'album tracks: 100 albums',
		timed((i) => albumTracks(albums[i].id), albums.length)
	]);

	// A recipe's read: every track's ID in the sort's order, with its list hash.
	for (const sort of SORTS) {
		const recipe = { type: 'library', filters: {}, sort, order: 'asc' };
		rows.push([
			section,
			`resolve and hash a library recipe by ${sort}`,
			timed(() => query('resolveRecipe', { recipe }), 3)
		]);
	}
	rows.push([
		section,
		'wasm linear memory after the queries',
		mb(exports.memory.buffer.byteLength)
	]);
	rows.push([section, 'CPU calibration (100M integer steps)', ms(spin().ms)]);
}

/** Builds the search index of `import.db` and measures it, with the searches it answers. */
async function indexPhase(rows, library) {
	const section = 'search index on import.db';
	const exports = await init({ module_or_path: WASM });
	const catalog = await Catalog.open('import.db');
	const memory = () => mb(exports.memory.buffer.byteLength);
	/** Runs a search for `q` and returns the length of the answer. */
	const search = (q) =>
		catalog.query('1', library, 'search', JSON.stringify({ q, sectionLimit: 12 })).length;
	/** One build in slices, as the sync runs it: its total, with the yields, and its holds. */
	const build = async () => {
		const start = now();
		catalog.indexBegin(library);
		const holds = await sliced((limit) => catalog.indexStep(limit), INDEX_CHUNK, INDEX_MAX);
		return [ms(now() - start), holdsRow(holds)];
	};
	rows.push([section, 'wasm linear memory before the build (SQLite open)', memory()]);
	const [first, firstHolds] = await build();
	rows.push(
		[section, 'first build in slices (a search waits this long)', first],
		[section, 'first build, holds of the worker', firstHolds],
		[section, 'wasm linear memory after the first build', memory()]
	);
	for (let i = 1; i <= 3; i++) {
		const [again, holds] = await build();
		rows.push(
			[section, `rebuild ${i} in slices (a stale index, after its spacing)`, again],
			[section, `rebuild ${i}, holds of the worker`, holds]
		);
	}
	rows.push(
		[section, 'wasm linear memory after three rebuilds', memory()],
		[section, 'search "love" with the index built', timed(() => search('love'), 20)],
		[section, 'search "the beat" with the index built', timed(() => search('the beat'), 20)],
		[section, 'CPU calibration (100M integer steps)', ms(spin().ms)]
	);
	return catalog;
}

/**
 * Resolves a library recipe as a queue start does on the device: the catalog's `resolveRecipe`
 * (read, sort and hash in wasm), then the page-side steps the queue worker adds to its answer.
 */
async function recipePhase(rows, library) {
	const section = 'recipe start on import.db';
	await init({ module_or_path: WASM });
	const catalog = await Catalog.open('import.db');
	for (const sort of ['name', 'album']) {
		const params = JSON.stringify({ recipe: { type: 'library', filters: {}, sort, order: 'asc' } });
		let answer;
		let parsed;
		const resolve = () => (answer = catalog.query('1', library, 'resolveRecipe', params));
		rows.push(
			[section, `resolve and hash by ${sort} (wasm query, JSON out)`, timed(resolve, 3)],
			[section, `  answer size`, mb(answer.length)],
			[
				section,
				`  structuredClone of the answer (the channel hop)`,
				timed(() => structuredClone(answer), 3)
			],
			[section, `  JSON.parse of the answer`, timed(() => (parsed = JSON.parse(answer)), 3)],
			[
				section,
				`  JSON.stringify of the list body`,
				timed(() => JSON.stringify({ libraryId: library, tracks: parsed.ids }), 3)
			],
			[
				section,
				`whole path by ${sort}, as a start runs it`,
				timed(() => {
					const found = JSON.parse(structuredClone(resolve()));
					JSON.stringify({ libraryId: library, tracks: found.ids });
				}, 3)
			]
		);
	}
	rows.push([section, 'CPU calibration (100M integer steps)', ms(spin().ms)]);
	catalog.free();
}

/** The share of the library each catch-up applies, in percent. */
const SHARES = [1, 5, 10, 25];

/**
 * Catches `import.db` up by feed pages holding each of `SHARES` of the library's entities, as
 * the sync does: each page fetched gzipped, parsed and staged, then the staged changes applied
 * in slices, yielding between them. The pages' network time is modelled from
 * their gzipped size at each of `RATES`. The changes rewrite entities the file already holds.
 */
async function catchUpPhase(rows, library) {
	const section = 'catch-up by feed pages';
	await init({ module_or_path: WASM });
	const catalog = await Catalog.open('import.db');
	const total = (name) => JSON.parse(catalog.query('1', library, name, '{"limit":1}')).total;
	const entities = ['listTracks', 'listAlbums', 'listArtists'].map(total).reduce((a, b) => a + b);
	rows.push([section, 'entities', String(entities)]);
	for (const share of SHARES) {
		const wanted = Math.ceil((entities * share) / 100);
		let staged = 0;
		let bytes = 0;
		let through = 0;
		const pullStart = now();
		for (let page = 0; staged < wanted; page++) {
			const response = await fetch(`/data/changes/${String(page).padStart(4, '0')}.json.gz`);
			const body = await response.arrayBuffer();
			bytes += body.byteLength;
			const text = await new Response(
				new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip'))
			).text();
			const { changes, epoch } = JSON.parse(text);
			const taken = changes.slice(0, wanted - staged);
			catalog.stage('library', epoch, JSON.stringify(taken));
			staged += taken.length;
			through = taken[taken.length - 1].position;
		}
		const pulled = now() - pullStart;
		const applyStart = now();
		const holds = await sliced(
			(limit) => catalog.commit('library', BigInt(through), limit),
			APPLY_CHUNK,
			APPLY_MAX,
			APPLY_CHUNK
		);
		const applied = now() - applyStart;
		const label = `${share}% (${staged} changes)`;
		rows.push(
			[section, `${label}: gzipped pages`, mb(bytes)],
			[section, `${label}: fetch, inflate, parse, stage`, ms(pulled)],
			[section, `${label}: apply`, ms(applied)],
			[section, `${label}: holds of the worker`, holdsRow(holds)],
			...RATES.map((rate) => [
				section,
				`${label}: end to end at ${rate} Mbit/s (download modelled)`,
				ms((bytes * 8) / (rate * 1000) + pulled + applied)
			])
		);
	}
	rows.push([section, 'CPU calibration (100M integer steps)', ms(spin().ms)]);
	catalog.free();
}

/** The slicing of a sweep and of a reconcile, as the sync does. */
const SWEEP_CHUNK = 2000;
const SWEEP_MIN = 500;
const SWEEP_MAX = 50_000;
const RECONCILE_CHUNK = 100;
const RECONCILE_MAX = 500;
/** The rows the start repair reads, and the files it looks up, at a time (`engine.ts`). */
const REPAIR_SLICE = 2000;

/**
 * Measures how long the downloads' work holds the worker on `import.db`, with a sidecar attached as
 * the sync does: a start with nothing pinned, sweeps with mixed pins, a library pin's sweep, the
 * reconcile after a slice of 500 tracks, with mixed pins and with the library pinned and every
 * touched track's row to insert again (the worst case), the start repair's reads, `followPins` with
 * 2,000 album pins, and the device's own writes with a pinned 10,000-track playlist.
 */
async function downloadsPhase(rows, library) {
	const section = 'downloads on import.db';
	await init({ module_or_path: WASM });
	await storeReserve(2 * (1 + 2));
	const catalog = await Catalog.open('import.db');
	/** The parsed answer to the query `name` of the library. */
	const query = (name, params) =>
		JSON.parse(catalog.query('1', library, name, JSON.stringify(params)));
	/** The IDs of the first `n` items of the list `name`, a page of 100 at a time. */
	const ids = (name, n) => {
		const found = [];
		for (let cursor; found.length < n;) {
			const page = query(name, { limit: 100, cursor });
			found.push(...page.items.map((item) => item.id));
			if (!(cursor = page.nextCursor)) break;
		}
		return found.slice(0, n);
	};
	/** A whole sweep of the library in slices, as the sync runs one, and its holds of the worker. */
	const sweep = () => {
		let from = 0n;
		return sliced(
			(limit) => (from = catalog.sweep(library, from, limit, Date.now())) === undefined,
			SWEEP_CHUNK,
			SWEEP_MAX,
			SWEEP_MIN
		);
	};
	/**
	 * Applies the first 500 track changes of feed page `page` in one commit and times the
	 * reconcile that follows it, as the sync runs one: the pins followed, then each transaction.
	 * With `again`, the touched tracks' rows are deleted first, so every wanted one is inserted.
	 */
	const reconcile = async (page, again) => {
		const response = await fetch(`/data/changes/${String(page).padStart(4, '0')}.json.gz`);
		const text = await new Response(
			response.body.pipeThrough(new DecompressionStream('gzip'))
		).text();
		const { changes, epoch } = JSON.parse(text);
		const tracks = changes.filter((change) => change.kind === 'track').slice(0, RECONCILE_MAX);
		if (again) {
			catalog.sql(
				`DELETE FROM dl.downloads WHERE track_id IN (${tracks.map((t) => t.id).join(',')})`
			);
		}
		catalog.stage('library', epoch, JSON.stringify(tracks));
		catalog.commit('library', BigInt(tracks.at(-1).position), RECONCILE_MAX);
		const before = now();
		catalog.followPins(false, Date.now());
		const followed = now() - before;
		const holds = await sliced(
			(limit) => catalog.reconcile(limit, Date.now()),
			RECONCILE_CHUNK,
			RECONCILE_MAX,
			RECONCILE_CHUNK
		);
		return { followed, holds };
	};
	/** A row of the three reconciles' holds: pins followed, then the reconciles. */
	const reconciles = async (label, pages, again) => {
		const runs = [];
		for (const page of pages) runs.push(await reconcile(page, again));
		rows.push(
			[section, `${label}: follow the pins`, runs.map(({ followed }) => ms(followed)).join(', ')],
			[section, `${label}: reconcile`, holdsRow(runs.flatMap(({ holds }) => holds))]
		);
	};

	const attachStart = now();
	const attached = catalog.attachDownloads('dl-bench.db');
	rows.push([section, `attach a new sidecar (${attached})`, ms(now() - attachStart)]);
	// A start's sweep and what follows it, with nothing pinned: two checks of the sidecar.
	rows.push([
		section,
		'start with nothing pinned',
		timed(() => catalog.idle() && catalog.idle(), 20)
	]);

	const albums = ids('listAlbums', 200);
	const artists = ids('listArtists', 50);
	const pinned = ids('listTracks', 100);
	const pinStart = now();
	for (const id of albums) catalog.pin('album', id, Date.now());
	for (const id of artists) catalog.pin('artist', id, Date.now());
	for (const id of pinned) catalog.pin('track', id, Date.now());
	rows.push([
		section,
		`pin ${albums.length} albums, ${artists.length} artists, ${pinned.length} tracks`,
		ms(now() - pinStart)
	]);
	rows.push(
		[section, 'sweep, mixed pins, rows to insert', holdsRow(await sweep())],
		[section, 'sweep, mixed pins, steady', holdsRow(await sweep())]
	);
	await reconciles('500 touched tracks, mixed pins', [0, 1, 2], false);

	catalog.pin('library', library, Date.now());
	rows.push(
		[section, 'pin the library: its sweep', holdsRow(await sweep())],
		[section, 'sweep, library pinned, steady', holdsRow(await sweep())]
	);
	await reconciles('500 touched tracks, library pinned, every row inserted', [3, 4, 5], true);

	// The start repair's reads, every row held whole: the rows a page at a time, as the engine
	// reads them against the files listed, and the rows of a shard's worth of files.
	catalog.sql("UPDATE dl.downloads SET state = 'done', size = 1000, bytes = 1000, etag = 'e'");
	const pages = [];
	let held = 0;
	for (let after = '0'; ;) {
		const before = now();
		const page = JSON.parse(catalog.doneAfter(after, REPAIR_SLICE));
		pages.push(now() - before);
		if (page.length === 0) break;
		held += page.length;
		after = page.at(-1).track;
		await new Promise((resolve) => setTimeout(resolve));
	}
	const files = ids('listTracks', REPAIR_SLICE);
	rows.push(
		[section, `start repair: ${held} rows held whole, ${REPAIR_SLICE} a read`, holdsRow(pages)],
		[section, 'start repair: total of the reads', ms(pages.reduce((sum, took) => sum + took, 0))],
		[
			section,
			`start repair: the rows of ${files.length} files`,
			timed(() => catalog.untracked(files), 20)
		]
	);

	// `followPins` with 2,000 album pins, as each library slice and each settle runs it.
	for (const id of ids('listAlbums', 2000)) catalog.pin('album', id, Date.now());
	rows.push(
		[
			section,
			'follow 2,000 album pins (and the rest), in a slice',
			timed(() => catalog.followPins(false, Date.now()), 10)
		],
		[
			section,
			'follow 2,000 album pins (and the rest), settled',
			timed(() => catalog.followPins(true, Date.now()), 10)
		]
	);

	// The device's own writes with a pinned 10,000-track playlist, each timed whole as `sync.ts`'s
	// `mutate` makes it: the tracks it names read (an edit's from the file) and recomputed after
	// it alone, and, for comparison, the scope marked before it and reconciled after it, as
	// `deletePlaylist` still takes.
	let made = 0;
	/** Makes the write `name` with `args` one way or the other, and answers how long it took. */
	const write = (name, args, scoped) => {
		const started = now();
		let named = [];
		if (scoped === undefined) named = undefined;
		else if (scoped) catalog.scopeMark();
		else if (name === 'editPlaylist') named = catalog.editedTracks(library, JSON.stringify(args));
		else named = args.items ?? [args.trackId];
		const call = { id: `w/${++made}`, name, args, at: Date.now() };
		catalog.applyCalls('1', library, JSON.stringify([call]), false);
		if (scoped) while (catalog.scopeReconcile(RECONCILE_MAX) > 0);
		else if (named) catalog.reconcileTracks(named);
		return now() - started;
	};
	/** Two rows of 10 writes `name`, made each way: `argsOf(i)` the `i`th write's arguments. */
	const writes = (label, name, argsOf, ways = [true, false]) => {
		for (const scoped of ways) {
			const took = Array.from({ length: 10 }, (_, i) =>
				write(name, argsOf(scoped ? i : 10 + i), scoped)
			);
			const way = { true: 'by the scope', false: 'by its tracks' }[scoped] ?? 'the write alone';
			rows.push([
				section,
				`${label}, a 10,000-track playlist ${scoped === undefined ? 'unpinned' : 'pinned'}: ${way}`,
				`first ${ms(took[0])}, median ${ms(median(took))}, max ${ms(Math.max(...took))}`
			]);
		}
	};
	/** A playlist `id` of `kind` holding 10,000 tracks none of `files` is, pinned. */
	const playlist = (id, kind) => {
		catalog.sql(
			`INSERT INTO playlists (id, library_id, user_id, kind, title, folded, sort_key, pinned,
				created_at, modified_at, track_count)
			 VALUES (${id}, ${library}, 1, '${kind}', 'P', 'p', x'70', 1, 0, 0, 10000);
			 INSERT INTO playlist_items (playlist_id, key, library_id, track_id, added_at)
			 SELECT ${id}, row_number() OVER (ORDER BY id) * 1048576, library_id, id, 0 FROM tracks
			 WHERE library_id = ${library} AND id NOT IN (${files.join(',')}) ORDER BY id LIMIT 10000`
		);
		catalog.pin('playlist', String(id), Date.now());
	};
	/** The last twenty tracks playlist `id` holds. */
	const last20 = (id) =>
		JSON.parse(
			catalog.value(
				`SELECT json_group_array(CAST(track_id AS TEXT)) FROM (SELECT track_id
				 FROM playlist_items WHERE playlist_id = ${id} ORDER BY key DESC LIMIT 20)`
			)
		);
	// Without the library's pin, which would want every track whatever the writes change.
	catalog.unpin('library', library);
	await sweep();
	const liked = 900_001;
	playlist(liked, 'liked');
	const outside = files.slice(-20);
	writes('a like', 'like', (i) => ({ trackId: outside[i] }));
	writes('an unlike', 'unlike', (i) => ({ trackId: outside[i] }));
	const inside = last20(liked);
	writes('a hide', 'hide', (i) => ({ trackId: inside[i] }));
	writes('an unhide', 'unhide', (i) => ({ trackId: inside[i] }));
	catalog.unpin('playlist', String(liked));
	const saved = String(900_002);
	playlist(saved, 'saved');
	writes('an item added', 'appendToPlaylist', (i) => ({ playlistId: saved, items: [outside[i]] }));
	writes('an item removed', 'editPlaylist', () => ({
		playlistId: saved,
		ops: [{ op: 'remove', positions: [5000] }]
	}));
	// The baseline: the same edits with the playlist unpinned, so no downloads work comes with them.
	catalog.unpin('playlist', saved);
	writes('an item added', 'appendToPlaylist', (i) => ({ playlistId: saved, items: [outside[i]] }), [
		undefined
	]);
	writes(
		'an item removed',
		'editPlaylist',
		() => ({ playlistId: saved, ops: [{ op: 'remove', positions: [5000] }] }),
		[undefined]
	);
	rows.push([section, 'CPU calibration (100M integer steps)', ms(spin().ms)]);
	catalog.free();
}

/** The files the repair phase lists, in two rounds: the first, then all. */
const REPAIR_FILES = [50_000, 500_000];

/** The shard directory of a track's file, as `files.ts`'s `path` names it. */
function shardOf(track) {
	let hash = 0;
	for (let i = 0; i < track.length; i++) hash = (hash * 31 + track.charCodeAt(i)) & 0xff;
	return hash.toString(16).padStart(2, '0');
}

/**
 * Measures the start repair as the engine runs it (D58), at each of `REPAIR_FILES` files with a row
 * held whole for each: the files' names listed a shard directory at a time, the rows read
 * `REPAIR_SLICE` at a time with a yield after each, the two compared, and the files left asked
 * for their rows. The whole is how long the library's downloads wait behind it at a start.
 */
async function repairPhase(rows, library) {
	const section = 'start repair, names only';
	await init({ module_or_path: WASM });
	await storeReserve(2 * (1 + 2));
	const catalog = await Catalog.open('import.db');
	catalog.attachDownloads('dl-repair.db');
	catalog.pin('library', library, Date.now());
	for (let from = 0n; from !== undefined;) from = catalog.sweep(library, from, 50_000, Date.now());
	const tracks = JSON.parse(
		catalog.value(
			'SELECT json_group_array(CAST(track_id AS TEXT)) FROM (SELECT track_id FROM dl.downloads ORDER BY track_id)'
		)
	);
	const opfs = await navigator.storage.getDirectory();
	let dir = opfs;
	for (const name of ['audio', '1', library])
		dir = await dir.getDirectoryHandle(name, { create: true });
	const shards = new Map();
	let made = 0;
	for (const count of REPAIR_FILES) {
		const createStart = now();
		for (; made < count; made += 1000) {
			await Promise.all(
				tracks.slice(made, Math.min(count, made + 1000)).map(async (track) => {
					const shard = shardOf(track);
					if (!shards.has(shard))
						shards.set(shard, dir.getDirectoryHandle(shard, { create: true }));
					await (await shards.get(shard)).getFileHandle(track, { create: true });
				})
			);
		}
		catalog.sql(
			`UPDATE dl.downloads SET state = 'done', size = 1000, bytes = 1000, etag = 'e'
			 WHERE track_id <= ${tracks[count - 1]}`
		);
		const created = now() - createStart;

		const start = now();
		const held = new Set();
		const listings = [];
		let longestName = 0;
		for await (const shard of dir.keys()) {
			const before = now();
			let last = before;
			for await (const name of (await dir.getDirectoryHandle(shard)).keys()) {
				held.add(name);
				longestName = Math.max(longestName, now() - last);
				last = now();
			}
			listings.push(now() - before);
		}
		const listed = now() - start;
		const pages = [];
		let gone = 0;
		for (let after = '0'; ;) {
			const before = now();
			const page = JSON.parse(catalog.doneAfter(after, REPAIR_SLICE));
			for (const row of page) if (!held.delete(row.track)) gone++;
			pages.push(now() - before);
			if (page.length === 0) break;
			after = page.at(-1).track;
			await new Promise((resolve) => setTimeout(resolve));
		}
		const files = [...held];
		let untracked = 0;
		for (let i = 0; i < files.length; i += REPAIR_SLICE)
			untracked += catalog.untracked(files.slice(i, i + REPAIR_SLICE)).length;
		const total = now() - start;
		if (gone !== 0 || untracked !== 0)
			throw new Error(`repair found ${gone} gone, ${untracked} untracked`);
		rows.push(
			[section, `${count} files: create them (setup, not the repair)`, ms(created)],
			[section, `${count} files: list the names, ${listings.length} shards`, ms(listed)],
			[section, `${count} files: a shard's listing`, holdsRow(listings)],
			[section, `${count} files: the longest wait for one name`, ms(longestName)],
			[section, `${count} files: read the done rows, ${REPAIR_SLICE} a read`, holdsRow(pages)],
			[section, `${count} files: the downloads wait behind the repair`, ms(total)]
		);
	}
	rows.push([section, 'CPU calibration (100M integer steps)', ms(spin().ms)]);
	catalog.free();
}

/** The files the unpin phase frees, the first of them one transaction a file as before (D60). */
const UNPIN_FILES = 50_000;
const UNPIN_ONE_BY_ONE = 2000;
/** The files the deletion pass removes between two downloads, as `engine.ts` has it. */
const DELETE_SLICE = 10;

/**
 * Measures an unpin of `UNPIN_FILES` done files freed as the deletion pass frees them (D60): the
 * unwanted rows read before each file, the file removed, and each slice's rows forgotten in one
 * transaction, a yield between slices. The first `UNPIN_ONE_BY_ONE` are freed one transaction a
 * file, as before, for a figure from the same machine.
 */
async function unpinPhase(rows, library) {
	const section = 'an unpin frees its files';
	await init({ module_or_path: WASM });
	await storeReserve(2 * (1 + 2));
	const catalog = await Catalog.open('import.db');
	catalog.attachDownloads('dl-unpin.db');
	catalog.sql(
		`DELETE FROM dl.downloads;
		 WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${UNPIN_FILES})
		 INSERT INTO dl.downloads (track_id, wanted, state, size, bytes, etag, unwanted_at)
		 SELECT i, 0, 'done', 1000, 1000, 'e', 0 FROM n`
	);
	let dir = await navigator.storage.getDirectory();
	for (const name of ['audio', '1', library])
		dir = await dir.getDirectoryHandle(name, { create: true });
	const shards = new Map();
	/** The shard directory of `track`'s file, created on first use. */
	const shard = (track) => {
		const name = shardOf(track);
		if (!shards.has(name)) shards.set(name, dir.getDirectoryHandle(name, { create: true }));
		return shards.get(name);
	};
	for (let made = 1; made <= UNPIN_FILES; made += 1000) {
		await Promise.all(
			Array.from({ length: Math.min(1000, UNPIN_FILES - made + 1) }, async (_, i) =>
				(await shard(String(made + i))).getFileHandle(String(made + i), { create: true })
			)
		);
	}
	const yieldNow = () => new Promise((resolve) => setTimeout(resolve));
	/** The unwanted rows the pass reads, `n` at most. */
	const unwanted = (n) => catalog.unwanted(n, Date.now() - 86_400_000, Date.now());

	const oneStart = now();
	for (let i = 0; i < UNPIN_ONE_BY_ONE; i++) {
		const [track] = unwanted(1);
		await (await shard(track)).removeEntry(track);
		catalog.forget([track]);
		if (i % DELETE_SLICE === DELETE_SLICE - 1) await yieldNow();
	}
	const oneByOne = now() - oneStart;

	const start = now();
	const holds = [];
	let freed = 0;
	for (;;) {
		const before = now();
		const removed = [];
		while (removed.length < DELETE_SLICE) {
			const track = unwanted(DELETE_SLICE).find((track) => !removed.includes(track));
			if (track === undefined) break;
			await (await shard(track)).removeEntry(track);
			removed.push(track);
		}
		if (removed.length === 0) break;
		catalog.forget(removed);
		freed += removed.length;
		holds.push(now() - before);
		await yieldNow();
	}
	const sliced = now() - start;
	const minutes = (took, files) => `${(((took / files) * UNPIN_FILES) / 60_000).toFixed(1)} min`;
	rows.push(
		[section, `${UNPIN_ONE_BY_ONE} files, a transaction each`, ms(oneByOne)],
		[section, `so ${UNPIN_FILES} files, a transaction each`, minutes(oneByOne, UNPIN_ONE_BY_ONE)],
		[section, `${freed} files, a transaction a slice of ${DELETE_SLICE}`, ms(sliced)],
		[section, `so ${UNPIN_FILES} files, a transaction a slice`, minutes(sliced, freed)],
		[section, 'a slice', holdsRow(holds)]
	);
	if (catalog.value('SELECT count(*) FROM dl.downloads') !== '0')
		throw new Error('the unpin left rows');
	rows.push([section, 'CPU calibration (100M integer steps)', ms(spin().ms)]);
	catalog.free();
}

/** The lyrics bodies the extras phase opens, a page of them at a time as `heldLyrics` does. */
const EXTRAS_BODIES = 10_000;
const EXTRAS_PAGE = 100;
/** The bytes of a nonce, as `cipher.ts` lays a sealed body out: nonce, then ciphertext. */
const NONCE_BYTES = 8;

/** A body's counter block under `nonce` from block 0, as `cipher.ts` builds it. */
const counter = (nonce) => {
	const block = new Uint8Array(16);
	block.set(nonce);
	return block;
};

/**
 * Measures opening the sealed lyrics of 10,000 downloaded tracks (A15, A17): each body is the JSON of
 * synced lyrics of about 2 KB, sealed as `sealBody` does under an AES-CTR key and opened as
 * `openBody` then `heldLyrics` do (decrypt, decode, parse), a page of 100 at a time, the page's
 * bodies concurrently. `cipher.ts` is TypeScript, which this plain worker cannot import, so its two
 * lines are repeated here.
 */
async function extrasPhase(rows) {
	const section = 'opening held lyrics';
	const key = await crypto.subtle.generateKey({ name: 'AES-CTR', length: 256 }, false, [
		'encrypt',
		'decrypt'
	]);
	const lines = Array.from({ length: 24 }, (_, i) => ({
		startMs: i * 4000,
		text: `Line ${i} of a song, sung at about the length of a real one`
	}));
	const json = new TextEncoder().encode(JSON.stringify({ kind: 'synced', lines, plain: null }));
	const sealed = [];
	for (let i = 0; i < EXTRAS_BODIES; i++) {
		const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
		const body = new Uint8Array(
			await crypto.subtle.encrypt(
				{ name: 'AES-CTR', counter: counter(nonce), length: 64 },
				key,
				json
			)
		);
		const whole = new Uint8Array(NONCE_BYTES + body.length);
		whole.set(nonce);
		whole.set(body, NONCE_BYTES);
		sealed.push(whole);
	}
	/** Opens one body as `openBody` and the reader of it do. */
	const open = async (body) => {
		const plain = await crypto.subtle.decrypt(
			{ name: 'AES-CTR', counter: counter(body.subarray(0, NONCE_BYTES)), length: 64 },
			key,
			body.subarray(NONCE_BYTES)
		);
		return JSON.parse(new TextDecoder().decode(plain));
	};
	const pages = [];
	const begun = now();
	for (let at = 0; at < sealed.length; at += EXTRAS_PAGE) {
		const page = now();
		const opened = await Promise.all(sealed.slice(at, at + EXTRAS_PAGE).map(open));
		pages.push(now() - page);
		if (opened[0].lines.length !== lines.length) throw new Error('a body opened wrongly');
	}
	const total = now() - begun;
	rows.push(
		[section, `${EXTRAS_BODIES} bodies of ${json.length} bytes: total`, ms(total)],
		[section, `a page of ${EXTRAS_PAGE}: median`, ms(median(pages))],
		[section, `a page of ${EXTRAS_PAGE}: slowest`, ms(Math.max(...pages))],
		[section, 'CPU calibration (100M integer steps)', ms(spin().ms)]
	);
}

/** The lyrics a lyric build reads, and those of one slice of it, as the sync's build does. */
const SLICE_LYRICS = 10_000;
const LYRIC_SLICE = 100;
/** The longest a lyric build slice may hold the catalog worker with the CPU throttled. */
const LYRIC_SLICE_BOUND = 100;

/**
 * Measures what one slice of a lyric index's build costs the catalog worker (A17): reading a page of
 * 100 sealed lyrics from a sidecar on OPFS (`lyrics`), opening each (decrypt, decode, parse) and
 * writing it as JSON again, as `heldLyrics` and the sync's build do, and posting the slice to a
 * lyric worker that acknowledges it, which the next slice waits for. The bodies are the extras
 * phase's synced lyrics of about 2 KB. Fails over `LYRIC_SLICE_BOUND` ms with the CPU `throttled`.
 */
async function lyricSlicePhase(rows, throttled) {
	const section = 'a lyric build slice in the catalog worker';
	await init({ module_or_path: WASM });
	await storeReserve(2 * (1 + 2));
	const catalog = Catalog.openInMemory();
	const attached = catalog.attachDownloads('lyric-slice-dl.db');
	if (attached !== 'ok') throw new Error(`the sidecar would not attach: ${attached}`);
	const key = await crypto.subtle.generateKey({ name: 'AES-CTR', length: 256 }, false, [
		'encrypt',
		'decrypt'
	]);
	const lines = Array.from({ length: 24 }, (_, i) => ({
		startMs: i * 4000,
		text: `Line ${i} of a song, sung at about the length of a real one`
	}));
	const json = new TextEncoder().encode(JSON.stringify({ kind: 'synced', lines, plain: null }));
	const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
	catalog.sql('DELETE FROM dl.lyrics');
	for (let at = 0; at < SLICE_LYRICS; at += 500) {
		const values = [];
		for (let track = at + 1; track <= at + 500; track++) {
			const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
			const body = await crypto.subtle.encrypt(
				{ name: 'AES-CTR', counter: counter(nonce), length: 64 },
				key,
				json
			);
			values.push(`(${track}, X'${hex(nonce)}${hex(new Uint8Array(body))}')`);
		}
		catalog.sql(`INSERT INTO dl.lyrics (track_id, body) VALUES ${values.join(', ')}`);
	}
	// The lyric worker's stand-in: it acknowledges each slice, as the lyric worker does once added.
	const script = 'onmessage = ({ data }) => postMessage(data.id);';
	const lyricWorker = new Worker(
		URL.createObjectURL(new Blob([script], { type: 'text/javascript' }))
	);
	const acknowledged = (id) =>
		new Promise((resolve) => {
			lyricWorker.onmessage = ({ data }) => data === id && resolve();
		});
	/** Opens one body as `openBody` and `heldLyrics` do. */
	const open = async (body) => {
		const plain = await crypto.subtle.decrypt(
			{ name: 'AES-CTR', counter: counter(body.subarray(0, NONCE_BYTES)), length: 64 },
			key,
			body.subarray(NONCE_BYTES)
		);
		return JSON.parse(new TextDecoder().decode(plain));
	};
	const reads = [];
	const slices = [];
	let added = 0;
	for (let after = '0', id = 0; ; id++) {
		const begun = now();
		const page = catalog.lyrics(after, LYRIC_SLICE);
		const [tracks, lengths, bodies] = [page.tracks, page.lengths, page.bodies];
		page.free();
		reads.push(now() - begun);
		let at = 0;
		const opened = await Promise.all(
			tracks.map((track, i) => open(bodies.slice(at, (at += lengths[i]))))
		);
		lyricWorker.postMessage({
			type: 'add',
			id,
			tracks,
			lyrics: opened.map((lyrics) => JSON.stringify(lyrics))
		});
		slices.push(now() - begun);
		added += tracks.length;
		await acknowledged(id);
		if (tracks.length < LYRIC_SLICE) break;
		after = tracks.at(-1);
		await new Promise((resolve) => setTimeout(resolve));
	}
	lyricWorker.terminate();
	if (added !== SLICE_LYRICS) throw new Error(`read ${added} lyrics of ${SLICE_LYRICS}`);
	const slowest = Math.max(...slices);
	rows.push(
		[section, `${SLICE_LYRICS} lyrics of ${json.length} bytes, slices`, String(slices.length)],
		[section, `reading a page of ${LYRIC_SLICE}: median`, ms(median(reads))],
		[section, `reading a page of ${LYRIC_SLICE}: slowest`, ms(Math.max(...reads))],
		[section, 'a slice (read, open, post): median', ms(median(slices))],
		[section, 'a slice (read, open, post): slowest', ms(slowest)],
		[
			section,
			`bound: a slice under ${LYRIC_SLICE_BOUND} ms with the CPU throttled`,
			!throttled
				? 'not throttled: not checked'
				: slowest < LYRIC_SLICE_BOUND
					? 'met'
					: `NOT MET: ${ms(slowest)}`
		],
		[section, 'CPU calibration (100M integer steps)', ms(spin().ms)]
	);
	catalog.detachDownloads();
	catalog.free();
}

/** How many matches a search shows, and how many tracks a phrase's window names: 200 and a page. */
const SEARCH_LIMIT = 12;
const SEARCH_WINDOW = 200 + SEARCH_LIMIT;
/** The tag the lyric search phase files most tracks under, and the share of tracks it keeps. */
const MOST_TAG = 9_000_001;
/** How many times each step of the lyric search is timed. */
const SEARCH_RUNS = 10;

/**
 * Measures the catalog worker's part of one lyric `search` on `import.db` (A17), as the sync's
 * steps make it, under a tag filter that keeps nine tracks in ten, since the plan reads the kept
 * sets: the plan (`lyricPlan`, its sets read), the window's 212 sealed lyrics read by ID and
 * opened (decrypt, decode, parse) as `lyricTexts` does, and the answer from the plan
 * (`lyricAnswer`, the shortfall included, over tracks whose `lyrics_kind` is `none` as the file
 * has them), beside the names alone for the same parameters. Then, with every track given lyrics,
 * the answer of a device asked for a slow server with no lyric index (`lyricPlan` and
 * `lyricUnsearched`: the names and `partial`). The lyric worker's window is made up: it names the
 * first kept tracks. The tag, the lyrics and the tracks' lyric kinds are put back after.
 */
async function lyricSearchPhase(rows, library) {
	const section = 'a lyric search on import.db, a tag keeping 9 tracks in 10';
	await init({ module_or_path: WASM });
	await storeReserve(2 * (1 + 2));
	const catalog = await Catalog.open('import.db');
	const attached = catalog.attachDownloads('dl-lyric-search.db');
	if (attached !== 'ok') throw new Error(`the sidecar would not attach: ${attached}`);
	catalog.buildIndex(library);
	catalog.sql(
		`INSERT INTO track_tags (library_id, track_id, tag_id, tag_name)
		 SELECT library_id, id, ${MOST_TAG}, 'Most' FROM tracks WHERE library_id = ${library} AND id % 10 <> 0;
		 INSERT INTO tags (id, library_id, type, name, sort_key, track_count)
		 SELECT ${MOST_TAG}, ${library}, 'mood', 'Most', x'00', count(*) FROM track_tags WHERE tag_id = ${MOST_TAG}`
	);
	const kept = catalog.value(`SELECT track_count FROM tags WHERE id = ${MOST_TAG}`);
	const ids = JSON.parse(
		catalog.value(
			`SELECT json_group_array(CAST(track_id AS TEXT)) FROM (SELECT track_id FROM track_tags WHERE tag_id = ${MOST_TAG} ORDER BY track_id LIMIT ${SEARCH_WINDOW})`
		)
	);
	const key = await crypto.subtle.generateKey({ name: 'AES-CTR', length: 256 }, false, [
		'encrypt',
		'decrypt'
	]);
	const lines = Array.from({ length: 24 }, (_, i) => ({
		startMs: i * 4000,
		text: `Line ${i} of a song, sung at about the length of a real one`
	}));
	const json = new TextEncoder().encode(JSON.stringify({ kind: 'synced', lines, plain: null }));
	const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
	const values = [];
	for (const id of ids) {
		const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
		const body = await crypto.subtle.encrypt(
			{ name: 'AES-CTR', counter: counter(nonce), length: 64 },
			key,
			json
		);
		values.push(`(${id}, X'${hex(nonce)}${hex(new Uint8Array(body))}')`);
	}
	catalog.sql(
		`DELETE FROM dl.lyrics; INSERT INTO dl.lyrics (track_id, body) VALUES ${values.join(', ')}`
	);
	const score = { typos: 0, skipped: false, prefixes: 0, extraWords: 8 };
	const window = JSON.stringify({
		total: ids.length,
		at: 0,
		hits: ids.map((track) => ({ score, track, line: 3 }))
	});
	const params = JSON.stringify({
		q: 'song sung',
		sectionLimit: SEARCH_LIMIT,
		tagAll: String(MOST_TAG)
	});
	const decoder = new TextDecoder();
	/** Opens one body as `lyricTexts` does. */
	const open = async (body) => {
		const plain = await crypto.subtle.decrypt(
			{ name: 'AES-CTR', counter: counter(body.subarray(0, NONCE_BYTES)), length: 64 },
			key,
			body.subarray(NONCE_BYTES)
		);
		const text = decoder.decode(plain);
		JSON.parse(text);
		return text;
	};
	const [plans, opens, answers, wholes, names] = [[], [], [], [], []];
	let shown = 0;
	for (let run = 0; run < SEARCH_RUNS; run++) {
		const begun = now();
		const plan = catalog.lyricPlan('1', library, 'search', params);
		const sets = [plan.searches, plan.exclude, plan.include, plan.phrase, plan.after, plan.limit];
		plans.push(now() - begun);
		if (!sets[0] || sets[2].length !== Number(kept))
			throw new Error('the plan keeps the wrong tracks');
		const read = now();
		const page = catalog.lyricsByIds(ids);
		const [tracks, lengths, bodies] = [page.tracks, page.lengths, page.bodies];
		page.free();
		let at = 0;
		const texts = await Promise.all(
			tracks.map((_, i) => open(bodies.subarray(at, (at += lengths[i]))))
		);
		opens.push(now() - read);
		const asked = now();
		const answer = catalog.lyricAnswer(plan, window, tracks, texts);
		plan.free();
		answers.push(now() - asked);
		wholes.push(now() - begun);
		shown = JSON.parse(answer).sections.find(({ type }) => type === 'lyrics')?.items.length ?? 0;
		const named = now();
		catalog.query('1', library, 'search', params);
		names.push(now() - named);
		await new Promise((resolve) => setTimeout(resolve));
	}
	/** The first run, the median and the slowest of `all`. */
	const spread = (all) =>
		`first ${ms(all[0])}, median ${ms(median(all))}, max ${ms(Math.max(...all))}`;
	rows.push(
		[section, 'tracks kept by the tag filter', kept],
		[section, 'lyric matches shown', String(shown)],
		[section, 'plan (lyricPlan, its sets read)', spread(plans)],
		[
			section,
			`opening the window's ${ids.length} bodies (read by ID, decrypt, decode, parse)`,
			spread(opens)
		],
		[section, 'answer (lyricAnswer, the shortfall included)', spread(answers)],
		[section, 'whole: plan, bodies, answer', spread(wholes)],
		[section, 'for comparison, the names alone (query, the same parameters)', spread(names)]
	);
	catalog.sql(`UPDATE tracks SET lyrics_kind = 'plain' WHERE library_id = ${library}`);
	const [unsearched, alone] = [[], []];
	let coverage;
	for (let run = 0; run < SEARCH_RUNS; run++) {
		const begun = now();
		const plan = catalog.lyricPlan('1', library, 'search', params);
		coverage = JSON.parse(catalog.lyricUnsearched(plan, false)).lyricCoverage;
		plan.free();
		unsearched.push(now() - begun);
		const named = now();
		catalog.query('1', library, 'search', params);
		alone.push(now() - named);
		await new Promise((resolve) => setTimeout(resolve));
	}
	if (coverage !== 'partial') throw new Error(`a slow search with no index said ${coverage}`);
	rows.push(
		[
			section,
			'every track with lyrics, a slow server and no lyric index (plan, names and partial)',
			spread(unsearched)
		],
		[section, 'for comparison, the names alone then', spread(alone)],
		[section, 'CPU calibration (100M integer steps)', ms(spin().ms)]
	);
	catalog.sql(
		`DELETE FROM dl.lyrics; DELETE FROM track_tags WHERE tag_id = ${MOST_TAG}; DELETE FROM tags WHERE id = ${MOST_TAG};
		 UPDATE tracks SET lyrics_kind = 'none' WHERE library_id = ${library}`
	);
	catalog.detachDownloads();
	catalog.free();
}

/** The rows a slice of the art recompute gathers, and the keys a slice of its settle reads. */
const ART_GATHER = 1000;
const ART_SETTLE = 2000;

/**
 * Measures the art recompute as the engine runs it on `import.db` with the library pinned and swept
 * (500,000 rows): the rows' artwork gathered `ART_GATHER` rows a slice, then the wanted set settled
 * `ART_SETTLE` keys a slice, with a yield after each. First with every key to insert, then steady.
 */
async function artPhase(rows, library) {
	const section = 'art recompute on import.db, library pinned';
	await init({ module_or_path: WASM });
	await storeReserve(2 * (1 + 2));
	const catalog = await Catalog.open('import.db');
	catalog.attachDownloads('dl-art.db');
	catalog.pin('library', library, Date.now());
	for (let from = 0n; from !== undefined;) from = catalog.sweep(library, from, 50_000, Date.now());
	/** Calls `step` with what it last answered until that is undefined, timing each and yielding. */
	const slices = async (step) => {
		const holds = [];
		let at;
		do {
			const before = now();
			at = step(at);
			holds.push(now() - before);
			await new Promise((resolve) => setTimeout(resolve));
		} while (at !== undefined);
		return holds;
	};
	for (const run of ['first, every key inserted', 'steady']) {
		const begun = now();
		const gathered = await slices((from) => catalog.gatherArt(from ?? 0n, ART_GATHER));
		const settled = await slices((after) => catalog.settleArt(after ?? '', ART_SETTLE));
		rows.push(
			[section, `${run}: gather, ${ART_GATHER} rows a slice`, holdsRow(gathered)],
			[section, `${run}: settle, ${ART_SETTLE} keys a slice`, holdsRow(settled)],
			[section, `${run}: whole, yields included`, ms(now() - begun)]
		);
	}
	rows.push([
		section,
		'art keys wanted',
		catalog.value('SELECT count(*) FROM dl.art WHERE wanted = 1')
	]);
	rows.push([section, 'CPU calibration (100M integer steps)', ms(spin().ms)]);
	catalog.free();
}

/** The most the first lyric search after a write may take over the next, in ms (500,000 tracks). */
const COVERAGE_BOUND_MS = 200;

/**
 * Measures what saying which lyrics a search missed (`lyricAnswer`'s `lyricCoverage`) costs on
 * `import.db`, a device that opened no lyric: each lyric search is a plan and its answer with an
 * empty window, timed on the first search after a write and again with nothing written between,
 * beside the names search of the same query. The cases: every track with lyrics and every lyric
 * held (the scan reads every track with lyrics, then the catalog keeps that every lyric is held),
 * the same narrowed by the largest tag, none held (the scan stops at the first track), those
 * under the largest tag held and searched by it (the scan reads every track with lyrics and the
 * catalog keeps the search's answer, since the library misses lyrics elsewhere), and no track with
 * lyrics (an empty range). The bound row says `NOT MET` when, with every lyric held,
 * the first search takes over `COVERAGE_BOUND_MS` more than the next.
 */
async function coveragePhase(rows, library) {
	const section = 'lyrics missing on import.db';
	await init({ module_or_path: WASM });
	await storeReserve(2 * (1 + 2));
	const catalog = await Catalog.open('import.db');
	catalog.attachDownloads('dl-coverage.db');
	catalog.buildIndex(library);
	const tag = catalog.value(
		`SELECT id FROM tags WHERE library_id = ${library} ORDER BY track_count DESC LIMIT 1`
	);
	const searches = [
		['search "love"', JSON.stringify({ q: 'love', sectionLimit: 12 })],
		[
			'search "love" by the largest tag',
			JSON.stringify({ q: 'love', sectionLimit: 12, tagAll: tag })
		]
	];
	/** Plans and answers `params` as a device that opened no lyric does: how long it took. */
	const ask = (params) => {
		const before = now();
		const plan = catalog.lyricPlan('1', library, 'search', params);
		catalog.lyricAnswer(plan, '{"total":0,"at":0,"hits":[]}', [], []);
		plan.free();
		return now() - before;
	};
	/** Each search's names, its first lyric search after a write, and the same again, as rows. */
	const measure = (label, check, asked = searches) => {
		for (const [search, params] of asked) {
			const names = median(
				Array.from({ length: 20 }, () => {
					const before = now();
					catalog.query('1', library, 'search', params);
					return now() - before;
				})
			);
			const firsts = [];
			const agains = [];
			for (let i = 1; i <= 15; i++) {
				// A write through the connection, as a hide is, so that the next search asks again.
				catalog.sql(
					`INSERT OR REPLACE INTO hidden_tracks (user_id, library_id, track_id, hidden_at) VALUES (1, ${library}, ${i}, 0)`
				);
				firsts.push(ask(params));
				agains.push(ask(params));
			}
			catalog.sql('DELETE FROM hidden_tracks');
			const [first, again] = [median(firsts), median(agains)];
			rows.push(
				[section, `${label}, ${search}: names alone, median`, ms(names)],
				[section, `${label}, ${search}: first lyric search after a write, median`, ms(first)],
				[section, `${label}, ${search}: the same again, median`, ms(again)]
			);
			if (check) check(search, first - again);
		}
	};
	const slow = [];
	catalog.sql("UPDATE tracks SET lyrics_kind = 'plain'");
	catalog.sql(
		"INSERT INTO dl.downloads (track_id, wanted, state, extras_rev) SELECT id, 1, 'done', 0 FROM tracks"
	);
	measure('every track with lyrics, every lyric held', (search, cost) => {
		rows.push([section, `every lyric held, ${search}: first less again`, ms(cost)]);
		if (cost > COVERAGE_BOUND_MS) slow.push(`${search}: ${ms(cost)}`);
	});
	catalog.sql('UPDATE dl.downloads SET extras_rev = NULL');
	measure('every track with lyrics, none held');
	catalog.sql(
		`UPDATE dl.downloads SET extras_rev = 0 WHERE track_id IN (SELECT track_id FROM track_tags WHERE tag_id = ${tag})`
	);
	measure('every track with lyrics, those under the largest tag held', undefined, [searches[1]]);
	catalog.sql("UPDATE tracks SET lyrics_kind = 'none'");
	measure('no track with lyrics');
	catalog.sql('DELETE FROM dl.downloads');
	rows.push(
		[
			section,
			`bound: every lyric held, the first search no more than ${COVERAGE_BOUND_MS} ms over the next`,
			slow.length ? `NOT MET: ${slow.join(', ')}` : 'met'
		],
		[section, 'CPU calibration (100M integer steps)', ms(spin().ms)]
	);
	catalog.free();
}

/** The ID lists the status phase asks about, and how long each ask is repeated for its median. */
const STATUS_ASKS = [
	[
		"the albums list's first 100",
		'SELECT id FROM albums ORDER BY library_id, sort_key LIMIT 100',
		'album'
	],
	[
		'100 ordinary albums, 10 to 14 tracks',
		'SELECT id FROM albums WHERE track_count BETWEEN 10 AND 14 ORDER BY library_id, sort_key LIMIT 100',
		'album'
	],
	['the 100 largest albums', 'SELECT id FROM albums ORDER BY track_count DESC LIMIT 100', 'album'],
	[
		'the 100 largest artists',
		'SELECT id FROM artists ORDER BY track_count DESC LIMIT 100',
		'artist'
	],
	['the library', 'SELECT id FROM libraries', 'library']
];

/**
 * Measures the status asks on `import.db` with the library pinned and swept (500,000 rows), each
 * a single call as the worker answers one, so its time is the worker's hold: first with every row
 * wanted and queued, then with every row done.
 */
async function statusPhase(rows, library) {
	const section = 'download status on import.db, library pinned';
	await init({ module_or_path: WASM });
	await storeReserve(2 * (1 + 2));
	const catalog = await Catalog.open('import.db');
	catalog.attachDownloads('dl-status.db');
	catalog.pin('library', library, Date.now());
	for (let from = 0n; from !== undefined;) from = catalog.sweep(library, from, 50_000, Date.now());
	const asks = STATUS_ASKS.map(([what, sql, kind]) => [
		what,
		kind,
		catalog.value(`SELECT group_concat(id) FROM (${sql})`).split(',')
	]);
	for (const state of ['queued', 'every row done']) {
		if (state !== 'queued')
			catalog.sql("UPDATE dl.downloads SET state = 'done', size = 1000, bytes = 1000, etag = 'e'");
		for (const [what, kind, ids] of asks) {
			const times = [];
			for (let i = 0; i < 15; i++) {
				const before = now();
				catalog.status(kind, ids);
				times.push(now() - before);
			}
			rows.push([section, `${state}: ${what} (${ids.length}), median`, ms(median(times))]);
			rows.push([section, `${state}: ${what}, slowest`, ms(Math.max(...times))]);
		}
	}
	await ordinaryStatus(rows, catalog, library);
	rows.push([section, 'CPU calibration (100M integer steps)', ms(spin().ms)]);
	catalog.free();
}

/**
 * The artists one ask names, and the least gap between refreshes while a download runs, as the
 * page's store (`states.svelte.ts`) has them.
 */
const ARTIST_IDS = 20;
const DOWNLOADING_MS = 3000;

/**
 * Measures the status asks a page makes on `catalog` reshaped by the native bench's
 * `ordinary.sql` (albums of 12 tracks, artists of 48, one artist of 20,004): a screen of 8, 20 and 45 artist
 * cards asked `ARTIST_IDS` at a time as the store asks, that artist alone and the library, with
 * nothing wanted and then with a download running (the library pinned, a tenth of the rows done,
 * one being fetched); and the share of the worker's time the store's refreshes of that screen
 * take, at one each `DOWNLOADING_MS`. Then the usage of every pin there (`usageCases`). Leaves
 * `import.db` reshaped, so it runs last.
 */
async function ordinaryStatus(rows, catalog, library) {
	const section = 'download status on import.db in an ordinary shape';
	catalog.detachDownloads();
	catalog.attachDownloads('dl-status-ordinary.db');
	const sql = await (await fetch('/bench/ordinary.sql')).text();
	const before = now();
	catalog.sql(sql);
	rows.push([section, 'reshape (bench only)', ms(now() - before)]);
	// What one screen of the artists page asks for (grid view, 200 px margin): a phone, a laptop and
	// a large monitor.
	const screens = [8, 20, 45].map((n) => Array.from({ length: n }, (_, i) => String(i + 2)));
	/** Asks for `ids` of `kind` `size` at a time, as the store would, and returns the longest ask's time. */
	const ask = (kind, ids, size) => {
		let longest = 0;
		for (let i = 0; i < ids.length; i += size) {
			const start = now();
			catalog.status(kind, ids.slice(i, i + size));
			longest = Math.max(longest, now() - start);
		}
		return longest;
	};
	for (const state of ['nothing wanted', 'a download running']) {
		if (state !== 'nothing wanted') {
			catalog.pin('library', library, Date.now());
			for (let from = 0n; from !== undefined;)
				from = catalog.sweep(library, from, 50_000, Date.now());
			catalog.sql(
				"UPDATE dl.downloads SET state = 'done', size = 1000, bytes = 1000, etag = 'e' WHERE track_id % 10 = 0; " +
					"UPDATE dl.downloads SET state = 'downloading' WHERE track_id = (SELECT min(track_id) FROM dl.downloads WHERE state = 'queued')"
			);
		}
		for (const [what, kind, ids, size] of [
			...screens.map((cards) => [
				`${cards.length} artist cards (a refresh of the screen)`,
				'artist',
				cards,
				ARTIST_IDS
			]),
			['the artist of 20,004 tracks', 'artist', ['1'], ARTIST_IDS],
			['the library', 'library', [library], ARTIST_IDS]
		]) {
			const times = [];
			const longest = [];
			for (let i = 0; i < 15; i++) {
				const start = now();
				longest.push(ask(kind, ids, size));
				times.push(now() - start);
			}
			rows.push([section, `${state}: ${what}, median`, ms(median(times))]);
			rows.push([section, `${state}: ${what}, slowest`, ms(Math.max(...times))]);
			if (ids.length > size)
				rows.push([section, `${state}: ${what}, longest single ask`, ms(Math.max(...longest))]);
			if (kind === 'artist' && ids.length > 1)
				rows.push([
					section,
					`${state}: share of the worker's time, a refresh each ${DOWNLOADING_MS} ms`,
					`${((100 * median(times)) / DOWNLOADING_MS).toFixed(1)} %`
				]);
		}
	}
	usageCases(rows, catalog, library);
}

/** The albums pinned for the usage cases, as the native bench pins them. */
const USAGE_ALBUMS = 2000;

/**
 * Measures the usage of every pin, a single call as the worker answers one, with the library pinned
 * and a download running: the library alone, `USAGE_ALBUMS` albums pinned beside it, those albums
 * alone (the library unpinned and swept), and the artist of 20,004 tracks pinned too.
 */
function usageCases(rows, catalog, library) {
	const section = 'download usage on import.db in an ordinary shape';
	/** Reads the usage of every pin 15 times, and keeps the median and slowest as `what`. */
	const read = (what) => {
		const times = [];
		for (let i = 0; i < 15; i++) {
			const start = now();
			catalog.usage();
			times.push(now() - start);
		}
		rows.push([section, `${what}, median`, ms(median(times))]);
		rows.push([section, `${what}, slowest`, ms(Math.max(...times))]);
	};
	/** Works out the library's pins to the end in one go, as a sweep does in slices. */
	const sweep = () => {
		for (let from = 0n; from !== undefined;) from = catalog.sweep(library, from, 50_000, 0);
	};
	read('the library pinned');
	const albums = catalog
		.value(
			`SELECT group_concat(id) FROM (SELECT id FROM albums ORDER BY library_id, sort_key LIMIT ${USAGE_ALBUMS})`
		)
		.split(',');
	for (const album of albums) catalog.pin('album', album, 1);
	read(`the library and ${albums.length} albums pinned`);
	catalog.unpin('library', library);
	sweep();
	read(`${albums.length} albums pinned`);
	catalog.pin('artist', '1', 2);
	sweep();
	read(`${albums.length} albums and the artist of 20,004 tracks pinned`);
}

/** Runs the phase a message names and posts its table rows, or the error with the rows so far. */
self.onmessage = async ({ data: { phase, spawned, db, library, throttled } }) => {
	const rows = [];
	try {
		if (phase === 'import') {
			await init({ module_or_path: WASM });
			rows.push([phase, 'CPU calibration (100M integer steps)', ms(spin().ms)]);
			await importPhase(rows);
		} else if (phase === 'index') {
			// Kept open until the page has measured the worker's memory with the index built.
			self.catalog = await indexPhase(rows, library);
		} else if (phase === 'recipe') {
			await recipePhase(rows, library);
		} else if (phase === 'catchUp') {
			await catchUpPhase(rows, library);
		} else if (phase === 'downloads') {
			await downloadsPhase(rows, library);
		} else if (phase === 'repair') {
			await repairPhase(rows, library);
		} else if (phase === 'unpin') {
			await unpinPhase(rows, library);
		} else if (phase === 'extras') {
			await extrasPhase(rows);
		} else if (phase === 'lyricSlice') {
			await lyricSlicePhase(rows, throttled);
		} else if (phase === 'lyricSearch') {
			await lyricSearchPhase(rows, library);
		} else if (phase === 'art') {
			await artPhase(rows, library);
		} else if (phase === 'coverage') {
			await coveragePhase(rows, library);
		} else if (phase === 'status') {
			await statusPhase(rows, library);
		} else {
			await queryPhase(rows, db, spawned, library);
		}
		postMessage({ rows });
	} catch (error) {
		postMessage({ error: `${phase}: ${error?.stack ?? error}`, rows });
	}
};
postMessage({ ready: true });
