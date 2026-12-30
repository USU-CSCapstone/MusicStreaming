// Opens a target's action menu the ways a desktop or a phone offers one beside a ⋯: a right-click
// (at the pointer), the menu key or Shift+F10 (beside the element), and a long press on touch.

import type { Attachment } from 'svelte/attachments';
import { longPress } from '$lib/long-press';
import { actionMenu, type MenuAnchor } from './menu.svelte';
import type { Target } from './target';

/** Whether `e` asks for a context menu from the keyboard: the menu key, or Shift+F10. */
const menuKey = (e: KeyboardEvent) => e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey);

/**
 * Opens `target`'s menu on the element's right-click, menu key and long press. `target` is asked
 * as the menu opens (a long press's, as the hold completes); while it gives null there is
 * nothing to offer, and the browser's own menu shows. A hold's menu opens under the finger as the
 * hold completes, marked held, so the finger's lift does not dismiss it (`Popover`); the hold
 * cancels the lift's `touchend`, so no click follows to land on what it opened. `onhold` is called
 * as the hold completes with something to offer, for what the finger's lift would otherwise do to
 * the element.
 */
export function contextMenu(
	target: () => Target | null,
	onhold?: () => void
): Attachment<HTMLElement> {
	const asked = contextMenuWithoutHold(target);
	const held = longPress((at) => {
		const chosen = target();
		if (!chosen) return;
		onhold?.();
		actionMenu.open(chosen, at, true);
	});
	return (el) => {
		const leaveAsked = asked(el);
		const leaveHeld = held(el);
		return () => {
			leaveAsked?.();
			leaveHeld?.();
		};
	};
}

/**
 * As `contextMenu`, but not on a long press: for an element whose touch hold does something
 * else, such as selecting a row of an editable list. A `contextmenu` the browser sends for a
 * finger is left to that hold.
 */
export function contextMenuWithoutHold(target: () => Target | null): Attachment<HTMLElement> {
	return (el) => {
		/** Whether the last press on the element was a finger's. */
		let touched = false;

		const down = (e: PointerEvent) => (touched = e.pointerType === 'touch');

		function key(e: KeyboardEvent) {
			if (e.defaultPrevented || !menuKey(e)) return;
			const chosen = target();
			if (!chosen) return;
			// The browser would send a `contextmenu` for the key too.
			e.preventDefault();
			actionMenu.open(chosen, el);
		}

		function contextmenu(e: MouseEvent) {
			if (e.defaultPrevented || touched) return;
			const chosen = target();
			if (!chosen) return;
			e.preventDefault();
			const at = { x: e.clientX, y: e.clientY };
			// On Linux and macOS this comes as the button goes down; its release would then be taken
			// for a press outside the menu, which closes it. The release has done that by the time
			// it reaches a listener, so the menu opens there. A touch hold differs: it opens at once,
			// and Popover shows the menu again on the lift that would otherwise dismiss it.
			if (e.buttons === 0) open(chosen, at);
			else afterRelease(() => open(chosen, at));
		}

		el.addEventListener('pointerdown', down);
		el.addEventListener('keydown', key);
		el.addEventListener('contextmenu', contextmenu);
		return () => {
			el.removeEventListener('pointerdown', down);
			el.removeEventListener('keydown', key);
			el.removeEventListener('contextmenu', contextmenu);
		};
	};
}

function open(target: Target | null, at: MenuAnchor) {
	if (target) actionMenu.open(target, at);
}

/** Runs `then` once the pointer held down is released; nothing if the browser takes it instead. */
function afterRelease(then: () => void) {
	const released = () => {
		forget();
		then();
	};
	const forget = () => {
		removeEventListener('pointerup', released);
		removeEventListener('pointercancel', forget);
	};
	addEventListener('pointerup', released);
	addEventListener('pointercancel', forget);
}
