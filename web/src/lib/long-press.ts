import type { Attachment } from 'svelte/attachments';

/** How long a finger is held still before it is a long press, in milliseconds. */
export const HOLD_MS = 450;
/** How far a finger may move, in pixels, before it is scrolling or dragging instead. */
export const SLOP = 10;

/**
 * Recognises a long press on touch: a finger held still on the element for `ms`. `onpress` is
 * called once, with where the finger went down. The finger's `touchend` is then cancelled, so no
 * mouse events or click follow the lift and the hold does not tap, and the `contextmenu` the
 * browser may send is swallowed so its own menu does not open; a `contextmenu` the browser sends
 * for the hold before the time is up counts as the hold. It is given up if the finger moves
 * 10px, anything scrolls, a second finger comes down, or the finger lifts first. Once it fires,
 * the finger is let go from the element it went down on (touch keeps its events there), so
 * whatever the hold brings up under it receives its release. The element is marked
 * `data-long-press`, which keeps a held finger from selecting text or calling up iOS's callout
 * (`app.css`). A mouse or pen is left alone.
 */
export function longPress(
	onpress: (at: { x: number; y: number }) => void,
	{ ms = HOLD_MS }: { ms?: number } = {}
): Attachment<HTMLElement> {
	return (el) => {
		/** The finger down on the element, until it lifts; `timer` is null once it has fired. */
		let press: {
			pointer: number;
			x: number;
			y: number;
			on: Element;
			timer: ReturnType<typeof setTimeout> | null;
		} | null = null;
		/** It fired, and the finger has not lifted yet. */
		let held = false;

		const watch = (on: boolean) => {
			const listen = on ? addEventListener : removeEventListener;
			listen('pointerdown', secondFinger, true);
			listen('pointermove', moved, true);
			listen('pointerup', lifted, true);
			listen('pointercancel', lifted, true);
			listen('scroll', giveUp, true);
		};

		/** Stops watching the finger, firing nothing more. */
		function end() {
			if (!press) return;
			if (press.timer) clearTimeout(press.timer);
			press = null;
			watch(false);
		}

		/** Gives the press up while it is still waiting to fire; one that fired waits to lift. */
		function giveUp() {
			if (press?.timer) end();
		}

		function fire() {
			const { pointer, x, y, on, timer } = press!;
			clearTimeout(timer!);
			press!.timer = null;
			held = true;
			if (on.hasPointerCapture(pointer)) on.releasePointerCapture(pointer);
			onpress({ x, y });
		}

		function down(e: PointerEvent) {
			held = false;
			if (e.pointerType !== 'touch' || !e.isPrimary || press) return;
			press = {
				pointer: e.pointerId,
				x: e.clientX,
				y: e.clientY,
				on: e.target as Element,
				timer: setTimeout(fire, ms)
			};
			watch(true);
		}

		function secondFinger(e: PointerEvent) {
			if (e.pointerId !== press?.pointer) giveUp();
		}

		function moved(e: PointerEvent) {
			if (e.pointerId !== press?.pointer) return;
			if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > SLOP) giveUp();
		}

		function lifted(e: PointerEvent) {
			if (e.pointerId === press?.pointer) end();
		}

		/** The lift of a finger that held: cancelled, so no mouse events or click follow it. */
		function touchended(e: TouchEvent) {
			if (!held) return;
			held = false;
			e.preventDefault();
		}

		const dropped = () => (held = false);

		function contextmenu(e: MouseEvent) {
			if (press?.timer) fire();
			else if (!held) return;
			e.preventDefault();
			e.stopPropagation();
		}

		el.dataset.longPress = '';
		el.addEventListener('pointerdown', down);
		el.addEventListener('touchend', touchended, { passive: false });
		el.addEventListener('touchcancel', dropped);
		el.addEventListener('contextmenu', contextmenu, true);
		return () => {
			end();
			delete el.dataset.longPress;
			el.removeEventListener('pointerdown', down);
			el.removeEventListener('touchend', touchended);
			el.removeEventListener('touchcancel', dropped);
			el.removeEventListener('contextmenu', contextmenu, true);
		};
	};
}
