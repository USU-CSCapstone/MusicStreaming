<script lang="ts">
	// A list's sorts as the radio items of a `Menu`: the one in force is on, and says its order.
	import type { SortOption } from '$lib/collections/kinds';
	import type { SortOrder } from '$lib/sorting';
	import Icon from '../Icon.svelte';
	import MenuItem from '../menu/MenuItem.svelte';

	let {
		options,
		sort,
		onchoose
	}: {
		options: readonly SortOption[];
		/** The sort the list is in, `null` for its own order. */
		sort: { key: string; order: SortOrder } | null;
		onchoose: (key: string) => void;
	} = $props();
</script>

{#each options as option (option.key)}
	{@const order = sort?.key === option.key ? sort.order : null}
	<MenuItem kind="radio" checked={order !== null} onselect={() => onchoose(option.key)}>
		<span class="label">{option.label}</span>
		{#if order}
			<span class="order muted">{order === 'asc' ? 'Ascending' : 'Descending'}</span>
			<Icon name={order === 'asc' ? 'up' : 'down'} size={14} />
		{/if}
	</MenuItem>
{/each}

<style>
	.label {
		flex: 1;
	}

	.order {
		font-size: 12px;
		font-weight: 400;
	}
</style>
