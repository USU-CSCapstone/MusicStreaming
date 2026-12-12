<script lang="ts">
	// The sorts of a list too narrow for its column headings, one button away
	// (`requirements/conventions.md` §4.1), in a menu under the button or a sheet on a phone.
	import type { SortField, SortOrder, TrackSort } from '$lib/sorting';
	import Icon from './Icon.svelte';
	import Menu from './menu/Menu.svelte';
	import MenuItem from './menu/MenuItem.svelte';
	import Popover from './menu/Popover.svelte';

	let {
		fields,
		labels,
		sort,
		onchoose
	}: {
		fields: readonly SortField[];
		labels: Record<SortField, string>;
		sort: TrackSort;
		/** A field chosen, which steps its sort as a click on its heading does. */
		onchoose: (field: SortField) => void;
	} = $props();

	let open = $state(false);
	let button = $state<HTMLButtonElement>();

	const said = (order: SortOrder) => (order === 'asc' ? 'ascending' : 'descending');

	function choose(field: SortField) {
		onchoose(field);
		open = false;
	}
</script>

<button
	bind:this={button}
	type="button"
	class="trigger"
	aria-haspopup="menu"
	aria-expanded={open}
	aria-label={sort ? `Sort, by ${labels[sort.field].toLowerCase()} ${said(sort.order)}` : 'Sort'}
	onclick={() => (open = !open)}
>
	{#if sort}
		{labels[sort.field]}
		<Icon name={sort.order === 'asc' ? 'up' : 'down'} size={14} />
	{:else}
		Sort
	{/if}
</button>

{#if open && button}
	<Popover anchor={button} label="Sort by" onclose={() => (open = false)}>
		{#snippet header()}<span aria-hidden="true">Sort by</span>{/snippet}
		<Menu label="Sort by">
			{#each fields as field (field)}
				{@const order = sort?.field === field ? sort.order : null}
				<MenuItem kind="radio" checked={order !== null} onselect={() => choose(field)}>
					<span class="label">{labels[field]}</span>
					{#if order}
						<span class="order muted">{order === 'asc' ? 'Ascending' : 'Descending'}</span>
						<Icon name={order === 'asc' ? 'up' : 'down'} size={14} />
					{/if}
				</MenuItem>
			{/each}
		</Menu>
	</Popover>
{/if}

<style>
	.trigger {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		height: 32px;
		padding: 0 var(--space-3);
		border: 1px solid var(--border);
		border-radius: 16px;
		background: var(--surface);
		color: var(--text);
		font-size: 13px;
		font-weight: 500;
		cursor: pointer;
	}

	.trigger:hover,
	.trigger[aria-expanded='true'] {
		background: var(--surface-hover);
	}

	.label {
		flex: 1;
	}

	.order {
		font-size: 12px;
		font-weight: 400;
	}
</style>
