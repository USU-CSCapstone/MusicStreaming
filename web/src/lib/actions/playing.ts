// The playing song as the target of a menu: its ⋯ in the players, and its artwork's context menu.

import { page } from '$app/state';
import { controls } from '$lib/controls.svelte';
import { trackTarget, type Target } from './target';

/**
 * The playing song's target, while it plays from the page's library; null otherwise. A menu acts
 * in the page's library, so it is never offered for a song playing from another.
 */
export function playingTarget(): Target | null {
	const track = controls.track;
	const here = !!controls.libraryId && controls.libraryId === page.data.library?.id;
	return track && here ? trackTarget(track) : null;
}
