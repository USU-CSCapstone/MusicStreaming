import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RowPress, type RowPressHooks } from './row-press.svelte';

/** The panel spans x from 0 to 300; every gap is 50px tall. */
let hooks: RowPressHooks;
let press: RowPress;

beforeEach(() => {
	hooks = {
		gapAt: (y) => Math.round(y / 50),
		outside: (x) => x >= 300,
		nudge: () => false,
		capture: vi.fn(),
		onselect: vi.fn(),
		onmove: vi.fn(),
		onremove: vi.fn()
	};
	press = new RowPress(hooks);
});

const at = (x: number, y: number, pointerId = 1) => ({ pointerId, clientX: x, clientY: y });
const up = (pointerId = 1) => press.up({ pointerId, pointerType: 'mouse' });

describe('RowPress', () => {
	it('selects a row let go where it was pressed, small movement included', () => {
		press.down(at(10, 10), 'a', ['a'], { movable: true, selects: 'alone' });
		press.move(at(12, 12));
		expect(press.dragging).toBe(false);
		up();
		expect(hooks.onselect).toHaveBeenCalledWith('a', 'alone', 'mouse');
		expect(press.pressing).toBe(false);
	});

	it('drags past 4px, holding the pointer, and drops what it carries at the gap', () => {
		press.down(at(10, 10), 'a', ['a', 'b'], { movable: true, selects: 'alone' });
		press.move(at(10, 160));
		expect(hooks.capture).toHaveBeenCalledWith(1);
		expect(press.ghost).toEqual({ x: 10, y: 160, out: false, count: 2 });
		expect(press.gap).toBe(3);
		expect([press.carries('b'), press.carries('c')]).toEqual([true, false]);
		up();
		expect(hooks.onmove).toHaveBeenCalledWith(['a', 'b'], 3, 'a');
		expect(hooks.onselect).not.toHaveBeenCalled();
	});

	it('removes the rows a drag carried from its start once let go outside the panel, and drops them again once back', () => {
		press.down(at(10, 10), 'a', ['a', 'b'], { movable: true, selects: 'none' });
		press.move(at(320, 100));
		expect([press.ghost?.out, press.gap]).toEqual([true, null]);
		press.move(at(100, 100));
		expect(press.gap).toBe(2);
		press.move(at(320, 100));
		up();
		expect(hooks.onremove).toHaveBeenCalledWith(['a', 'b'], 'a');
		expect(hooks.onmove).not.toHaveBeenCalled();
	});

	it('ends a press that cannot drag once it moves, doing nothing', () => {
		press.down(at(10, 10), 'a', ['a'], { movable: false, selects: 'alone' });
		press.move(at(10, 40));
		expect(press.pressing).toBe(false);
		up();
		expect(hooks.onselect).not.toHaveBeenCalled();
	});

	it.each([
		['cancelled', () => press.cancel()],
		['lost by its pointer', () => press.lose(1)]
	])('does nothing once %s', (_, end) => {
		press.down(at(10, 10), 'a', ['a'], { movable: true, selects: 'alone' });
		press.move(at(10, 160));
		end();
		expect([press.pressing, press.dragging, press.ghost]).toEqual([false, false, null]);
		up();
		expect(
			[hooks.onselect, hooks.onmove, hooks.onremove].map((f) => vi.mocked(f).mock.calls)
		).toEqual([[], [], []]);
	});

	it('takes no notice of another pointer', () => {
		press.down(at(10, 10), 'a', ['a'], { movable: true, selects: 'alone' });
		press.move(at(10, 160, 2));
		press.lose(2);
		expect([press.pressing, press.dragging]).toEqual([true, false]);
	});

	it('is grabbed while pressed to move or dragging, not while pressed only to select', () => {
		press.down(at(10, 10), 'a', ['a'], { movable: false, selects: 'alone' });
		expect(press.grabbed).toBe(false);
		press.cancel();
		press.down(at(10, 10), 'a', ['a'], { movable: true, selects: 'toggle' });
		expect(press.grabbed).toBe(true);
		press.move(at(10, 160));
		expect(press.grabbed).toBe(true);
	});

	it('aims again as the list scrolls under a drag held near its edge', async () => {
		let scrolled = 0;
		hooks.nudge = () => ++scrolled < 3;
		hooks.gapAt = (y) => Math.round(y / 50) + scrolled;
		press.down(at(10, 10), 'a', ['a'], { movable: true, selects: 'alone' });
		press.move(at(10, 160));
		await expect.poll(() => press.gap).toBe(3 + 2);
		press.cancel();
	});
});
