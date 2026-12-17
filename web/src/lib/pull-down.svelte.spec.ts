import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PULL_THRESHOLD, keepsItsDrags, pullDown } from './pull-down';

let el: HTMLElement;
let detach: () => void;
let said: string[];

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['performance'] });
	el = document.createElement('div');
	el.innerHTML =
		'<button id="play"></button><div role="slider"></div><div popover id="sheet"><button id="row"></button></div>';
	document.body.append(el);
	said = [];
	detach = pullDown({
		from: (target) => !keepsItsDrags(target),
		onmove: (dy) => said.push(`move ${dy}`),
		onpull: () => said.push('pull'),
		oncancel: () => said.push('cancel')
	})(el) as () => void;
});

afterEach(() => {
	detach();
	el.remove();
	vi.useRealTimers();
});

/** A touch event of `type` on `target` with each finger of `points` (by identifier) down. */
function touch(
	type: string,
	points: Record<number, [number, number]>,
	target: Element = el.querySelector('#play')!
) {
	const list = Object.entries(points).map(
		([id, [clientX, clientY]]) => new Touch({ identifier: Number(id), target, clientX, clientY })
	);
	const event = new TouchEvent(type, {
		touches: type === 'touchend' ? [] : list,
		changedTouches: list,
		bubbles: true,
		cancelable: true
	});
	target.dispatchEvent(event);
	return event;
}

/** A finger down at (100, 100), moved to each of `steps` (`dy`, then milliseconds waited), then lifted. */
function stroke(steps: readonly (readonly [number, number])[], target?: Element) {
	touch('touchstart', { 1: [100, 100] }, target);
	let last = 0;
	for (const [dy, wait] of steps) {
		touch('touchmove', { 1: [100, 100 + dy] }, target);
		vi.advanceTimersByTime(wait);
		last = dy;
	}
	return touch('touchend', { 1: [100, 100 + last] }, target);
}

it('closes a pull that goes past the threshold, however slowly, and its lift gives no click', () => {
	const end = stroke([
		[40, 100],
		[PULL_THRESHOLD + 5, 400]
	]);
	expect(said.at(-1)).toBe('pull');
	expect(end.defaultPrevented).toBe(true);
});

it('closes a short flick', () => {
	stroke([
		[20, 8],
		[50, 8]
	]);
	expect(said).toEqual(['move 20', 'move 50', 'pull']);
});

it('springs back a fast stroke too short to be a flick', () => {
	stroke([
		[11, 2],
		[15, 2]
	]);
	expect(said).toEqual(['move 11', 'move 15', 'cancel']);
});

it('springs a short, slow pull back', () => {
	stroke([
		[30, 100],
		[60, 100]
	]);
	expect(said.at(-1)).toBe('cancel');
});

it('springs back a pull that paused before it lifted, though it began quickly', () => {
	stroke([
		[30, 8],
		[60, 300]
	]);
	expect(said.at(-1)).toBe('cancel');
});

it('never claims a finger that goes sideways', () => {
	touch('touchstart', { 1: [100, 100] });
	const move = touch('touchmove', { 1: [160, 120] });
	const end = touch('touchend', { 1: [160, 120] });
	expect(said).toEqual([]);
	expect([move.defaultPrevented, end.defaultPrevented]).toEqual([false, false]);
});

it('leaves a finger that goes up to scroll', () => {
	const move = (touch('touchstart', { 1: [100, 100] }), touch('touchmove', { 1: [100, 60] }));
	expect(move.defaultPrevented).toBe(false);
	expect(said).toEqual([]);
});

it('leaves a drag that starts on the waveform to seek', () => {
	const slider = el.querySelector('[role="slider"]')!;
	const end = stroke([[200, 8]], slider);
	expect(said).toEqual([]);
	expect(end.defaultPrevented).toBe(false);
});

it('leaves a drag that starts in a sheet layered over it to the sheet', () => {
	const end = stroke([[200, 8]], el.querySelector('#row')!);
	expect(said).toEqual([]);
	expect(end.defaultPrevented).toBe(false);
});

it('gives up the pull when a second finger comes down', () => {
	touch('touchstart', { 1: [100, 100] });
	touch('touchmove', { 1: [100, 160] });
	touch('touchstart', { 1: [100, 160], 2: [200, 160] });
	// Past the threshold, so a pull that was not given up would close.
	touch('touchend', { 1: [100, 260] });
	expect(said).toEqual(['move 60', 'cancel']);
});

it('cancels a pull the browser takes away', () => {
	touch('touchstart', { 1: [100, 100] });
	touch('touchmove', { 1: [100, 160] });
	touch('touchcancel', { 1: [100, 160] });
	expect(said).toEqual(['move 60', 'cancel']);
});

it('keeps a tap that drifts a little down a tap', () => {
	const end = stroke([[2, 50]]);
	expect(said).toEqual([]);
	expect(end.defaultPrevented).toBe(false);
});
