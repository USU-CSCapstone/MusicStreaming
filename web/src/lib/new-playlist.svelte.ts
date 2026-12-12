// Making a playlist from a New playlist button (`requirements/playlists.md` §4): no questions
// first. It is made with a default title, and its page opens with the title ready to be typed
// over, in place.

import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { type Adding, newPlaylist } from './adding.svelte';
import { toast } from './toast.svelte';

/** The title a playlist is made with, until it is named. */
export const NEW_PLAYLIST_TITLE = 'New playlist';

/** The playlist just made here, whose page opens with its title being edited; taken once. */
let naming: string | null = null;

/** Whether `id` was just made here, so its page should start with its title being edited; asks once. */
export function takeNaming(id: string): boolean {
	if (naming !== id) return false;
	naming = null;
	return true;
}

let busy = $state(false);

/** Whether a playlist is being made, so that its buttons wait: one is made at a time. */
export const creating = {
	get busy() {
		return busy;
	}
};

/**
 * Makes a playlist titled `NEW_PLAYLIST_TITLE`, holding `what` if given, and opens it, its title
 * being edited, as soon as it can be opened. Does nothing while another is being made. A failure
 * is said in a toast.
 */
export async function createUntitled(library: string, what?: Adding): Promise<void> {
	if (busy) return;
	busy = true;
	try {
		const { id, open } = await newPlaylist(
			library,
			{ title: NEW_PLAYLIST_TITLE, description: null },
			what
		);
		if (!open) return;
		naming = id;
		await goto(resolve('/playlists/[id]', { id }));
	} catch (e) {
		toast(`Couldn’t create a playlist. ${e instanceof Error ? e.message : ''}`.trim());
	} finally {
		busy = false;
	}
}
