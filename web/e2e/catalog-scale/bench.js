// The page of the device-catalog scale gate: runs each phase in a fresh worker and prints the
// table. `runBench()` is what the Playwright spec calls; the Run button is for a phone.

/** The phases whose worker's memory the page measures before ending it. */
const MEASURED = ['query', 'index'];
/** The sizes of the lyric indexes built, each in a worker of its own. */
const LYRIC_TRACKS = [10_000, 50_000, 150_000];
/** The most wasm memory the largest lyric index may leave after `finish`, in bytes. */
const LYRIC_BOUND = 250 * 1048576;

/** Formats a byte count in mebibytes. */
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
/** The epoch clock, to the fraction of a millisecond, as a worker reads it too. */
const epoch = () => performance.timeOrigin + performance.now();

/** Runs one phase in a new worker and resolves with its table rows. */
function phase(message) {
	return new Promise((resolve, reject) => {
		const spawned = Date.now();
		const worker = new Worker('/worker.js', { type: 'module' });
		worker.onerror = (event) => reject(new Error(event.message));
		worker.onmessage = ({ data }) => {
			if (data.ready) return worker.postMessage({ ...message, spawned });
			if (data.error || !MEASURED.includes(message.phase)) {
				worker.terminate();
				if (data.error) reject(new Error(data.error));
				else resolve(data.rows);
				return;
			}
			// Only a window can ask, and it counts its workers, so ask before this one ends.
			memory('/worker.js').then((row) => {
				worker.terminate();
				resolve([...data.rows, [message.phase, ...row]]);
			});
		};
	});
}

/**
 * Builds a lyric index of `tracks` tracks in a lyric worker of its own and resolves with its rows,
 * the page's measures of the worker's memory among them, and its wasm memory after `finish`.
 */
function lyricIndex(tracks) {
	return new Promise((resolve, reject) => {
		const section = `lyric index, ${tracks.toLocaleString('en')} tracks`;
		const rows = [];
		const spawned = epoch();
		const worker = new Worker('/lyrics.js', { type: 'module' });
		worker.onerror = (event) => {
			worker.terminate();
			reject(new Error(event.message));
		};
		worker.onmessage = async ({ data }) => {
			if (data.ready) {
				const [measure, value] = await memory('/lyrics.js');
				rows.push(
					[
						section,
						'worker start to ready (module instantiated, index made)',
						`${(data.ready - spawned).toFixed(1)} ms`
					],
					[section, 'wasm memory at ready', mb(data.memory)],
					[section, `${measure} at ready`, value]
				);
				return worker.postMessage({ tracks });
			}
			const [measure, value] = await memory('/lyrics.js');
			rows.push(...data.rows, [section, `${measure} after finish`, value]);
			worker.terminate();
			resolve({ rows, after: data.after });
		};
	});
}

/** The agent's memory in use, and the share of it of the worker from `script`, where the browser can say. */
async function memory(script) {
	const measure = 'memory in use (measureUserAgentSpecificMemory)';
	if (!performance.measureUserAgentSpecificMemory) return [measure, 'not in this browser'];
	try {
		const { bytes, breakdown } = await performance.measureUserAgentSpecificMemory();
		const worker = breakdown
			.filter(({ attribution }) => attribution.some(({ url }) => url.endsWith(script)))
			.reduce((sum, { bytes }) => sum + bytes, 0);
		return [measure, `${mb(bytes)} in all, ${mb(worker)} attributed to the worker`];
	} catch (error) {
		return [measure, `failed: ${error}`];
	}
}

/** All phases' rows, as aligned text. */
function table(rows) {
	const width = Math.max(...rows.map(([, measure]) => measure.length));
	let section;
	return rows
		.map(([name, measure, value]) => {
			const heading = name === section ? '' : `\n${(section = name)}\n`;
			return `${heading}  ${measure.padEnd(width)}  ${value}`;
		})
		.join('\n');
}

/**
 * Runs every phase and resolves with the results table as text; rejects with it when the largest
 * lyric index leaves its worker's wasm memory at the bound or over it, or a phase's `bound:` row
 * says `NOT MET`.
 */
window.runBench = async () => {
	const rows = [];
	const env = [
		['environment', 'user agent', navigator.userAgent],
		['environment', 'cross-origin isolated', String(crossOriginIsolated)],
		['environment', 'hardware concurrency', String(navigator.hardwareConcurrency)],
		[
			'environment',
			'storage quota',
			`${((await navigator.storage.estimate()).quota / 1048576).toFixed(0)} MB`
		]
	];
	rows.push(...env);
	const library = (await (await fetch('/data/library')).text()).trim();
	// The phases the page's address names (`?phases=import,downloads`), or all of them.
	const asked = new URLSearchParams(location.search);
	const only = asked.get('phases')?.split(',');
	// Whether the browser is held to a quarter of one CPU, which the bounds that need it read.
	const throttled = asked.has('throttled');
	for (const message of [
		{ phase: 'import' },
		{ phase: 'query', db: 'import.db' },
		{ phase: 'index' },
		{ phase: 'coverage' },
		{ phase: 'recipe' },
		{ phase: 'catchUp' },
		{ phase: 'downloads' },
		{ phase: 'repair' },
		{ phase: 'unpin' },
		{ phase: 'extras' },
		{ phase: 'lyricSlice' },
		{ phase: 'lyricSearch' },
		{ phase: 'art' },
		{ phase: 'status' },
		{ phase: 'lyrics' }
	].filter(({ phase }) => !only || only.includes(phase))) {
		if (message.phase !== 'lyrics') {
			rows.push(...(await phase({ ...message, library, throttled })));
			continue;
		}
		for (const tracks of LYRIC_TRACKS) {
			const { rows: built, after } = await lyricIndex(tracks);
			rows.push(...built);
			if (tracks === LYRIC_TRACKS.at(-1) && after >= LYRIC_BOUND) {
				const over = `wasm memory after finish is ${mb(after)}, at or over ${mb(LYRIC_BOUND)}`;
				throw new Error(`lyric index of ${tracks} tracks: ${over}\n${table(rows)}`);
			}
		}
	}
	const unmet = rows.find(
		([, measure, value]) => measure.startsWith('bound:') && value.startsWith('NOT MET')
	);
	if (unmet) throw new Error(`${unmet[0]}: ${unmet[2]}\n${table(rows)}`);
	return table(rows);
};

/** Runs the bench on a button press and shows the table, or the error, on the page. */
document.querySelector('#start').onclick = async () => {
	const out = document.querySelector('#out');
	out.textContent = 'Running, this takes minutes on a phone...';
	try {
		out.textContent = await window.runBench();
	} catch (error) {
		out.textContent = String(error);
	}
};
