<script lang="ts">
	// A list's sorts and tag filters behind one button, for a list too narrow for its column
	// headings, or one whose filters its columns cannot hold (`requirements/conventions.md` §4.1): a
	// menu under the button, or on a phone a sheet, of the sorts and each tag type, which opens that
	// type's filter. Without sorts it is the filters' alone, and without filters the sorts'. The list
	// that owns the filter loads its chosen tags; this only reads them.
	import { page } from '$app/state';
	import type { TagType } from '$lib/api/types';
	import type { SortOption } from '$lib/collections/kinds';
	import { type TagFilter, chosenTags, UNFILTERED } from '$lib/filters';
	import { knownTags } from '$lib/known-tags.svelte';
	import type { SortOrder } from '$lib/sorting';
	import { tagTypeName } from '$lib/tags';
	import Icon from '../Icon.svelte';
	import Menu from '../menu/Menu.svelte';
	import MenuItem from '../menu/MenuItem.svelte';
	import Popover from '../menu/Popover.svelte';
	import FilterPicker from './FilterPicker.svelte';
	import SortItems from './SortItems.svelte';

	let {
		libraryId,
		sorts,
		filter,
		onfilter
	}: {
		libraryId: string;
		/**
		 * The sorts to offer, the sort the list is in (`null` for its own order), and what a choice
		 * does, which is the list's to say; none where the list has its own control for them.
		 */
		sorts?: {
			options: readonly SortOption[];
			sort: { key: string; order: SortOrder } | null;
			onchoose: (key: string) => void;
		};
		/** The filter as it shows (`shownFilter`); without it and `onfilter`, there are no filters. */
		filter?: TagFilter;
		onfilter?: (filter: TagFilter) => void;
	} = $props();

	let open = $state(false);
	/** The tag type whose filter is open, from the menu's choice of it. */
	let picking = $state<TagType | null>(null);
	let button = $state<HTMLButtonElement>();

	const types = $derived(filter && onfilter ? (page.data.tagTypes ?? []) : []);
	// Named for what it holds.
	const name = $derived(!sorts ? 'Filter' : types.length ? 'Sort and filter' : 'Sort');
	const chosen = $derived(filter ? chosenTags(filter) : []);

	const countOf = (type: TagType) => knownTags.ofType(libraryId, chosen, type.key).length;

	function sorted(key: string) {
		sorts?.onchoose(key);
		open = false;
	}

	function filterBy(type: TagType) {
		open = false;
		picking = type;
	}
</script>

<button
	bind:this={button}
	type="button"
	class="trigger"
	aria-haspopup="menu"
	class:active={chosen.length > 0}
	aria-expanded={open}
	aria-label={chosen.length ? `${name}, filtered` : name}
	title={name}
	onclick={() => (open = !open)}
>
	<Icon name={name === 'Sort' ? 'sort' : 'filter'} size={18} />
</button>

{#if open && button}
	<Popover anchor={button} label={name} onclose={() => (open = false)}>
		{#snippet header()}<span aria-hidden="true">{name}</span>{/snippet}
		<Menu label={name}>
			{#if sorts}<SortItems options={sorts.options} sort={sorts.sort} onchoose={sorted} />{/if}
			{#if sorts && types.length}<hr class="rule" />{/if}
			{#each types as type (type.key)}
				{@const count = countOf(type)}
				<MenuItem icon="filter" onselect={() => filterBy(type)}>
					{tagTypeName(type.key, page.data.tagTypes)}
					{#if count}<span class="count muted">{count} chosen</span>{/if}
				</MenuItem>
			{/each}
			{#if chosen.length && onfilter}
				<hr class="rule" />
				<MenuItem
					onselect={() => {
						open = false;
						onfilter({ ...UNFILTERED });
					}}
				>
					Clear filters
				</MenuItem>
			{/if}
		</Menu>
	</Popover>
{/if}

{#if picking && button && filter && onfilter}
	<FilterPicker
		anchor={button}
		onclose={() => (picking = null)}
		{libraryId}
		type={picking}
		{filter}
		{onfilter}
	/>
{/if}

<style>
	.trigger {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 32px;
		height: 32px;
		padding: 0;
		border: 0;
		border-radius: 50%;
		background: none;
		color: var(--muted);
		cursor: pointer;
	}

	.trigger:hover,
	.trigger[aria-expanded='true'] {
		background: var(--fill-hover);
		color: var(--text);
	}

	.trigger.active {
		color: var(--accent);
	}

	.rule {
		margin: var(--space-1) 0;
		border: 0;
		border-top: 1px solid var(--line);
	}

	.count {
		margin-left: auto;
		font-size: 12px;
	}
</style>
