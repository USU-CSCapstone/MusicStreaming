<script lang="ts">
	// The heading of a table's column of one tag type's tags. The server has no sort by tags, so it
	// is no sort: it carries a button that opens the type's tags to filter by, and while tags of the
	// type are chosen it shows the button in the accent with how many (`requirements/tags.md` §7).
	// The list that owns the filter loads its chosen tags; this only reads them.
	import { untrack } from 'svelte';
	import { page } from '$app/state';
	import type { TagType } from '$lib/api/types';
	import { type TagFilter, chosenTags } from '$lib/filters';
	import { knownTags } from '$lib/known-tags.svelte';
	import { tagTypeName } from '$lib/tags';
	import Icon from '../Icon.svelte';
	import FilterPicker from './FilterPicker.svelte';

	let {
		libraryId,
		type,
		filter,
		onfilter,
		onopen
	}: {
		libraryId: string;
		type: TagType;
		/** The filter as it shows (`shownFilter`); without it and `onfilter`, the heading only labels. */
		filter?: TagFilter;
		onfilter?: (filter: TagFilter) => void;
		/** Called as its filter opens; what it gives back is called as the filter closes. */
		onopen?: () => () => void;
	} = $props();

	let open = $state(false);
	let button = $state<HTMLButtonElement>();

	const label = $derived(tagTypeName(type.key, page.data.tagTypes));
	const chosen = $derived(filter ? chosenTags(filter) : []);
	const count = $derived(knownTags.ofType(libraryId, chosen, type.key).length);

	// Told once per opening, not again as the table gives a new `onopen`.
	$effect(() => {
		if (open) return untrack(() => onopen?.());
	});
</script>

<span class="name" class:active={count > 0}>{label}</span>
{#if filter && onfilter}
	<button
		bind:this={button}
		type="button"
		class="filter"
		class:active={count > 0}
		aria-haspopup="dialog"
		aria-expanded={open}
		aria-label="Filter by {label.toLowerCase()}{count ? `, ${count} chosen` : ''}"
		title="Filter by {label.toLowerCase()}"
		onclick={() => (open = !open)}
	>
		<Icon name="filter" size={13} />
		{#if count}<span class="count">{count}</span>{/if}
	</button>
	{#if open && button}
		<FilterPicker
			anchor={button}
			onclose={() => (open = false)}
			{libraryId}
			{type}
			{filter}
			{onfilter}
		/>
	{/if}
{/if}

<style>
	.name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.name.active {
		color: var(--accent);
	}

	.filter {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		margin-left: var(--space-1);
		padding: 2px var(--space-1);
		border: 0;
		border-radius: 10px;
		background: none;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}

	.filter:hover,
	.filter[aria-expanded='true'] {
		background: var(--fill-hover);
		color: var(--text);
	}

	.filter.active {
		background: var(--accent);
		color: var(--on-accent);
	}

	.filter:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
</style>
