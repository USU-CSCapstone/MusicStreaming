// Dragging songs, or an album, artist or playlist, from a browse view to the queue panel's Up
// Next, and within it (`requirements/queue.md` §3). Only a mouse drags in from a view: touch and
// keyboard choose the point in the panel instead (`queueing.svelte.ts`), as a finger that moves
// is scrolling.

import type { Adding } from './adding.svelte';
import { shell } from './shell.svelte';

/** What is being dragged from a browse view, and its library, while a drag is under way. */
export const carried: { what: Adding | null; libraryId: string } = { what: null, libraryId: '' };

/**
 * Puts a drag's ghost (a `popover="manual"` element) in the top layer, over the chrome whatever
 * stacking context its list sits in.
 */
export function raised(node: HTMLElement) {
	node.showPopover();
}

/** Whether the main pointer is a mouse, so rows and cards can be dragged. */
export const canDrag = typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches;

/** Whether a drag put the queue in the lyrics' place, to be given back when it ends. */
let lyricsAside = false;

/**
 * Starts dragging `what`, from a `dragstart`; `dragend` on the same element calls [`drop`]. The
 * lyrics' panel gives way to the queue's while the drag lasts, so Up Next is there to drop in;
 * the swap waits a task, as a `dragstart` that changes the page can lose its drag.
 */
export function lift(e: DragEvent, what: Adding, libraryId: string) {
	// Firefox does not start a drag that carries nothing.
	e.dataTransfer?.setData('text/plain', what.label);
	if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy';
	carried.what = what;
	carried.libraryId = libraryId;
	setTimeout(() => {
		if (carried.what !== what || shell.panel !== 'lyrics') return;
		lyricsAside = true;
		shell.open('queue');
	});
}

/**
 * Lets go of what was carried, once the drag has ended or been dropped, and gives the lyrics
 * their panel back if the drag took it and the queue still has it.
 */
export function drop() {
	carried.what = null;
	if (!lyricsAside) return;
	lyricsAside = false;
	if (shell.panel === 'queue') shell.open('lyrics');
}

/** How close to an edge of the scrolling box, in pixels, a drag starts to scroll it. */
const EDGE = 56;

/**
 * How far to scroll for a drag at `y` (page coordinates) over `box`: toward the edge it is
 * near, faster the closer it gets, at most 20 pixels a frame; 0 when it is away from both.
 */
export function edgeStep(y: number, box: { top: number; bottom: number }): number {
	const into =
		y < box.top + EDGE ? y - (box.top + EDGE) : y > box.bottom - EDGE ? y - (box.bottom - EDGE) : 0;
	return Math.max(-20, Math.min(20, into / 3));
}
