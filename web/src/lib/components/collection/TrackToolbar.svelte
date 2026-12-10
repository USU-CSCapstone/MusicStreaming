<script lang="ts" module>
	import type { SortOption } from '$lib/collections/kinds';
	import { FIELD_LABELS, type SortField, type TrackSort } from '$lib/sorting';

	/** `fields` as a sort menu lists them: a choice steps its field, so each starts ascending. */
	export function sortOptions(fields: readonly SortField[]): SortOption[] {
		return fields.map((field) => ({ key: field, label: FIELD_LABELS[field], first: 'asc' }));
	}

	/** `sort` as a sort menu marks it. */
	export const sortKeyed = (sort: TrackSort) => sort && { key: sort.field, order: sort.order };
</script>

<script lang="ts">
	// A song list's sort and tag filters above it (`requirements/conventions.md` §4.1,
	// `requirements/tags.md` §7). Choosing a field steps it as a column's heading does: ascending,
	// descending, then the list's own order, unlike a collection's sort, which flips.
	import type { Snippet } from 'svelte';
	import { type TagFilter, shownFilter } from '$lib/filters';
	import { nextSort, sortSaid } from '$lib/sorting';
	import FilterBar from './FilterBar.svelte';
	import SortMenu from './SortMenu.svelte';
	import Toolbar from './Toolbar.svelte';

	let {
		libraryId,
		fields,
		sort,
		onsort,
		filter,
		onfilter,
		children
	}: {
		libraryId: string;
		/** What the list sorts by, in its columns' order. */
		fields: readonly SortField[];
		sort: TrackSort;
		onsort: (sort: TrackSort) => void;
		/** The tag filter the list is narrowed by; without it and `onfilter`, there are no filters. */
		filter?: TagFilter;
		onfilter?: (filter: TagFilter) => void;
		/** The page's own buttons, at the toolbar's end. */
		children?: Snippet;
	} = $props();

	// One chosen shows before its load finishes.
	const shown = $derived(filter && shownFilter(filter));
	/** What the last choice did, for screen readers. */
	let said = $state('');

	function choose(key: string) {
		const next = nextSort(sort, key as SortField);
		onsort(next);
		said = sortSaid(next);
	}
</script>

<!-- Stays in view as the list scrolls, so changing the sort or a filter never means going back to
     the top (`requirements/conventions.md` §4.1). -->
<div class="sticky">
	<Toolbar>
		<SortMenu options={sortOptions(fields)} sort={sortKeyed(sort)} onchoose={choose} />
		{#if shown && onfilter}
			<FilterBar {libraryId} filter={shown} {onfilter} />
		{/if}
		{#if children}<span class="own">{@render children()}</span>{/if}
	</Toolbar>
	<span class="visually-hidden" aria-live="polite">{said}</span>
</div>

<style>
	.sticky {
		position: sticky;
		/* Flush with the top of what scrolls, as `TrackList`'s header is. */
		top: calc(-1 * var(--page-top, 0px));
		z-index: 3;
		margin-bottom: var(--space-3);
		padding-block: var(--space-2);
		background: var(--material-sticky);
		backdrop-filter: var(--sticky-filter);
	}

	/* The bar's own gap below it is this wrapper's, so the background does not reach into it. */
	.sticky > :global(.toolbar) {
		margin-bottom: 0;
	}

	.own {
		display: flex;
		gap: var(--space-2);
		margin-left: auto;
	}
</style>
