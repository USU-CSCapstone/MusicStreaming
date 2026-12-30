import { expect, it } from 'vitest';
import { ambientColour, nearestHue } from './ambient';
import { solid } from './test-thumbhash';

it('gives the hue of a colour, and its chroma where that is within the most the layer takes', () => {
	// oklch(0.62 0.19 142) is about this green; the hash keeps it to within a few degrees.
	const green = ambientColour(solid(0, 160, 40))!;
	expect(green.h).toBeCloseTo(145, -1);
	expect(green.c).toBeGreaterThan(0.15);
	expect(green.c).toBeLessThanOrEqual(0.2);
	expect(ambientColour(solid(0, 90, 200))!.h).toBeCloseTo(255, -1);
});

it('caps the chroma of a vivid colour at the most the layer takes', () => {
	expect(ambientColour(solid(255, 0, 0))!.c).toBe(0.2);
});

it('gives null for no placeholder, one that cannot be read, and a near-grey picture', () => {
	expect(ambientColour(null)).toBeNull();
	expect(ambientColour('')).toBeNull();
	expect(ambientColour('not base64!')).toBeNull();
	expect(ambientColour(solid(128, 128, 128))).toBeNull();
	expect(ambientColour(solid(130, 126, 128))).toBeNull();
});

it.each([
	[350, 10, 370],
	[10, 350, -10],
	[120, 120, 120],
	[10, 190, -170],
	[370, 350, 350],
	[-10, 340, -20]
])('turns from hue %d to %d by the short way, to %d', (from, next, expected) => {
	expect(nearestHue(from, next)).toBe(expected);
});
