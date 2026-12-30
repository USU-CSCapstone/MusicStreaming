/** An anchor's box in viewport coordinates; a point is a box with no size. */
export type Box = { left: number; top: number; right: number; bottom: number };

/** The room that is never used at the window's edges. */
export const MARGIN = 8;

const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), max);

/**
 * Where the top-left corner of a `width` by `height` surface goes beside `anchor` in a window of
 * `room`: under the anchor and lined up with its left edge, lined up with its right edge when the
 * left would run off, and above it when it does not fit below but does fit above. The result is always
 * inside the window, as long as the surface is no larger than the window less its margins.
 */
export function placeBeside(
	anchor: Box,
	size: { width: number; height: number },
	room: { width: number; height: number },
	gap: number
): { left: number; top: number } {
	const { width, height } = size;
	const left = anchor.left + width > room.width - MARGIN ? anchor.right - width : anchor.left;

	const below = anchor.bottom + gap;
	const above = anchor.top - gap - height;
	const fitsBelow = below + height <= room.height - MARGIN;
	const fitsAbove = above >= MARGIN;
	const roomBelow = room.height - MARGIN - below;
	const roomAbove = anchor.top - gap - MARGIN;
	const top = fitsBelow || (!fitsAbove && roomBelow >= roomAbove) ? below : above;

	return {
		left: clamp(left, MARGIN, room.width - MARGIN - width),
		top: clamp(top, MARGIN, room.height - MARGIN - height)
	};
}
