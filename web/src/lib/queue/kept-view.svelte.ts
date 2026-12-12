// What a list of kept queues says about each (`requirements/queue.md` §6): the song it was
// playing, the name of what it came from, and restoring one. The queue's switcher and Home's
// "Your queues" show the same entries this way.

import { SvelteMap } from 'svelte/reactivity';
import { getAlbum, getArtist, getPlaylist, getTag } from '$lib/api/client';
import type { KeptQueue, TrackSummary } from '$lib/api/types';
import { plural } from '$lib/format';
import { player } from '$lib/player.svelte';
import { ago, contextLabel, namedBy } from './kept';
import { lookup, trackKey } from './summaries';

/** What `describe` reads of an entry: the context, and the library it is looked up in. */
export type Describable = Pick<KeptQueue, 'context' | 'current'>;

export class KeptView {
	/** The queue being restored, so a second press waits. */
	restoring = $state<string | null>(null);
	/** Why the last restore did not happen. */
	problem = $state('');
	/** What each entry was playing, by `trackKey`; null for a song that cannot be read. */
	#tracks = new SvelteMap<string, TrackSummary | null>();
	/** The names of albums, artists, playlists and tags, by `<kind>/<id>`. */
	#names = $state<Record<string, string>>({});

	/**
	 * Looks up the songs and the names of `entries`, for what is not already known. Call it from
	 * an `untrack`ed effect: it reads what it then learns.
	 */
	async describe(entries: Describable[]) {
		const refs = entries.flatMap(({ current }) =>
			current?.trackId && !this.#tracks.has(trackKey(current.libraryId, current.trackId))
				? [{ libraryId: current.libraryId, trackId: current.trackId }]
				: []
		);
		if (refs.length > 0) {
			const found = await lookup(refs);
			for (const [key, track] of found) this.#tracks.set(key, track);
		}
		await Promise.all(
			entries.map(async ({ context, current }) => {
				const named = namedBy(context);
				if (!named || !current || `${named.kind}/${named.id}` in this.#names) return;
				const ask = {
					album: getAlbum,
					artist: getArtist,
					playlist: getPlaylist,
					tag: getTag
				}[named.kind];
				try {
					const found = await ask(fetch, current.libraryId, named.id);
					const name = 'title' in found ? found.title : found.name;
					if (name) this.#names = { ...this.#names, [`${named.kind}/${named.id}`]: name };
				} catch {
					// Without a name the context is described by its kind.
				}
			})
		);
	}

	/** The song an entry was playing, once known; null where it cannot be read. */
	track({ current }: KeptQueue): TrackSummary | null | undefined {
		return current?.trackId ? this.#tracks.get(trackKey(current.libraryId, current.trackId)) : null;
	}

	/** What an entry was playing, in words. */
	playing(entry: KeptQueue): string {
		if (!entry.current) return 'Nothing was playing';
		if (!entry.current.trackId) return 'A song that cannot be read';
		return this.track(entry)?.title ?? 'A song';
	}

	/** The words for an entry's context. */
	from({ context }: Pick<KeptQueue, 'context'>): string {
		const named = namedBy(context);
		return contextLabel(context, named ? this.#names[`${named.kind}/${named.id}`] : undefined);
	}

	/** What pressing an entry does, said whole for a screen reader. */
	restoreLabel(entry: KeptQueue): string {
		const left = `${plural(entry.upNext, 'song')} up next`;
		return `Restore ${this.from(entry)} (${this.playing(entry)}), ${left}, ${ago(entry.lastActive)}`;
	}

	/**
	 * Makes `entry` the active queue and plays it here where it was left; false, with `problem`
	 * saying why, where it did not happen.
	 */
	async restore(entry: KeptQueue): Promise<boolean> {
		if (this.restoring) return false;
		this.restoring = entry.queueId;
		this.problem = '';
		const why = await player.restore(entry.queueId);
		this.restoring = null;
		if (why) this.problem = why;
		return !why;
	}
}
