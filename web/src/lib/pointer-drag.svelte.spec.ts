import { afterEach, expect, it } from 'vitest';
import { mouse } from './test-mouse';
import { pointerDrag } from './pointer-drag';

let target: HTMLElement | undefined;
let detach: () => void;
afterEach(() => target?.remove());

/** A box at a known place, drawn by the page itself so the mouse hits it. */
function box(handlers: Parameters<typeof pointerDrag>[0]) {
	target = document.createElement('div');
	target.style.cssText =
		'position:fixed;left:100px;top:100px;width:50px;height:50px;touch-action:none';
	document.body.append(target);
	detach = pointerDrag(handlers)(target) as () => void;
	return target;
}

it('reports the distance moved from where the pointer went down, also outside the element', async () => {
	const log: string[] = [];
	box({
		onstart: () => log.push('start'),
		onmove: (dx, dy) => log.push(`move ${Math.round(dx)},${Math.round(dy)}`),
		onend: (dx, dy) => log.push(`end ${Math.round(dx)},${Math.round(dy)}`)
	});

	await mouse('mousePressed', 120, 120);
	await mouse('mouseMoved', 130, 125);
	await mouse('mouseMoved', 400, 300);
	await mouse('mouseReleased', 400, 300);
	await mouse('mouseMoved', 500, 500);

	expect(log).toEqual(['start', 'move 10,5', 'move 280,180', 'end 280,180']);
});

it('ignores movement when no drag started on it', async () => {
	const log: string[] = [];
	box({ onmove: () => log.push('move'), onend: () => log.push('end') });

	await mouse('mouseMoved', 300, 300);

	expect(log).toEqual([]);
});

it('takes a second drag after the first', async () => {
	const log: string[] = [];
	box({
		onstart: () => log.push('start'),
		onmove: (dx) => log.push(`move ${Math.round(dx)}`),
		onend: (dx) => log.push(`end ${Math.round(dx)}`)
	});

	await mouse('mousePressed', 120, 120);
	await mouse('mouseReleased', 120, 120);
	await mouse('mousePressed', 120, 120);
	await mouse('mouseMoved', 135, 120);
	await mouse('mouseReleased', 135, 120);

	expect(log).toEqual(['start', 'end 0', 'start', 'move 15', 'end 15']);
});

it('ends a drag in progress once when the element is removed, where the pointer last was', async () => {
	const log: string[] = [];
	box({
		onmove: (dx) => log.push(`move ${Math.round(dx)}`),
		onend: (dx, dy) => log.push(`end ${Math.round(dx)},${Math.round(dy)}`)
	});

	await mouse('mousePressed', 120, 120);
	await mouse('mouseMoved', 140, 120);
	detach();
	await mouse('mouseReleased', 200, 120);

	expect(log).toEqual(['move 20', 'end 20,0']);
});

it('reports no end when the element is removed with no drag in progress', () => {
	const log: string[] = [];
	box({ onmove: () => {}, onend: () => log.push('end') });

	detach();

	expect(log).toEqual([]);
});
