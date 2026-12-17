<script lang="ts">
	// A table's column heading that sorts: a button that says how its column is sorted, if it is
	// (`requirements/conventions.md` §4.1). Where the heading is an icon, its name is still `label`.
	import type { SortOrder } from '$lib/sorting';
	import Icon, { type IconName } from '../Icon.svelte';

	let {
		label,
		order,
		icon,
		onsort
	}: {
		label: string;
		/** The way the table is sorted by this column, `null` where it is not. */
		order: SortOrder | null;
		/** Shown in place of the label's text. */
		icon?: { name: IconName; size: number };
		onsort: () => void;
	} = $props();
</script>

<button
	type="button"
	class="sort"
	class:active={order}
	aria-label={order ? `${label}, sorted ${order === 'asc' ? 'ascending' : 'descending'}` : label}
	title="Sort by {label.toLowerCase()}"
	onclick={onsort}
>
	{#if icon}<Icon name={icon.name} size={icon.size} />{:else}{label}{/if}
	{#if order}<Icon name={order === 'asc' ? 'up' : 'down'} size={13} />{/if}
</button>

<style>
	.sort {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		min-width: 0;
		padding: 0;
		border: 0;
		border-radius: 4px;
		background: none;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}

	.sort:hover,
	.sort.active {
		color: var(--text);
	}

	.sort:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
</style>
