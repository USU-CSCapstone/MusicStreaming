import type { Attachment } from 'svelte/attachments';
import { SLOP } from './long-press';

/** How far, in pixels, a pull goes before letting go of it does what it does. */
export const PULL_THRESHOLD = 120;
/** How fast, in pixels a millisecond, a pull may be let go of short of the threshold and still count. */
const FLICK = 0.5;
/** How far a flick has to have gone at least, in pixels, so a tap's jitter is never one. */
const FLICK_MIN = 24;
/** How far back from the lift, in milliseconds, the finger's speed is measured. */
const FLICK_WINDOW_MS = 100;

/**
 * Whether `target` keeps its own drags, so a pull never starts on it: a slider, which a finger
 * drags along, or anything in a sheet or dialog layered over what is pulled.
 */
export const keepsItsDrags = (target: EventTarget | null) =>
	target instanceof Element && !!target.closest('[role="slider"], [popover], dialog');

/** What a pull on an element reports, from the moment it is claimed. */
export type PullHandlers = {
	/** Whether a finger going down on `target` may start a pull, such as only at the top of a scroller. */
	from: (target: EventTarget | null) => boolean;
	/** The finger is `dy` pixels below where it went down. */
	onmove: (dy: number) => void;
	/** The finger lifted far enough down, or flicked down. */
	onpull: () => void;
	/** The pull ended short, or a second finger or the browser took it. */
	oncancel: () => void;
};

/**
 * Recognises a finger pulling the element down: one whose first move is down, more than across,
 * from where `from` allows, once it has gone past `SLOP` so a tap that drifts stays a tap. From then on the page does not scroll for it, `onmove` follows it,
 * and as it lifts `onpull` says it went past `PULL_THRESHOLD` or was flicked down, `oncancel`
 * that it did not. A finger whose first move is up or across is left to scroll or to whatever
 * else it does, such as a swipe or a slider. Touch events, not pointer events: the browser takes
 * a pointer away as soon as it starts to scroll, and only a cancelable first `touchmove` can keep
 * it from scrolling. Its lift is cancelled, so no click follows it. A mouse or pen is left alone.
 */
export function pullDown({
	from,
	onmove,
	onpull,
	oncancel
}: PullHandlers): Attachment<HTMLElement> {
	return (el) => {
		/** The finger down on the element, until it lifts or is given up. */
		let finger: {
			id: number;
			x: number;
			y: number;
			claimed: boolean;
			/** Its recent places and times, for how fast it was going as it lifted. */
			recent: { y: number; t: number }[];
		} | null = null;

		const touchOf = (list: TouchList) => [...list].find((t) => t.identifier === finger?.id) ?? null;

		/** Lets the finger go, telling a pull under way it is over. */
		function giveUp() {
			const claimed = finger?.claimed;
			finger = null;
			if (claimed) oncancel();
		}

		function start(e: TouchEvent) {
			if (e.touches.length !== 1) return giveUp();
			if (!from(e.target)) return;
			const { identifier: id, clientX: x, clientY: y } = e.touches[0];
			finger = { id, x, y, claimed: false, recent: [] };
		}

		function move(e: TouchEvent) {
			const touch = finger && touchOf(e.changedTouches);
			if (!finger || !touch) return;
			const dx = touch.clientX - finger.x;
			const dy = touch.clientY - finger.y;
			if (!finger.claimed) {
				// Within the slop a downward finger is only kept from scrolling, so a tap stays one.
				if (dy <= 0 || !e.cancelable) {
					finger = null;
					return;
				}
				if (Math.hypot(dx, dy) <= SLOP) return e.preventDefault();
				// The first move past it decides: more than across.
				if (Math.abs(dx) > dy) {
					finger = null;
					return;
				}
				finger.claimed = true;
			}
			e.preventDefault();
			const now = performance.now();
			finger.recent = finger.recent.filter((s) => now - s.t <= FLICK_WINDOW_MS);
			finger.recent.push({ y: touch.clientY, t: now });
			onmove(Math.max(0, dy));
		}

		function end(e: TouchEvent) {
			const touch = finger && touchOf(e.changedTouches);
			if (!finger || !touch) return;
			const { claimed, y, recent } = finger;
			finger = null;
			if (!claimed) return;
			if (e.cancelable) e.preventDefault();
			const dy = touch.clientY - y;
			const now = performance.now();
			const since = recent.find((s) => now - s.t <= FLICK_WINDOW_MS);
			const speed = since && now > since.t ? (touch.clientY - since.y) / (now - since.t) : 0;
			if (dy >= PULL_THRESHOLD || (speed >= FLICK && dy >= FLICK_MIN)) onpull();
			else oncancel();
		}

		el.addEventListener('touchstart', start, { passive: true });
		el.addEventListener('touchmove', move, { passive: false });
		el.addEventListener('touchend', end, { passive: false });
		el.addEventListener('touchcancel', giveUp);
		return () => {
			finger = null;
			el.removeEventListener('touchstart', start);
			el.removeEventListener('touchmove', move);
			el.removeEventListener('touchend', end);
			el.removeEventListener('touchcancel', giveUp);
		};
	};
}
