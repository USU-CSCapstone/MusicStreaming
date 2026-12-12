import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { longPress } from './long-press';
import { swipe } from './swipe';

let el: HTMLElement;
let detach: () => void;
let said: string[];

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	el = document.createElement('div');
	document.body.append(el);
	said = [];
	detach = swipe({
		onmove: (dx) => said.push(`move ${dx}`),
		onswipe: (direction) => said.push(direction),
		oncancel: () => said.push('cancel')
	})(el) as () => void;
});

afterEach(() => {
	detach();
	el.remove();
	vi.useRealTimers();
});

/** A pointer event of finger `id` (touch unless given) at (`x`, `y`) on the element. */
function pointer(type: string, x: number, y: number, id = 1, pointerType = 'touch') {
	const event = new PointerEvent(type, {
		pointerId: id,
		pointerType,
		isPrimary: id === 1,
		clientX: x,
		clientY: y,
		bubbles: true,
		cancelable: true
	});
	el.dispatchEvent(event);
	return event;
}

/** A finger put down at (`x`, 100), moved through each of `to`'s points, and lifted at the last. */
function stroke(x: number, to: readonly (readonly [number, number])[], pointerType = 'touch') {
	pointer('pointerdown', x, 100, 1, pointerType);
	for (const [tx, ty] of to) pointer('pointermove', tx, ty, 1, pointerType);
	const [lx, ly] = to.at(-1)!;
	pointer('pointerup', lx, ly, 1, pointerType);
}

/** A `touchend` on the element, and whether it was left to do what it does. */
function touchEnd() {
	const event = new Event('touchend', { bubbles: true, cancelable: true });
	el.dispatchEvent(event);
	return !event.defaultPrevented;
}

it('lets vertical scrolling and pinch-zoom be the browser’s', () => {
	expect(el.style.touchAction).toBe('pan-y pinch-zoom');
});

it('keeps a swipe going past a long press’s time', () => {
	pointer('pointerdown', 100, 100);
	pointer('pointermove', 200, 100);
	vi.advanceTimersByTime(1000);
	pointer('pointerup', 200, 100);
	expect(said).toEqual(['move 100', 'right']);
});

it.each([
	[
		'right',
		100,
		[
			[115, 102],
			[160, 104],
			[200, 104]
		],
		['move 15', 'move 60', 'move 100', 'right']
	],
	[
		'left',
		200,
		[
			[188, 99],
			[130, 96],
			[110, 96]
		],
		['move -12', 'move -70', 'move -90', 'left']
	]
] as const)(
	'fires once for a swipe %s past the threshold, and cancels its lift',
	(_, x, to, out) => {
		stroke(x, to);
		expect(said).toEqual(out);
		expect(touchEnd()).toBe(false);
		// Only that finger's: the next tap is left alone.
		expect(touchEnd()).toBe(true);
		vi.advanceTimersByTime(1000);
		expect(said).toHaveLength(out.length);
	}
);

it.each([
	[
		'a short swipe',
		100,
		[
			[140, 100],
			[170, 100]
		],
		['move 40', 'move 70', 'cancel']
	],
	[
		'one that comes back',
		100,
		[
			[200, 100],
			[150, 100]
		],
		['move 100', 'move 50', 'cancel']
	],
	[
		'a mostly vertical one',
		100,
		[
			[108, 112],
			[300, 140]
		],
		[]
	],
	['one inside the slop', 100, [[108, 104]], []],
	['one from the screen’s left edge', 19, [[200, 100]], []]
] as const)('does not fire for %s', (_, x, to, out) => {
	stroke(x, to);
	expect(said).toEqual(out);
	expect(touchEnd()).toBe(out.length === 0);
});

it('leaves a mouse and a pen alone', () => {
	stroke(100, [[300, 100]], 'mouse');
	stroke(100, [[300, 100]], 'pen');
	expect(said).toEqual([]);
});

it('leaves alone a press something inside the element has claimed', () => {
	const grip = document.createElement('span');
	el.append(grip);
	grip.addEventListener('pointerdown', (e) => e.preventDefault());
	grip.dispatchEvent(
		new PointerEvent('pointerdown', {
			pointerId: 1,
			pointerType: 'touch',
			isPrimary: true,
			clientX: 100,
			clientY: 100,
			bubbles: true,
			cancelable: true
		})
	);
	pointer('pointermove', 300, 100);
	expect(said).toEqual([]);
});

it.each([
	['the browser takes it', () => pointer('pointercancel', 200, 100)],
	['a second finger comes down', () => pointer('pointerdown', 50, 50, 2)]
])('cancels a swipe under way once %s, and fires nothing as it lifts', (_, then) => {
	pointer('pointerdown', 100, 100);
	pointer('pointermove', 200, 100);
	then();
	pointer('pointerup', 200, 100);
	expect(said).toEqual(['move 100', 'cancel']);
});

it('leaves a finger that rested as long as a hold to the hold, which a swipe cancels', () => {
	const holds: unknown[] = [];
	const leave = longPress((at) => holds.push(at))(el) as () => void;

	// A swipe begun at once: the hold never fires.
	stroke(100, [[200, 100]]);
	vi.advanceTimersByTime(1000);
	expect(holds).toEqual([]);
	expect(said).toEqual(['move 100', 'right']);

	// A finger that rests first is holding: moving it afterwards swipes nothing.
	said = [];
	pointer('pointerdown', 100, 100);
	vi.advanceTimersByTime(450);
	pointer('pointermove', 200, 100);
	pointer('pointerup', 200, 100);
	expect(holds).toHaveLength(1);
	expect(said).toEqual([]);
	leave();
});

it('stops following a finger once detached', () => {
	pointer('pointerdown', 100, 100);
	detach();
	pointer('pointermove', 200, 100);
	pointer('pointerup', 200, 100);
	expect(said).toEqual([]);
	expect(el.style.touchAction).toBe('');
	detach = () => {};
});
