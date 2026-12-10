<script lang="ts">
	// The sorts of a list one button away (`requirements/conventions.md` §4.1), in a menu under the
	// button or a sheet on a phone: a collection's, and a song list's too narrow for its headings.
	import type { SortOption } from '$lib/collections/kinds';
	import type { SortOrder } from '$lib/sorting';
	import Icon from '../Icon.svelte';
	import Menu from '../menu/Menu.svelte';
	import MenuItem from '../menu/MenuItem.svelte';
	import Popover from '../menu/Popover.svelte';

	let {
		options,
		sort,
		onchoose
	}: {
		options: readonly SortOption[];
		/** The sort the list is in, `null` for its own order. */
		sort: { key: string; order: SortOrder } | null;
		/** An option chosen; what that does to the sort is the list's to say. */
		onchoose: (key: string) => void;
	} = $props();

	let open = $state(false);
	let button = $state<HTMLButtonElement>();

	const said = (order: SortOrder) => (order === 'asc' ? 'ascending' : 'descending');
	const current = $derived(options.find((option) => option.key === sort?.key));

	function choose(key: string) {
		onchoose(key);
		open = false;
	}
</script>

<button
	bind:this={button}
	type="button"
	class="trigger"
	aria-haspopup="menu"
	aria-expanded={open}
	aria-label={sort && current
		? `Sort, by ${current.label.toLowerCase()} ${said(sort.order)}`
		: 'Sort'}
	onclick={() => (open = !open)}
>
	{#if sort && current}
		{current.label}
		<Icon name={sort.order === 'asc' ? 'up' : 'down'} size={14} />
	{:else}
		Sort
	{/if}
</button>

{#if open && button}
	<Popover anchor={button} label="Sort by" onclose={() => (open = false)}>
		{#snippet header()}<span aria-hidden="true">Sort by</span>{/snippet}
		<Menu label="Sort by">
			{#each options as option (option.key)}
				{@const order = sort?.key === option.key ? sort.order : null}
				<MenuItem kind="radio" checked={order !== null} onselect={() => choose(option.key)}>
					<span class="label">{option.label}</span>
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

	.label {
		flex: 1;
	}

	.order {
		font-size: 12px;
		font-weight: 400;
	}
</style>
