// The lyric worker of the device-catalog scale gate: loads the core's wasm build alone, as a
// device's lyric worker does, and builds a lyric index through `LyricSearch.add` from the API's
// lyrics JSON, made here a slice at a time so their text is never all held.
// Posts {ready (epoch ms), memory (bytes)} once the module is instantiated and an index made; then,
// sent {tracks}, builds an index of that many and posts {rows, after (bytes after `finish`)}.
import init, { LyricSearch } from '/core-wasm/jewelcase_core_wasm.js';

/** The tracks added in one call of the lyric worker's build, as the catalog worker posts them. */
const SLICE = 100;
/** The size of the vocabulary the lyrics are drawn from. */
const VOCABULARY = 300_000;

/** Formats a duration in milliseconds. */
const ms = (n) => `${n.toFixed(n < 10 ? 2 : 1)} ms`;
/** Formats a byte count in megabytes. */
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
/** The high-resolution clock, in milliseconds. */
const now = () => performance.now();

/**
 * A deterministic generator of 32-bit numbers (xorshift), so every run indexes the same lyrics.
 */
function generator(seed) {
	let x = seed;
	return () => {
		x ^= x << 13;
		x ^= x >>> 17;
		x ^= x << 5;
		return x >>> 0;
	};
}

/**
 * Lyrics shaped as the core's `benchmark_lyrics_full_scale` makes them: 45 lines a track, 35
 * distinct (30 of its own and a chorus of five sung three times), each of 4 to 10 words of 3 to 12
 * letters, drawn Zipf-like from a 300,000-word vocabulary. Returns a function giving the next
 * track's lyrics as the API's `Lyrics` JSON, and the commonest word.
 */
function lyricsGenerator() {
	const next = generator(0x9e3779b9);
	const letters = 'abcdefghijklmnoprstuvwy';
	const vocabulary = Array.from({ length: VOCABULARY }, () => {
		let word = '';
		for (let n = 3 + (next() % 10); n > 0; n--) word += letters[next() % letters.length];
		return word;
	});
	/** A line of 4 to 10 words, the commonest far the most often. */
	const line = () => {
		const words = [];
		for (let n = 4 + (next() % 7); n > 0; n--) {
			const r = next() / 2 ** 32;
			words.push(vocabulary[Math.min(VOCABULARY - 1, Math.floor(VOCABULARY ** r - 1))]);
		}
		return words.join(' ');
	};
	const track = () => {
		const chorus = Array.from({ length: 5 }, line);
		const lines = [];
		for (let verse = 0; verse < 3; verse++) {
			for (let i = 0; i < 10; i++) lines.push(line());
			lines.push(...chorus);
		}
		return JSON.stringify({ kind: 'plain', lines: null, plain: lines.join('\n') });
	};
	return { track, common: vocabulary[0] };
}

const { memory } = await init({ module_or_path: '/core-wasm/jewelcase_core_wasm_bg.wasm' });
const search = new LyricSearch();
postMessage({ ready: performance.timeOrigin + now(), memory: memory.buffer.byteLength });

/** Builds the index of `tracks` tracks' lyrics and posts its rows. */
self.onmessage = ({ data: { tracks } }) => {
	const section = `lyric index, ${tracks.toLocaleString('en')} tracks`;
	const { track, common } = lyricsGenerator();
	let adding = 0;
	let largest = 0;
	for (let from = 0; from < tracks; from += SLICE) {
		const slice = [];
		for (let id = from; id < Math.min(tracks, from + SLICE); id++) slice.push(track());
		const start = now();
		slice.forEach((json, i) => search.add(String(from + i + 1), json));
		const took = now() - start;
		adding += took;
		largest = Math.max(largest, took);
	}
	const before = memory.buffer.byteLength;
	const start = now();
	search.finish();
	const finished = now() - start;
	const after = memory.buffer.byteLength;
	/** The first window of the commonest word's matches, and how long each of five asks took. */
	const asks = Array.from({ length: 5 }, () => {
		const start = now();
		const window = search.search(common, new BigInt64Array(0), undefined, false, undefined, 20);
		return [now() - start, JSON.parse(window)];
	});
	const sorted = asks.map(([took]) => took).sort((a, b) => a - b);
	postMessage({
		after,
		rows: [
			[section, 'add, every slice (lyrics made outside the time)', ms(adding)],
			[section, `largest add slice of ${SLICE} tracks`, ms(largest)],
			[section, 'wasm memory before finish', mb(before)],
			[section, 'finish alone', ms(finished)],
			[section, 'wasm memory after finish', mb(after)],
			[section, 'tracks indexed', search.tracks().toLocaleString('en')],
			[
				section,
				`the commonest word's first window (${asks[0][1].total} tracks)`,
				`first ${ms(asks[0][0])}, median of 5 ${ms(sorted[2])}`
			]
		]
	});
};
