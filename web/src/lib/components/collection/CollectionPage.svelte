<script lang="ts">
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';
	import { collectionOf } from '$lib/collections/kinds';
	import { type CollectionData, pagedCollection } from '$lib/collections/load';
	import { chooseSort, showCollectionSorted } from '$lib/collections/sort';
	import { isFiltered, shownFilter, showFiltered } from '$lib/filters';
	import { plural } from '$lib/format';
	import { prefs } from '$lib/prefs.svelte';
	import CollectionView from '../CollectionView.svelte';
	import PageHeader from '../PageHeader.svelte';
	import ViewToggle from '../ViewToggle.svelte';
	import FilterBar from './FilterBar.svelte';
	import SortMenu from './SortMenu.svelte';
	import Toolbar from './Toolbar.svelte';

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

	const empty = $derived(isFiltered(filter) ? `No ${noun[1]} match those tags.` : spec.empty);

	$effect(() => spec.noted?.(items.items));
</script>

<svelte:head><title>{heading} · Jewelcase</title></svelte:head>

<PageHeader title={heading} subtitle={plural(total, noun[0], noun[1])} {actions} />
<Toolbar>
	<SortMenu
		options={spec.sorts}
		sort={data.sort}
		onchoose={(key) => showCollectionSorted(chooseSort(spec, data.sort, key), spec)}
	/>
	{#if spec.filters}
		<FilterBar libraryId={data.lib} {filter} onfilter={showFiltered} />
	{/if}
	<span class="view"><ViewToggle kind={data.kind} /></span>
</Toolbar>
<CollectionView
	cards={shown.map(spec.card)}
	view={prefs.viewOf(data.kind)}
	sentinel={items.sentinel}
	{empty}
/>

<style>
	.view {
		margin-left: auto;
	}
</style>
