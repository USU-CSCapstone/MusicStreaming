import { bars } from './waveform';

/**
 * Horizontal distance between the outline's control points, in pixels: close enough that a
 * short break or the edge of a section shows where it is, and no closer, which would draw noise.
 */
const SPACING = 3;
/** Half the thickness of the plain bar, and the least half-height the shape thins to. */
const MIN_HALF = 2;

type Point = readonly [number, number];

const f = (n: number) => Math.round(n * 10) / 10;
const at = ([x, y]: Point) => `${f(x)} ${f(y)}`;

/**
 * A closed SVG path for the waveform in a `width` by `height` pixel box: one continuous
 * shape mirrored about the middle, its outline a quadratic curve through the midpoints of
 * `points` resampled to about one per 3px, closed by rounded ends. Null `points` give a
 * plain rounded bar. Empty when the box has no area.
 */
export function wavePath(points: Uint8Array | null, width: number, height: number): string {
	if (width <= 0 || height <= 0) return '';
	const mid = height / 2;
	const least = Math.min(MIN_HALF, mid);
	const cap = Math.min(least, width / 2);
	const half = halfHeights(points, width, mid, least);
	const segments = half.length - 1;
	const x = (i: number) => cap + ((width - 2 * cap) * i) / segments;
	const vertex = (i: number): Point => [x(i), mid - half[i]];

	// The top edge, left to right: `ends[k]` is reached from `controls[k]`, or by a straight line when that is null.
	const ends: Point[] = [vertex(0)];
	const controls: (Point | null)[] = [null];
	for (let i = 1; i < segments; i++) {
		controls.push(vertex(i));
		ends.push([(x(i) + x(i + 1)) / 2, mid - (half[i] + half[i + 1]) / 2]);
	}
	controls.push(null);
	ends.push(vertex(segments));

	// The bottom edge is the top one reversed and flipped about the middle.
	const flip = ([px, py]: Point): Point => [px, height - py];
	const edge = (control: Point | null, end: Point) =>
		control ? ` Q${at(control)} ${at(end)}` : ` L${at(end)}`;
	const last = ends.length - 1;
	const capArc = `A${f(cap)} ${f(least)} 0 0 1`;
	let d = `M${at(ends[0])}`;
	for (let k = 1; k <= last; k++) d += edge(controls[k], ends[k]);
	d += ` ${capArc} ${at(flip(ends[last]))}`;
	for (let k = last; k >= 1; k--) {
		const control = controls[k];
		d += edge(control && flip(control), flip(ends[k - 1]));
	}
	return `${d} ${capArc} ${at(ends[0])} Z`;
}

/** The half-height at each vertex; the first and last are the least, so the ends close in rounded caps. */
function halfHeights(points: Uint8Array | null, width: number, mid: number, least: number) {
	if (!points || points.length === 0) return [least, least];
	const segments = Math.max(2, Math.round(width / SPACING));
	const half = bars(points, segments + 1).map((v) => Math.max(least, v * mid));
	half[0] = half[segments] = least;
	return half;
}
