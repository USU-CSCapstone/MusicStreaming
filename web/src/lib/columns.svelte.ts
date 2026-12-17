// Which columns a table shows: the ones its device kept as chosen, or its defaults until the user
// chooses, and those that stay shown whatever was chosen.

import type { TagType } from './api/types';
import { type ColumnId, type ColumnOption, shownColumns } from './columns';
import { type TagFilter, chosenTags } from './filters';
import { knownTags } from './known-tags.svelte';
import { type ColumnsKey, prefs } from './prefs.svelte';

/** The keys of those of `tagTypes` that `filter` has tags of, as far as the tags are known. */
export function filteredTypes(
	libraryId: string,
	filter: TagFilter | undefined,
	tagTypes: readonly TagType[]
): string[] {
	const chosen = filter ? chosenTags(filter) : [];
	return tagTypes
		.filter((type) => knownTags.ofType(libraryId, chosen, type.key).length > 0)
		.map((type) => type.key);
}

/** What a table's columns depend on, read as they change. */
export type ColumnSource = {
	/** The kind of table, whose choice the device keeps. */
	list: () => ColumnsKey;
	/** Every column it can show. */
	options: () => readonly ColumnOption[];
	/** The columns it shows until the user chooses. */
	defaults: () => readonly ColumnId[];
	/** The columns that stay shown whatever was chosen, each with why (`lockedColumns`). */
	locks: () => ReadonlyMap<ColumnId, string>;
};

export class TableColumns {
	readonly #source: ColumnSource;
	/** What the user chose, which never holds a column shown only because it is locked. */
	readonly #chosen: readonly ColumnId[];
	/** The column whose heading's filter is open, which stays shown until it closes. */
	#held = $state<ColumnId | null>(null);
	/** The columns showing: those chosen, those that must, and the one held. */
	readonly shown: ColumnOption[];

	constructor(source: ColumnSource) {
		this.#source = source;
		this.#chosen = $derived(prefs.columnsOf(source.list()) ?? source.defaults());
		this.shown = $derived.by(() => {
			const locks = source.locks();
			return shownColumns(source.options(), this.#chosen, {
				has: (id) => locks.has(id) || id === this.#held
			});
		});
	}

	/** Every column the table can show. */
	get options(): readonly ColumnOption[] {
		return this.#source.options();
	}

	get shownIds(): ColumnId[] {
		return this.shown.map((o) => o.id);
	}

	/** Why each column that must stay shown does. */
	get locked(): ReadonlyMap<ColumnId, string> {
		return this.#source.locks();
	}

	/**
	 * Shows column `id` if it is not chosen, and otherwise hides it, and keeps that. A chosen
	 * column with no option now, such as a tag type not read on this load, stays chosen.
	 */
	toggle(id: ColumnId) {
		const chosen = this.#chosen;
		const next = chosen.includes(id) ? chosen.filter((c) => c !== id) : [...chosen, id];
		prefs.setColumns(this.#source.list(), next);
	}

	/**
	 * Keeps column `id` shown while its heading's filter is open, so unchoosing the last tag that
	 * locked it leaves the filter open; gives what lets it go.
	 */
	hold(id: ColumnId): () => void {
		this.#held = id;
		return () => {
			if (this.#held === id) this.#held = null;
		};
	}
}
