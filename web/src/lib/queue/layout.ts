// Where the queue panel's rows are. Every row of the panel has the same height, so what shows
// is worked out from the scroll position alone, and only the rows in view are read from the
// queue and drawn (`requirements/performance.md` §6). The Up Next tab is one run of rows: the
// Manual Queue's items, then the line where Queue last adds songs, then the context's items. The
// items are one run of the worker's `upNext` section: the Manual Queue's first.

import type { QueueAnchor } from '$lib/api/types';

/** The height of every row, in pixels. */
export const ROW = 56;

/** The tallest a list is drawn, in pixels: Firefox drops a height past about 17.9M, so a longer one scrolls through a scaled range. */
export const MAX_SPACE = 10_000_000;

/** What one row of Up Next is; an item's `at` is its place in the `upNext` section. */
export type Row = { kind: 'line' } | { kind: 'item'; at: number };

/** A run of the `upNext` section's items, and the row of the first. */
export type Piece = { offset: number; limit: number; row: number };

/** How many rows Up Next has: all of its items and the line. */
export const upNextRows = (upNext: number) => upNext + 1;

/** What row `v` of Up Next is, with `manual` items in the Manual Queue: the line is row `manual`. */
export function upNextRow(v: number, manual: number): Row {
	if (v === manual) return { kind: 'line' };
	return { kind: 'item', at: v < manual ? v : v - 1 };
}

/** The runs of items to read for rows `first` up to `last` of Up Next. */
export function upNextPieces(first: number, last: number, manual: number, upNext: number) {
	const pieces: Piece[] = [];
	const manualTo = Math.min(last, manual);
	if (manualTo > first) {
		pieces.push({ offset: first, limit: manualTo - first, row: first });
	}
	const from = Math.max(first, manual + 1);
	const to = Math.min(last, upNextRows(upNext));
	if (to > from) {
		pieces.push({ offset: from - 1, limit: to - from, row: from });
	}
	return pieces;
}

/**
 * Where a drop at `gap`, the line before row `gap`, puts items: the Manual Queue's end just above
 * the line and the context's first item just below it. `itemAt` names the item of a row that is
 * drawn, and a gap in front of one of the `moving` items is taken past it, since the queue
 * refuses an anchor it is moving.
 */
export function anchorAt(
	gap: number,
	manual: number,
	upNext: number,
	itemAt: (v: number) => string | undefined,
	moving: ReadonlySet<string>
): QueueAnchor {
	const rows = upNextRows(upNext);
	let g = gap;
	while (g < rows && moving.has(itemAt(g) ?? '')) g++;
	if (g === manual) return { type: 'manualEnd' };
	if (g === 0) return { type: 'manualStart' };
	const item = g < rows ? itemAt(g) : undefined;
	if (item) return { type: 'before', item };
	return g < manual ? { type: 'manualEnd' } : { type: 'contextEnd' };
}
