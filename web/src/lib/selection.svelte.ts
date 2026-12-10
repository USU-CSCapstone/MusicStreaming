// Which rows of a list are selected, as clicks with Shift and Ctrl or Cmd choose them, the way
// file managers and desktop apps do. It knows rows only by their keys; the list says what order
// they are in when that matters.
//
// Every change is one write of a new set: each row reads `has`, so a set changed key by key would
// wake every row once per key, and selecting all of thousands of rows would take seconds.

/** The keys a click held down: Shift extends from the anchor, and Ctrl or Cmd toggles. */
export type ClickMods = { shift: boolean; toggle: boolean };

/** The selected rows of one list, and the row a Shift-click extends from. */
export class Selection<K> {
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- replaced whole, never changed in place
	#keys: ReadonlySet<K> = $state.raw(new Set<K>());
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
			this.#write(toggle ? [...this.#keys, ...run] : run);
		} else if (toggle) {
			this.#write(this.#keys.has(k) ? this.keys.filter((key) => key !== k) : [...this.#keys, k]);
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

	/** Replaces the selection in one write: a row reading `has` wakes once, not once per key. */
	#write(keys: Iterable<K>): void {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- replaced whole, never changed in place
		this.#keys = new Set(keys);
	}

	/** Selects row `k` alone. */
	only(k: K): void {
		this.#write([k]);
		this.#anchor = k;
	}

	/** Selects exactly `keys`, as Ctrl or Cmd clicks on each in turn would: the last is the anchor. */
	set(keys: readonly K[]): void {
		this.#write(keys);
		this.#anchor = keys.at(-1) ?? null;
	}

	/** Selects every row in `order`. */
	all(order: readonly K[]): void {
		this.#write([...this.#keys, ...order]);
	}

	/** Selects nothing. */
	clear(): void {
		this.#write([]);
		this.#anchor = null;
	}
}
