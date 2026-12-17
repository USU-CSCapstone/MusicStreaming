<script lang="ts">
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';
	import { collectionOf, collectionRows, columnSorts } from '$lib/collections/kinds';
	import { type CollectionData, pagedCollection } from '$lib/collections/load';
	import { chooseSort, showCollectionSorted } from '$lib/collections/sort';
	import { lockedColumns, withTagColumns } from '$lib/columns';
	import { filteredTypes, TableColumns } from '$lib/columns.svelte';
	import { chosenTags, isFiltered, shownFilter, showFiltered, UNFILTERED } from '$lib/filters';
	import { plural } from '$lib/format';
	import { knownTags } from '$lib/known-tags.svelte';
	import { prefs } from '$lib/prefs.svelte';
	import CollectionView from '../CollectionView.svelte';
	import PageHeader from '../PageHeader.svelte';
	import ViewToggle from '../ViewToggle.svelte';
	import CollectionTable from './CollectionTable.svelte';
	import SortFilterMenu from './SortFilterMenu.svelte';
	import SortMenu from './SortMenu.svelte';

	/** One collection of albums, artists, playlists or tags: its header, toolbar, and cards or list. */
	let {
		data,
		title,
		actions
	}: {
		data: CollectionData;
		/** The page's heading, where it is not the kind's own name for more than one. */
		title?: string;
		/** The page's own buttons, in its header. */
		actions?: Snippet;
	} = $props();

	const spec = $derived(collectionOf(data.kind));
	const filter = $derived(shownFilter(data.filter));
	const items = $derived(pagedCollection(data));
	const noun = $derived(spec.noun(data.query, page.data.tagTypes ?? []));
	const heading = $derived(title ?? noun[1].charAt(0).toUpperCase() + noun[1].slice(1));
	const shown = $derived(spec.shown ? spec.shown(items.items) : items.items);
	// What is left out for now is no longer counted.
	const total = $derived(items.total - (items.items.length - shown.length));
	const rowOf = $derived(collectionRows(spec));
	const rows = $derived(shown.map(rowOf));

	const tagTypes = $derived(page.data.tagTypes ?? []);
	const tagged = $derived(spec.tags !== undefined);
	// The name's sort always shows; the others are the columns, and for kinds whose items carry
	// tags, so is each tag type.
	const extras = $derived(columnSorts(spec));
	const tableColumns = new TableColumns({
		list: () => `collection:${data.kind}`,
		options: () =>
			withTagColumns(
				extras.map((option) => ({ id: option.key, label: option.label })),
				tagged ? tagTypes : []
			),
		defaults: () => extras.map((option) => option.key),
		// The sorted column, and each tag type filtered, stay shown.
		locks: () =>
			lockedColumns(tagged ? filteredTypes(data.lib, filter, tagTypes) : [], data.sort.key)
	});
	const sortBy = (key: string) => showCollectionSorted(chooseSort(spec, data.sort, key), spec);
	const sorts = $derived({ options: spec.sorts, sort: data.sort, onchoose: sortBy });
	const view = $derived(prefs.viewOf(data.kind));

	const empty = $derived(isFiltered(filter) ? `No ${noun[1]} match those tags.` : spec.empty);

	const clear = () => showFiltered({ ...UNFILTERED });

	// The filter's tags, read once here for every control that shows them, and named by the items
	// it left where a read fails.
	$effect(() => {
		if (!spec.filters) return;
		const chosen = chosenTags(filter);
		knownTags.load(data.lib, chosen);
		if (spec.tags) knownTags.noteCarried(data.lib, chosen, shown.map(spec.tags));
	});
	$effect(() => spec.noted?.(items.items));
</script>

<svelte:head><title>{heading} · Jewelcase</title></svelte:head>

<PageHeader title={heading} subtitle={plural(total, noun[0], noun[1])} {actions} />
<!-- The list's own width decides where its sorts and filters are: in its table where it is wide,
     and else behind one button. -->
<div class="collection">
	<div class="toolbar" role="toolbar" aria-label="Sort and filter">
		{#if view === 'grid'}
			<SortMenu options={spec.sorts} sort={data.sort} onchoose={sortBy} />
		{:else}
			<span class="narrow">
				<SortFilterMenu
					libraryId={data.lib}
					{sorts}
					filter={spec.filters ? filter : undefined}
					onfilter={spec.filters ? showFiltered : undefined}
				/>
			</span>
		{/if}
		<!-- Cards have no headings to filter in, nor has a table whose items carry no tags. -->
		{#if spec.filters && (view === 'grid' || !tagged)}
			<span class:wide={view === 'list'}>
				<SortFilterMenu libraryId={data.lib} {filter} onfilter={showFiltered} />
			</span>
		{/if}
		<span class="view"><ViewToggle kind={data.kind} /></span>
	</div>
	{#if view === 'grid'}
		<CollectionView
			cards={rows.map((row) => row.card)}
			{view}
			sentinel={items.sentinel}
			{empty}
			onclear={isFiltered(filter) ? clear : undefined}
		/>
	{:else}
		<CollectionTable
			{rows}
			columns={tableColumns}
			name={spec.sorts[0]}
			sort={data.sort}
			onsort={sortBy}
			libraryId={data.lib}
			{filter}
			onfilter={spec.filters ? showFiltered : undefined}
			sentinel={items.sentinel}
			{empty}
			onclear={isFiltered(filter) ? clear : undefined}
		/>
	{/if}
</div>

<style>
	.collection {
		container: collection / inline-size;
	}

	.toolbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2) var(--space-3);
		margin-bottom: var(--space-5);
	}

	.view {
		margin-left: auto;
	}

	.wide {
		display: none;
	}

	@container collection (min-width: 600px) {
		.narrow {
			display: none;
		}

		.wide {
			display: contents;
		}
	}
</style>
