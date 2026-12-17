<script lang="ts">
	// One tag type's pill in a collection's filter bar: it opens that type's `FilterPicker`.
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
		onfilter
	}: {
		libraryId: string;
		type: TagType;
		/** The filter as it shows (`shownFilter`). */
		filter: TagFilter;
		onfilter: (filter: TagFilter) => void;
	} = $props();

	let open = $state(false);
	let button = $state<HTMLButtonElement>();

	const label = $derived(tagTypeName(type.key, page.data.tagTypes));
	const count = $derived(knownTags.ofType(libraryId, chosenTags(filter), type.key).length);
</script>

<button
	bind:this={button}
	type="button"
	class="trigger"
	class:active={count > 0}
	aria-expanded={open}
	aria-label="{label}{count ? `, ${count} chosen` : ''}"
	onclick={() => (open = !open)}
>
	{label}
	{#if count}<span class="count">{count}</span>{/if}
	<Icon name="chevron" size={14} />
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

<style>
	.trigger {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		height: 32px;
		padding: 0 var(--space-3);
		border: 1px solid var(--line);
		border-radius: 16px;
		background: var(--content-solid);
		color: var(--text);
		font-size: 13px;
		font-weight: 500;
		cursor: pointer;
	}

	.trigger:hover,
	.trigger[aria-expanded='true'] {
		background: var(--fill-hover);
	}

	.trigger.active {
		border-color: var(--accent);
		color: var(--accent);
	}

	.count {
		min-width: 18px;
		padding: 0 5px;
		border-radius: 9px;
		background: var(--accent);
		color: var(--on-accent);
		font-size: 11px;
		line-height: 18px;
		text-align: center;
	}
</style>
