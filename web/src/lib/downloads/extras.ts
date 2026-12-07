// A downloaded track's lyrics and waveform on the device (`design/web.md`, Downloads): each body is
// the API's JSON as fetched, sealed under the account's key before it reaches the sidecar, which
// holds only bytes. An empty body says the server had none. Imports nothing of the app, so the
// catalog worker can use it.

import type { Catalog } from '$lib/catalog-wasm/jewelcase_catalog_wasm.js';
import type { Lyrics, Waveform } from '$lib/api/types';
import { openBody, sealBody } from './cipher';

/** What the API answers for a track with no lyrics. */
const NO_LYRICS: Lyrics = { kind: 'none', lines: null, plain: null };

/**
 * One track's extras to store: its revision (null for the catalog's own), its lyrics (null or of
 * kind `none` for none) and its waveform (null for none).
 */
export type ExtrasToStore = {
	track: string;
	rev: number | null;
	lyrics: Lyrics | null;
	waveform: Waveform | null;
};

/** The extras of a track opened. */
export type OpenExtras = { lyrics: Lyrics; waveform: Waveform | null };

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const NONE = new Uint8Array(0);

/** `value`'s JSON sealed under `key`, or an empty body for none. */
const seal = (key: CryptoKey, value: Lyrics | Waveform | null) =>
	value && !('kind' in value && value.kind === 'none')
		? sealBody(key, encoder.encode(JSON.stringify(value)))
		: Promise.resolve(NONE);

/** The JSON `body`, sealed, held, or undefined for an empty body. */
async function open<T>(key: CryptoKey, body: Uint8Array<ArrayBuffer>) {
	if (body.length === 0) return undefined;
	return JSON.parse(decoder.decode(await openBody(key, body))) as T;
}

/**
 * Seals the bodies of `items` under `key`, then stores them in one transaction of the sidecar of
 * the catalog `catalog` resolves with, as the native `put_extras` decides which rows keep them and
 * at what revision. Nothing is stored where it resolves with none.
 */
export async function storeExtras(
	catalog: () => Promise<Catalog | undefined>,
	key: CryptoKey,
	items: ExtrasToStore[]
) {
	const sealed = await Promise.all(
		items.map(async (item) => [await seal(key, item.lyrics), await seal(key, item.waveform)])
	);
	const bodies = new Uint8Array(sealed.flat().reduce((sum, body) => sum + body.length, 0));
	let at = 0;
	for (const body of sealed.flat()) {
		bodies.set(body, at);
		at += body.length;
	}
	(await catalog())?.putExtras(
		items.map((item) => item.track),
		Float64Array.from(items, (item) => item.rev ?? NaN),
		Uint32Array.from(sealed, ([lyrics]) => lyrics.length),
		Uint32Array.from(sealed, ([, waveform]) => waveform.length),
		bodies
	);
}

/**
 * The lyrics and waveform `catalog`'s sidecar holds for `track`, opened with `key`, or null: with
 * `current`, null too where the row knows them to be behind the server's.
 */
export async function readExtras(
	catalog: Catalog,
	key: CryptoKey,
	track: string,
	current: boolean
): Promise<OpenExtras | null> {
	const held = catalog.extras(track, current);
	if (!held) return null;
	const [lyrics, waveform] = [
		held.lyrics as Uint8Array<ArrayBuffer>,
		held.waveform as Uint8Array<ArrayBuffer>
	];
	held.free();
	return {
		lyrics: (await open<Lyrics>(key, lyrics)) ?? NO_LYRICS,
		waveform: (await open<Waveform>(key, waveform)) ?? null
	};
}

/**
 * The lyrics `catalog`'s sidecar holds for `ids` (decimal track IDs), opened with `key`: `tracks`
 * and, one for one, `texts`, each the JSON text of the API's `Lyrics`. Tracks it holds none for,
 * and any whose body does not open to JSON, are left out; nothing opened is thrown or kept.
 */
export async function lyricTexts(catalog: Catalog, key: CryptoKey, ids: string[]) {
	const page = catalog.lyricsByIds(ids);
	const [held, lengths, bodies] = [
		page.tracks,
		page.lengths,
		page.bodies as Uint8Array<ArrayBuffer>
	];
	page.free();
	let at = 0;
	const opened = await Promise.all(
		held.map(async (track, i) => {
			const body = bodies.subarray(at, (at += lengths[i]));
			try {
				const text = decoder.decode(await openBody(key, body));
				JSON.parse(text);
				return { track, text };
			} catch {
				return undefined;
			}
		})
	);
	const found = opened.filter((each) => each !== undefined);
	return { tracks: found.map(({ track }) => track), texts: found.map(({ text }) => text) };
}

/**
 * Up to `n` tracks' lyrics after `after` (a decimal ID, `'0'` to begin), opened with `key`, by
 * track, empty ones left out; a page shorter than `n` is the last.
 */
export async function heldLyrics(catalog: Catalog, key: CryptoKey, after: string, n: number) {
	const page = catalog.lyrics(after, n);
	const [tracks, lengths, bodies] = [
		page.tracks,
		page.lengths,
		page.bodies as Uint8Array<ArrayBuffer>
	];
	page.free();
	let at = 0;
	return Promise.all(
		tracks.map(async (track, i) => {
			const body = bodies.slice(at, (at += lengths[i]));
			return { track, lyrics: (await open<Lyrics>(key, body))! };
		})
	);
}
