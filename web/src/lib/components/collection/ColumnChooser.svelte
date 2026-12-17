<script lang="ts">
	// The button at the end of a table's header that chooses its columns: a menu under it, or on a
	// phone a sheet, of every column the table can show, each checked while shown. The menu stays
	// open for the next choice. A column that must stay shown says why and cannot be unchecked.
	import type { ColumnId, ColumnOption } from '$lib/columns';
	import Icon from '../Icon.svelte';
	import Menu from '../menu/Menu.svelte';
	import MenuItem from '../menu/MenuItem.svelte';
	import Popover from '../menu/Popover.svelte';

	let {
		options,
		shown,
		locked,
		onchange
	}: {
		options: readonly ColumnOption[];
		/** The columns showing: those chosen, and those that must. */
		shown: readonly ColumnId[];
		/** Why a column that must stay shown does, such as that a filter is on it. */
		locked: ReadonlyMap<ColumnId, string>;
		/** The columns now chosen, in the options' order. */
		onchange: (columns: ColumnId[]) => void;
	} = $props();

	let open = $state(false);
	let button = $state<HTMLButtonElement>();

	function toggle(id: ColumnId) {
		const on = shown.includes(id);
		onchange(
			options.flatMap((o) =>
				o.id === id ? (on ? [] : [o.id]) : shown.includes(o.id) ? [o.id] : []
			)
		);
	}
</script>

<button
	bind:this={button}
	type="button"
	class="trigger"
	aria-haspopup="menu"
	aria-expanded={open}
	aria-label="Columns"
	title="Columns"
	onclick={() => (open = !open)}
>
	<Icon name="columns" size={16} />
</button>

{#if open && button}
	<Popover anchor={button} label="Columns" onclose={() => (open = false)}>
		{#snippet header()}<span aria-hidden="true">Columns</span>{/snippet}
		<Menu label="Columns">
			{#each options as option (option.id)}
				<MenuItem
					kind="checkbox"
					checked={shown.includes(option.id)}
					disabled={locked.get(option.id)}
					onselect={() => toggle(option.id)}
				>
					{option.label}
				</MenuItem>
			{/each}
		</Menu>
	</Popover>
{/if}

<style>
	.trigger {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		padding: 0;
		border: 0;
		border-radius: 50%;
		background: none;
		color: inherit;
		cursor: pointer;
	}

	.trigger:hover,
	.trigger[aria-expanded='true'] {
		background: var(--fill-hover);
		color: var(--text);
	}

	.trigger:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
</style>
