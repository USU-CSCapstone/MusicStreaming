<script lang="ts">
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';
	import { collectionOf } from '$lib/collections/kinds';
	import { type CollectionData, pagedCollection } from '$lib/collections/load';
	import { plural } from '$lib/format';
	import CollectionView from '../CollectionView.svelte';
	import PageHeader from '../PageHeader.svelte';

	/** One collection of albums, artists, playlists or tags: its header and its cards or list. */
	let {
		data,
		title,
		actions
	}: {
		data: CollectionData;
		/** The page's heading, where it is not the kind's own name for more than one. */
		title?: string;
		/** The page's own buttons, before the view toggle. */
		actions?: Snippet;
	} = $props();

	const spec = $derived(collectionOf(data.kind));
	const items = $derived(pagedCollection(data));
	const noun = $derived(spec.noun(data.query, page.data.tagTypes ?? []));
	const heading = $derived(title ?? noun[1].charAt(0).toUpperCase() + noun[1].slice(1));
	const shown = $derived(spec.shown ? spec.shown(items.items) : items.items);
	// What is left out for now is no longer counted.
	const total = $derived(items.total - (items.items.length - shown.length));

	$effect(() => spec.noted?.(items.items));
</script>

<svelte:head><title>{heading} · Jewelcase</title></svelte:head>

<PageHeader title={heading} subtitle={plural(total, noun[0], noun[1])} toggle {actions} />
<CollectionView cards={shown.map(spec.card)} sentinel={items.sentinel} empty={spec.empty} />
