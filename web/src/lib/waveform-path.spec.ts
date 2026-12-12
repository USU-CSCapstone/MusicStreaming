import { describe, expect, it } from 'vitest';
import { wavePath } from './waveform-path';

type Command = { name: string; nums: number[] };

function commands(d: string): Command[] {
	return [...d.matchAll(/([MLQAZ])([^MLQAZ]*)/g)].map((m) => ({
		name: m[1],
		nums: (m[2].match(/-?\d+(\.\d+)?/g) ?? []).map(Number)
	}));
}

/** The point each command ends at, and its control point if it is a curve. */
const end = (c: Command): [number, number] => [c.nums.at(-2)!, c.nums.at(-1)!];

/** The path's top edge, its right cap, then its bottom edge, left to right as drawn. */
function edges(d: string) {
	const cmds = commands(d);
	const arcs = cmds.flatMap((c, i) => (c.name === 'A' ? [i] : []));
	return {
		top: cmds.slice(0, arcs[0]),
		bottom: cmds.slice(arcs[0] + 1, arcs[1]),
		bottomStart: end(cmds[arcs[0]])
	};
}

const points = Uint8Array.from({ length: 300 }, (_, i) => Math.round(128 + 120 * Math.sin(i / 5)));

describe('wavePath', () => {
	it('is closed and within the box', () => {
		const d = wavePath(points, 440, 32);
		expect(d.startsWith('M')).toBe(true);
		expect(d.endsWith('Z')).toBe(true);
		const all = commands(d).filter((c) => c.name !== 'A');
		const xs = all.flatMap((c) => c.nums.filter((_, i) => i % 2 === 0));
		const ys = all.flatMap((c) => c.nums.filter((_, i) => i % 2 === 1));
		expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
		expect(Math.max(...xs)).toBeLessThanOrEqual(440);
		expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
		expect(Math.max(...ys)).toBeLessThanOrEqual(32);
	});

	it('mirrors the top edge exactly in the bottom edge, ends included', () => {
		const loud = Uint8Array.from([0, 255, 0, 255, 0, 0, 255, 0, 255, 0]);
		const { top, bottom, bottomStart } = edges(wavePath(loud, 70, 40));
		const topEnds = [end(top[0]), ...top.slice(1).map(end)];
		const bottomEnds = [bottomStart, ...bottom.map(end)].reverse();
		expect(bottomEnds).toHaveLength(topEnds.length);
		topEnds.forEach(([x, y], i) => {
			expect(bottomEnds[i][0]).toBeCloseTo(x, 0);
			expect(bottomEnds[i][1]).toBeCloseTo(40 - y, 0);
		});
		const topCurves = top.filter((c) => c.name === 'Q').map((c) => c.nums);
		const bottomCurves = bottom
			.filter((c) => c.name === 'Q')
			.map((c) => c.nums)
			.reverse();
		expect(bottomCurves).toHaveLength(topCurves.length);
		topCurves.forEach(([x, y], i) => {
			expect(bottomCurves[i][0]).toBeCloseTo(x, 0);
			expect(bottomCurves[i][1]).toBeCloseTo(40 - y, 0);
		});
	});

	it('ends in the same rounded caps as the plain bar, however loud the ends', () => {
		const d = wavePath(new Uint8Array(100).fill(255), 200, 40);
		expect(d.startsWith('M2 18 ')).toBe(true);
		expect(d).toContain(' A2 2 0 0 1 198 22 ');
		expect(d).toContain(' A2 2 0 0 1 2 18 Z');
	});

	it('never thins below the least half-height', () => {
		const { top } = edges(wavePath(new Uint8Array(100), 200, 40));
		for (const c of top) expect(end(c)[1]).toBeLessThanOrEqual(18);
		for (const c of top.filter((c) => c.name === 'Q')) expect(c.nums[1]).toBeLessThanOrEqual(18);
	});

	it('resamples to about one point per 3px', () => {
		const curves = (wavePath(points, 140, 32).match(/Q/g) ?? []).length;
		expect(curves).toBeGreaterThan(2 * 42);
		expect(curves).toBeLessThan(2 * 50);
	});

	it('keeps a short quiet break in a loud passage', () => {
		// Six quiet points among 600 loud ones, about half a second of a minute's song, 440px wide.
		const loud = Uint8Array.from({ length: 600 }, (_, i) => (i >= 300 && i < 306 ? 10 : 240));
		const { top } = edges(wavePath(loud, 440, 40));
		// Away from the rounded ends, the top edge comes down toward the middle line at the break.
		const middle = top.map(end).filter(([x]) => x > 100 && x < 340);
		expect(Math.max(...middle.map(([, y]) => y))).toBeGreaterThan(5);
	});

	it('draws a plain rounded bar without points', () => {
		for (const p of [null, new Uint8Array()]) {
			expect(wavePath(p, 200, 40)).toBe('M2 18 L198 18 A2 2 0 0 1 198 22 L2 22 A2 2 0 0 1 2 18 Z');
		}
	});

	it('is empty when the box has no area', () => {
		expect(wavePath(points, 0, 32)).toBe('');
		expect(wavePath(points, 100, 0)).toBe('');
	});
});
