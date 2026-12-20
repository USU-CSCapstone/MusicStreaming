import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { longPress } from './long-press';

let el: HTMLElement;
let detach: () => void;
let presses: { x: number; y: number }[];

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	el = document.createElement('div');
	document.body.append(el);
	presses = [];
	detach = longPress((at) => presses.push(at))(el) as () => void;
});

afterEach(() => {
	detach();
	el.remove();
	vi.useRealTimers();
});

/** A pointer event of finger `id` (touch unless given) at (`x`, `y`) on `on`. */
function pointer(type: string, x: number, y: number, id = 1, pointerType = 'touch', on = el) {
	const event = new PointerEvent(type, {
		pointerId: id,
		pointerType,
		isPrimary: id === 1,
		clientX: x,
		clientY: y,
		bubbles: true,
		cancelable: true
	});
	on.dispatchEvent(event);
	return event;
}

/** A `touchend` on the element, and whether it was left to do what it does. */
function touchEnd() {
	const event = new Event('touchend', { bubbles: true, cancelable: true });
	el.dispatchEvent(event);
	return !event.defaultPrevented;
}

it('fires once for a finger held still, with where it went down, and cancels its lift', () => {
	pointer('pointerdown', 20, 30);
	pointer('pointermove', 26, 36);
	vi.advanceTimersByTime(449);
	expect(presses).toEqual([]);
	vi.advanceTimersByTime(1);
	expect(presses).toEqual([{ x: 20, y: 30 }]);
	vi.advanceTimersByTime(1000);
	expect(presses).toHaveLength(1);

	pointer('pointerup', 26, 36);
	expect(touchEnd()).toBe(false);
	// Only that finger's: the next tap is left alone.
	expect(touchEnd()).toBe(true);
});

it.each([
	['the browser cancels the touch', () => el.dispatchEvent(new Event('touchcancel'))],
	['the next finger goes down', () => pointer('pointerdown', 50, 50)]
])('leaves later lifts alone after a hold whose lift never came, once %s', (_, then) => {
	pointer('pointerdown', 20, 30);
	vi.advanceTimersByTime(450);
	expect(presses).toHaveLength(1);
	then();
	pointer('pointerup', 50, 50);
	expect(touchEnd()).toBe(true);
});

it.each([
	['moves more than 10px', () => pointer('pointermove', 20, 41)],
	['lifts', () => pointer('pointerup', 20, 30)],
	['is taken by the browser', () => pointer('pointercancel', 20, 30)],
	['is joined by a second finger', () => pointer('pointerdown', 80, 80, 2)],
	['sees the page scroll', () => document.dispatchEvent(new Event('scroll'))]
])('does not fire for a finger that %s', (_, then) => {
	pointer('pointerdown', 20, 30);
	then();
	vi.advanceTimersByTime(1000);
	expect(presses).toEqual([]);
	expect(touchEnd()).toBe(true);
});

it('leaves a mouse alone', () => {
	pointer('pointerdown', 20, 30, 1, 'mouse');
	vi.advanceTimersByTime(1000);
	expect(presses).toEqual([]);
});

it('takes the browser’s menu for a hold as the hold, and keeps it from showing', () => {
	pointer('pointerdown', 20, 30);
	const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
	el.dispatchEvent(menu);
	expect(presses).toEqual([{ x: 20, y: 30 }]);
	expect(menu.defaultPrevented).toBe(true);
	vi.advanceTimersByTime(1000);
	expect(presses).toHaveLength(1);
});
