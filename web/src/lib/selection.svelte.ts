// Which rows of a list are selected, as clicks with Shift and Ctrl or Cmd choose them, the way
// file managers and desktop apps do. It knows rows only by their keys; the list says what order
// they are in when that matters.

import { SvelteSet } from 'svelte/reactivity';

/** The keys a click held down: Shift extends from the anchor, and Ctrl or Cmd toggles. */
export type ClickMods = { shift: boolean; toggle: boolean };

/** The selected rows of one list, and the row a Shift-click extends from. */
export class Selection<K> {
	#keys = new SvelteSet<K>();
	/** The row last clicked without Shift, which a Shift-click extends from. */
	#anchor: K | null = null;

	/** Whether row `k` is selected. */
	has(k: K): boolean {
		return this.#keys.has(k);
	}

	/** How many rows are selected. */
	get size(): number {
		return this.#keys.size;
	}

	/** The selected rows, in the order they were selected. */
	get keys(): K[] {
		return [...this.#keys];
	}

	/**
	 * A click on row `k` of rows in `order`. Shift selects the run from the anchor to `k`, alone or,
	 * with Ctrl or Cmd, beside what was selected; Ctrl or Cmd alone adds or takes away `k`; a plain
	 * click selects `k` alone. A Shift-click with no anchor is a plain one.
	 */
	click(k: K, order: readonly K[], { shift, toggle }: ClickMods): void {
		const run = shift ? this.#run(k, order) : null;
		if (run) {
			if (!toggle) this.#keys.clear();
			for (const key of run) this.#keys.add(key);
		} else if (toggle) {
			if (!this.#keys.delete(k)) this.#keys.add(k);
			this.#anchor = k;
		} else {
			this.only(k);
		}
	}

	/** The rows from the anchor to `k`, if both are in `order`. */
	#run(k: K, order: readonly K[]): K[] | null {
		const from = this.#anchor === null ? -1 : order.indexOf(this.#anchor);
		const to = order.indexOf(k);
		if (from < 0 || to < 0) return null;
		return order.slice(Math.min(from, to), Math.max(from, to) + 1);
	}

	/** Selects row `k` alone. */
	only(k: K): void {
		this.#keys.clear();
		this.#keys.add(k);
		this.#anchor = k;
	}

	/** Selects every row in `order`. */
	all(order: readonly K[]): void {
		for (const k of order) this.#keys.add(k);
	}

	/** Selects nothing. */
	clear(): void {
		this.#keys.clear();
		this.#anchor = null;
	}
}
