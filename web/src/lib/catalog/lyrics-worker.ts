// A library's lyric worker (`design/web.md`, Downloads): one lyric index of the library's
// downloaded lyrics, in a WebAssembly instance of its own, which the catalog worker starts, feeds
// in slices, asks and ends (`lyrics.ts`). It keeps no lyric text: each slice is added and let go
// of. It imports nothing at run time, so the build makes it one file the page's offline shell
// holds.

import init, { LyricSearch } from '$lib/core-wasm/jewelcase_core_wasm.js';
import type { FromLyrics, ToLyrics } from './lyrics';

/** The index, once the module is loaded. */
let index: LyricSearch | undefined;
/** The messages, handled one after another: the first loads the module. */
let work: Promise<void> = Promise.resolve();
/** Something threw, so nothing more is done. */
let failed = false;

/** Sends `message` to the catalog worker. */
const post = (message: FromLyrics) => postMessage(message);

/**
 * Handles each message in turn. A throw is told as a failure that says nothing of what threw: a
 * parse error can quote a lyric.
 */
onmessage = ({ data }: MessageEvent<ToLyrics>) => {
	work = work.then(async () => {
		if (failed) return;
		try {
			if (data.type === 'init') {
				await init({ module_or_path: data.module });
				index = new LyricSearch();
				return;
			}
			if (data.type === 'add') {
				data.tracks.forEach((track, i) => index!.add(track, data.lyrics[i]));
				post({ type: 'done', id: data.id });
			} else if (data.type === 'finish') {
				index!.finish();
				post({ type: 'done', id: data.id });
			} else {
				const { q, exclude, include, phrase, after, limit } = data.ask;
				post({
					type: 'done',
					id: data.id,
					result: index!.search(q, exclude, include, phrase, after, limit)
				});
			}
		} catch {
			failed = true;
			post({ type: 'failed' });
		}
	});
};
