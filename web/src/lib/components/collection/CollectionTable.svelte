<script lang="ts">
	// A collection's list as a table (`requirements/conventions.md` §4.1): headings that sort, one
	// for each column shown, a chooser of the columns at the header's end, and each row's own
	// content laid out in them. A list too narrow for the columns keeps the plain rows, and its sorts
	// and filters are the page's one button.
	import type { TagType } from '$lib/api/types';
	import type { Card } from '$lib/cards';
	import type { SortOption } from '$lib/collections/kinds';
	import { collectionGrid, columnTagType } from '$lib/columns';
	import type { TableColumns } from '$lib/columns.svelte';
	import type { TagFilter } from '$lib/filters';
	import type { SortOrder } from '$lib/sorting';
	import CardRow from './CardRow.svelte';
	import EmptyNote from './EmptyNote.svelte';
	import ColumnChooser from './ColumnChooser.svelte';
	import SortHeading from './SortHeading.svelte';
	import TagColumnHeading from './TagColumnHeading.svelte';

	let {
		cards,
		columns,
		sorts,
		sort,
		onsort,
		libraryId,
		tagTypes,
		filter,
		onfilter,
		sentinel,
		empty,
		onclear
	}: {
		cards: Card[];
		columns: TableColumns;
		/** The sorts the headings offer; the first is the name's, which always shows. */
		sorts: readonly SortOption[];
		/** The sort the list is in. */
		sort: { key: string; order: SortOrder };
		/** A heading chosen; what that does to the sort is the list's to say. */
		onsort: (key: string) => void;
		libraryId: string;
		tagTypes: readonly TagType[];
		/** The filter as it shows (`shownFilter`); where items carry tags, a tag column's heading filters by them. */
		filter?: TagFilter;
		onfilter?: (filter: TagFilter) => void;
		/** Attached after the last row, to load more as it comes into view. */
		sentinel?: (el: Element) => () => void;
		empty: string;
		/** Where a filter leaves nothing, what clears it. */
		onclear?: () => void;
	} = $props();

	const name = $derived(sorts[0]);
	const sortOf = (key: string) => sorts.find((option) => option.key === key);
	const orderOf = (key: string) => (sort.key === key ? sort.order : null);
</script>

<div class="table" style:--cols={collectionGrid(columns.shown)}>
	<div class="head" role="group" aria-label="Columns">
		<span class="heading name">
			<SortHeading label={name.label} order={orderOf(name.key)} onsort={() => onsort(name.key)} />
		</span>
		{#each columns.shown as column (column.id)}
			{@const type = tagTypes.find((t) => t.key === columnTagType(column.id))}
			<span class="heading">
				{#if type}
					<TagColumnHeading {libraryId} {type} {filter} {onfilter} />
				{:else if sortOf(column.id)}
					<SortHeading
						label={column.label}
						order={orderOf(column.id)}
						onsort={() => onsort(column.id)}
					/>
				{/if}
			</span>
		{/each}
		<span class="chooser">
			<ColumnChooser
				options={columns.options}
				shown={columns.shownIds}
				locked={columns.locked}
				ontoggle={(id) => columns.toggle(id)}
			/>
		</span>
	</div>
	{#if cards.length === 0}
		<EmptyNote text={empty} {onclear} />
	{:else}
		<ul>
			{#each cards as card (card.id)}
				<CardRow {card} columns={columns.shown} />
			{/each}
		</ul>
	{/if}
	{#if sentinel}
		<div {@attach sentinel} aria-hidden="true"></div>
	{/if}
</div>

<style>
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}

	.head {
		display: none;
	}

	/* Over the list's own width, not the window's, which the sidebar and the padding share. */
	@container collection (min-width: 600px) {
		.head {
			position: relative;
			display: grid;
			grid-template-columns: var(--cols);
			gap: var(--space-3);
			align-items: center;
			margin-bottom: var(--space-2);
			padding: var(--space-2) calc(76px + var(--space-2) + var(--space-3)) var(--space-2)
				var(--space-2);
			border-bottom: 1px solid var(--line);
			font-size: 13px;
			color: var(--muted);
		}

		.heading {
			display: flex;
			min-width: 0;
		}

		/* Over the artwork's column and the one after it. */
		.heading.name {
			grid-column: 2;
		}

		.chooser {
			position: absolute;
			right: var(--space-2);
			display: grid;
			width: 76px;
			place-items: center;
		}
	}
</style>
