import { flushSync } from 'svelte';
import { describe, expect, it } from 'vitest';
import { type ClickMods, Selection } from './selection.svelte';

const order = ['a', 'b', 'c', 'd', 'e'];
const plain: ClickMods = { shift: false, toggle: false };
const shift: ClickMods = { shift: true, toggle: false };

/**
 * The selection after clicking each row of `clicks` in turn, in the list's order: `b` is a plain
 * click on row b, `+b` one with Ctrl or Cmd, `^b` one with Shift, and `^+b` one with both.
 */
function after(clicks: string): string {
	const selection = new Selection<string>();
	for (const click of clicks.split(' ')) {
		const k = click.at(-1)!;
		selection.click(k, order, { shift: click.includes('^'), toggle: click.includes('+') });
	}
	return order.filter((k) => selection.has(k)).join(' ');
}

describe('Selection', () => {
	it.each([
		['a plain click selects one alone', 'b', 'b'],
		['another plain click moves it', 'b d', 'd'],
		['a plain click on a selected row keeps it alone', 'b +d d', 'd'],
		['Ctrl or Cmd adds one', 'b +d', 'b d'],
		['Ctrl or Cmd takes one away', 'b +d +b', 'd'],
		['Shift extends from the anchor, down', 'b ^d', 'b c d'],
		['Shift extends from the anchor, up', 'd ^b', 'b c d'],
		['Shift replaces the run it made', 'c ^e ^a', 'a b c'],
		['Shift with Ctrl keeps the rest', 'a +c ^+e', 'a c d e'],
		['Shift extends from the row last toggled', 'a +d ^e', 'd e'],
		['Shift with no anchor selects one alone', '^c', 'c']
	])('%s', (_, clicks, selected) => {
		expect(after(clicks)).toBe(selected);
	});

	it('selects all, counts, lists in the order selected, and clears', () => {
		const selection = new Selection<string>();
		selection.click('d', order, plain);
		selection.all(order);
		expect(selection.size).toBe(5);
		expect(selection.keys).toEqual(['d', 'a', 'b', 'c', 'e']);
		selection.clear();
		expect(selection.size).toBe(0);
		// Cleared, a Shift-click has nothing to extend from.
		selection.click('c', order, shift);
		expect(selection.keys).toEqual(['c']);
	});

	it('selects one alone with only', () => {
		const selection = new Selection<number>();
		selection.all([0, 1, 2]);
		selection.only(1);
		expect(selection.keys).toEqual([1]);
		selection.click(2, [0, 1, 2], shift);
		expect(selection.keys).toEqual([1, 2]);
	});

	it('sets exactly the rows given, the last one the anchor', () => {
		const selection = new Selection<string>();
		selection.all(order);
		selection.set(['d', 'b']);
		expect(selection.keys).toEqual(['d', 'b']);
		selection.click('a', order, shift);
		expect(selection.keys).toEqual(['a', 'b']);
	});

	it('selects all of thirty thousand rows, each reading it, at once', () => {
		// A set changed key by key would notify every reading row once per key: N² work, seconds here.
		const selection = new Selection<number>();
		const rows = Array.from({ length: 30_000 }, (_, i) => i);
		const stop = $effect.root(() => {
			for (const i of rows) $effect(() => void selection.has(i));
		});
		flushSync();
		const start = performance.now();
		selection.all(rows);
		flushSync();
		selection.click(0, rows, plain);
		selection.click(29_999, rows, shift);
		flushSync();
		selection.clear();
		flushSync();
		stop();
		expect(performance.now() - start).toBeLessThan(500);
	});
});
