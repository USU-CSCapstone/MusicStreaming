import { describe, expect, it } from 'vitest';
import { anchorAt, LINE, ROW, Rows, upNextPieces, upNextRow, upNextRows } from './layout';

/** Items named after their places in Up Next, for a queue with `manual` Manual Queue items. */
const itemAt = (manual: number) => (v: number) => {
	const row = upNextRow(v, manual);
	return row.kind === 'item' ? `item${row.at}` : undefined;
};

describe('Up Next rows', () => {
	it('puts the Manual Queue first, then the line, then the context', () => {
		// Two Manual items, then three of the context.
		expect(upNextRows(5)).toBe(6);
		expect([0, 1, 2, 3, 4, 5].map((v) => upNextRow(v, 2))).toEqual([
			{ kind: 'item', at: 0 },
			{ kind: 'item', at: 1 },
			{ kind: 'line' },
			{ kind: 'item', at: 2 },
			{ kind: 'item', at: 3 },
			{ kind: 'item', at: 4 }
		]);
	});

	it('leads with the line when the Manual Queue is empty', () => {
		expect(upNextRows(1)).toBe(2);
		expect([0, 1].map((v) => upNextRow(v, 0))).toEqual([{ kind: 'line' }, { kind: 'item', at: 0 }]);
	});

	it('windows the items to read to the rows in view, however long the queue is', () => {
		// Row 250,000 is the context's item 249,996 of 500,000, after three Manual items and the line.
		expect(upNextPieces(250_000, 250_020, 3, 500_003)).toEqual([
			{ offset: 3 + 249_996, limit: 20, row: 250_000 }
		]);
		expect(upNextPieces(0, 12, 3, 500_003)).toEqual([
			{ offset: 0, limit: 3, row: 0 },
			{ offset: 3, limit: 8, row: 4 }
		]);
		expect(upNextPieces(0, 3, 0, 0)).toEqual([]);
	});

	it('reads the same items as the rows it draws', () => {
		for (const [manual, upNext] of [
			[0, 4],
			[1, 1],
			[2, 5],
			[3, 3]
		]) {
			const rows = upNextRows(upNext);
			const read = upNextPieces(0, rows, manual, upNext).flatMap((p) =>
				Array.from({ length: p.limit }, (_, k) => [p.row + k, p.offset + k])
			);
			const drawn = Array.from({ length: rows }, (_, v) => ({
				v,
				row: upNextRow(v, manual)
			})).flatMap(({ v, row }) => (row.kind === 'item' ? [[v, row.at]] : []));
			expect(read).toEqual(drawn);
			expect(drawn.map(([, at]) => at)).toEqual(Array.from({ length: upNext }, (_, k) => k));
		}
	});
});

describe('where a drop lands', () => {
	/** Where a drop at `gap` lands, with defaults for the queue's shape: 2 Manual, 3 of the context. */
	const at = (gap: number, manual = 2, upNext = 5, moving: string[] = []) =>
		anchorAt(gap, manual, upNext, itemAt(manual), new Set(moving));

	it('names the item it lands before, within either part', () => {
		expect(at(1)).toEqual({ type: 'before', item: 'item1' });
		expect(at(4)).toEqual({ type: 'before', item: 'item3' });
	});

	it('is the Manual Queue at its edges, and the context at its end', () => {
		expect(at(0)).toEqual({ type: 'manualStart' });
		expect(at(2)).toEqual({ type: 'manualEnd' });
		expect(at(6)).toEqual({ type: 'contextEnd' });
	});

	it('puts the gap under the line before the context’s first item, and above it at the Manual end', () => {
		expect(at(3)).toEqual({ type: 'before', item: 'item2' });
	});

	it('is the Manual Queue’s end when it is empty and the drop is above the line', () => {
		expect(at(0, 0, 3)).toEqual({ type: 'manualEnd' });
		expect(at(1, 0, 3)).toEqual({ type: 'before', item: 'item0' });
	});

	it('skips past items that are being moved, which the queue would refuse as an anchor', () => {
		expect(at(4, 2, 5, ['item3'])).toEqual({ type: 'before', item: 'item4' });
		expect(at(5, 2, 5, ['item3', 'item4'])).toEqual({ type: 'contextEnd' });
		expect(at(1, 2, 5, ['item1'])).toEqual({ type: 'manualEnd' });
	});
});

describe('Rows', () => {
	it('puts every row a row apart but the short one, and the rows after it that much higher', () => {
		const rows = new Rows(2, LINE);
		expect([0, 1, 2, 3, 4].map((v) => rows.top(v))).toEqual([
			0,
			ROW,
			2 * ROW,
			2 * ROW + LINE,
			3 * ROW + LINE
		]);
	});

	it('finds the row a point is in, and the gap nearest it, across the short row', () => {
		const rows = new Rows(2, LINE);
		for (const v of [0, 1, 2, 3, 4]) {
			expect(Math.floor(rows.at(rows.top(v) + 1))).toBe(v);
			expect(Math.round(rows.at(rows.top(v)))).toBe(v);
		}
		// Halfway down the short row is halfway between the gaps either side of it.
		expect(rows.at(2 * ROW + LINE / 2)).toBe(2.5);
		expect(rows.at(2 * ROW + LINE / 4)).toBe(2.25);
	});

	it('is every row alike without a short one', () => {
		const rows = new Rows(null, LINE);
		expect(rows.top(5)).toBe(5 * ROW);
		expect(rows.at(5 * ROW + ROW / 2)).toBe(5.5);
	});
});
