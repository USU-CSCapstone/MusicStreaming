<script lang="ts">
	// A collection's list as a table (`requirements/conventions.md` §4.1): headings that sort, one
	// for each column shown, a chooser of the columns at the header's end, and each row's own
	// content laid out in them. A list too narrow for the columns keeps the plain rows, and its sorts
	// and filters are the page's one button.
	import type { CollectionRow, SortOption } from '$lib/collections/kinds';
	import { collectionGrid } from '$lib/columns';
	import type { TableColumns } from '$lib/columns.svelte';
	import type { TagFilter } from '$lib/filters';
	import type { SortOrder } from '$lib/sorting';
	import CardRow from './CardRow.svelte';
	import EmptyNote from './EmptyNote.svelte';
	import ColumnChooser from './ColumnChooser.svelte';
	import SortHeading from './SortHeading.svelte';
	import TagColumnHeading from './TagColumnHeading.svelte';

	let {
		rows,
		columns,
		name,
		sort,
		onsort,
		libraryId,
		filter,
		onfilter,
		sentinel,
		empty,
		onclear
	}: {
		rows: CollectionRow[];
		columns: TableColumns;
		/** The name's sort, whose heading always shows; each other column's heading sorts by it. */
		name: SortOption;
		/** The sort the list is in. */
		sort: { key: string; order: SortOrder };
		/** A heading chosen; what that does to the sort is the list's to say. */
		onsort: (key: string) => void;
		libraryId: string;
		/** The filter as it shows (`shownFilter`); where items carry tags, a tag column's heading filters by them. */
		filter?: TagFilter;
		onfilter?: (filter: TagFilter) => void;
		/** Attached after the last row, to load more as it comes into view. */
		sentinel?: (el: Element) => () => void;
		empty: string;
		/** Where a filter leaves nothing, what clears it. */
		onclear?: () => void;
	} = $props();

	const shownIds = $derived(columns.shownIds);
	const orderOf = (key: string) => (sort.key === key ? sort.order : null);
</script>

<div class="table" style:--cols={collectionGrid(columns.shown)}>
	<div class="head" role="group" aria-label="Columns">
		<span class="heading name">
			<SortHeading label={name.label} order={orderOf(name.key)} onsort={() => onsort(name.key)} />
		</span>
		{#each columns.shown as column (column.id)}
			<span class="heading">
				{#if column.tagType}
					<TagColumnHeading
						{libraryId}
						type={column.tagType}
						{filter}
						{onfilter}
						onopen={() => columns.hold(column.id)}
					/>
				{:else}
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
	{#if rows.length === 0}
		<EmptyNote text={empty} {onclear} />
	{:else}
		<ul>
			{#each rows as row (row.card.id)}
				<CardRow card={row.card} cells={shownIds.map(row.cell)} beside={row.beside(shownIds)} />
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
			padding: var(--space-2) calc(var(--card-row-end) + var(--space-2) + var(--space-3))
				var(--space-2) var(--space-2);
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
			width: var(--card-row-end);
			place-items: center;
		}
	}
</style>
