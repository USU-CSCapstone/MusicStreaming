<script lang="ts">
	import type { Snippet } from 'svelte';

	/** One row of a settings tile: a name and a hint on the left, what acts on it on the right. */
	let {
		name,
		hint,
		as = 'div',
		below,
		children
	}: {
		name: string;
		hint?: string;
		/** `li` in a tile that is a `ul`; `label` for a row whose whole face toggles its control. */
		as?: 'div' | 'li' | 'label';
		/** More under the hint, as a line a button does not belong to. */
		below?: Snippet;
		/** The row's buttons or figures. */
		children?: Snippet;
	} = $props();
</script>

<svelte:element this={as} class="row">
	<div class="text">
		<div class="name">{name}</div>
		{#if hint}<div class="hint muted">{hint}</div>{/if}
		{@render below?.()}
	</div>
	{#if children}<div class="actions">{@render children()}</div>{/if}
</svelte:element>

<style>
	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 20px;
	}

	label.row {
		cursor: pointer;
	}

	.text {
		flex: 1;
		min-width: 0;
	}

	.name {
		font-weight: 600;
		overflow-wrap: anywhere;
	}

	.hint {
		font-size: 13px;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		align-items: center;
		gap: 8px;
	}
</style>
