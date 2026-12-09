import type { Attachment } from 'svelte/attachments';
import { HOLD_MS, SLOP } from './long-press';

/** How far, in pixels, a swipe goes before letting go of it does what it does. */
export const THRESHOLD = 80;
/** How near the screen's left edge, in pixels, a finger goes down for the browser's back gesture. */
const EDGE = 20;

/** What a swipe on an element reports, from the moment it is claimed. */
export type SwipeHandlers = {
	/** The finger is `dx` pixels across from where it went down, rightward positive. */
	onmove: (dx: number) => void;
	/** The finger lifted past the threshold, moved that way. */
	onswipe: (direction: 'left' | 'right') => void;
	/** The swipe ended short of the threshold, or the browser or a second finger took it. */
	oncancel: () => void;
};

/**
 * Recognises a horizontal swipe on touch. A finger that moves more than 10px, mostly across, is a
 * swipe: from then on `onmove` follows it, and as it lifts `onswipe` says which way it went if it
 * went far enough, `oncancel` if not. One that moves mostly up or down is left to scroll (the
 * element is `touch-action: pan-y pinch-zoom`, so the browser scrolls only that way and still
 * zooms), and one that rests as
 * long as a long press before moving is left to the hold; past 10px the hold gives up, so a swipe
 * never also holds. A finger going down within 20px of the screen's left edge is left to the
 * browser's back gesture, a press something inside has claimed (its `pointerdown`'s default
 * prevented) to that, and a mouse or pen to themselves. The lift of a swipe is cancelled, so no
 * click follows it.
 */
export function swipe(
	{ onmove, onswipe, oncancel }: SwipeHandlers,
	{ threshold = THRESHOLD }: { threshold?: number } = {}
): Attachment<HTMLElement> {
	return (el) => {
		/**
		 * The finger down on the element, until it lifts or is given up; `timer` gives it to a hold
		 * if it has not moved by then.
		 */
		let finger: {
			pointer: number;
			x: number;
			y: number;
			dx: number;
			claimed: boolean;
			timer: ReturnType<typeof setTimeout>;
		} | null = null;
		/** A swipe ended, and its finger's `touchend` is still to come. */
		let lifting = false;

		const watch = (on: boolean) => {
			const listen = on ? addEventListener : removeEventListener;
			listen('pointerdown', secondFinger, true);
			listen('pointermove', moved, true);
			listen('pointerup', lifted, true);
			listen('pointercancel', taken, true);
		};

		/** Stops following the finger, reporting nothing more; says whether it was a swipe. */
		function end(): boolean {
			if (!finger) return false;
			const { claimed, timer } = finger;
			clearTimeout(timer);
			finger = null;
			watch(false);
			return claimed;
		}

		/** Leaves the finger to the browser or the hold, telling a swipe under way it is over. */
		function giveUp() {
			if (end()) oncancel();
		}

		function down(e: PointerEvent) {
			lifting = false;
			if (e.pointerType !== 'touch' || !e.isPrimary || e.defaultPrevented || finger) return;
			if (e.clientX < EDGE) return;
			finger = {
				pointer: e.pointerId,
				x: e.clientX,
				y: e.clientY,
				dx: 0,
				claimed: false,
				timer: setTimeout(() => {
					if (!finger?.claimed) end();
				}, HOLD_MS)
			};
			watch(true);
		}

		function secondFinger(e: PointerEvent) {
			if (e.pointerId !== finger?.pointer) giveUp();
		}

		function moved(e: PointerEvent) {
			if (e.pointerId !== finger?.pointer) return;
			const dx = e.clientX - finger.x;
			const dy = e.clientY - finger.y;
			if (!finger.claimed) {
				if (Math.hypot(dx, dy) <= SLOP) return;
				if (Math.abs(dx) <= Math.abs(dy)) {
					end();
					return;
				}
				finger.claimed = true;
			}
			finger.dx = dx;
			onmove(dx);
		}

		function lifted(e: PointerEvent) {
			if (e.pointerId !== finger?.pointer) return;
			const { dx } = finger;
			if (!end()) return;
			lifting = true;
			if (Math.abs(dx) >= threshold) onswipe(dx < 0 ? 'left' : 'right');
			else oncancel();
		}

		function taken(e: PointerEvent) {
			if (e.pointerId === finger?.pointer) giveUp();
		}

		/** The lift of a finger that swiped: cancelled, so no mouse events or click follow it. */
		function touchended(e: TouchEvent) {
			if (!lifting) return;
			lifting = false;
			e.preventDefault();
		}

		const dropped = () => (lifting = false);

		const touchAction = el.style.touchAction;
		el.style.touchAction = 'pan-y pinch-zoom';
		el.addEventListener('pointerdown', down);
		el.addEventListener('touchend', touchended, { passive: false });
		el.addEventListener('touchcancel', dropped);
		return () => {
			end();
			el.style.touchAction = touchAction;
			el.removeEventListener('pointerdown', down);
			el.removeEventListener('touchend', touchended);
			el.removeEventListener('touchcancel', dropped);
		};
	};
}
