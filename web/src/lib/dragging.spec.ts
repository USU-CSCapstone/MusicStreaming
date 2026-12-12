import { afterEach, describe, expect, it, vi } from 'vitest';
import { songs } from './adding.svelte';
import { carried, drop, edgeStep, lift } from './dragging';
import { shell } from './shell.svelte';

describe('edgeStep', () => {
	const box = { top: 100, bottom: 500 };

	it('scrolls toward the edge a drag is near, faster the closer, and not in the middle', () => {
		expect(edgeStep(300, box)).toBe(0);
		expect(edgeStep(130, box)).toBeLessThan(0);
		expect(edgeStep(480, box)).toBeGreaterThan(0);
		expect(Math.abs(edgeStep(110, box))).toBeGreaterThan(Math.abs(edgeStep(140, box)));
		expect(edgeStep(-500, box)).toBe(-20);
		expect(edgeStep(2000, box)).toBe(20);
	});
});

describe('lift and drop', () => {
	const what = songs([]);
	const start = () => lift({ dataTransfer: null } as unknown as DragEvent, what, 'L');

	afterEach(() => {
		vi.useRealTimers();
		drop();
		shell.close();
	});

	it('puts the queue in the lyrics’ place while a drag lasts, and gives it back after', () => {
		vi.useFakeTimers();
		shell.open('lyrics');
		start();
		// Not in the dragstart itself, which a changed page can cancel.
		expect(shell.panel).toBe('lyrics');
		vi.runAllTimers();
		expect(shell.panel).toBe('queue');
		expect(carried.what).toBe(what);
		drop();
		expect(carried.what).toBeNull();
		expect(shell.panel).toBe('lyrics');
		// A second drop, as a drop and then its dragend make, changes nothing more.
		shell.close();
		drop();
		expect(shell.panel).toBeNull();
	});

	it('leaves the panels alone when the lyrics are not open, or the queue was closed meanwhile', () => {
		vi.useFakeTimers();
		start();
		vi.runAllTimers();
		expect(shell.panel).toBeNull();
		drop();
		expect(shell.panel).toBeNull();

		shell.open('lyrics');
		start();
		vi.runAllTimers();
		shell.close();
		drop();
		expect(shell.panel).toBeNull();
	});

	it('leaves the user’s own queue open, and sets nothing aside, for a drag after a swapped one', () => {
		vi.useFakeTimers();
		shell.open('lyrics');
		start();
		vi.runAllTimers();
		drop();

		shell.open('queue');
		start();
		vi.runAllTimers();
		drop();
		expect(shell.panel).toBe('queue');
	});

	it('does not swap for a drag that ended before the swap was due', () => {
		vi.useFakeTimers();
		shell.open('lyrics');
		start();
		drop();
		vi.runAllTimers();
		expect(shell.panel).toBe('lyrics');
	});
});
