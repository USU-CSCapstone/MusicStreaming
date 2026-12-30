<script lang="ts">
	import type { Snippet } from 'svelte';

	/**
	 * A raised tile of settings, each child a row divided from the next. A `ul` holds only
	 * `SettingsRow`s as `li`.
	 */
	let { as = 'div', children }: { as?: 'div' | 'ul'; children: Snippet } = $props();
</script>

<svelte:element this={as} class="tile">{@render children()}</svelte:element>

<style>
	.tile {
		margin: 0;
		padding: 0;
		list-style: none;
		background: var(--material-content);
		border: 1px solid var(--line);
		border-radius: 16px;
	}

	.tile > :global(*) {
		padding: 14px 18px;
	}

	.tile > :global(* + *) {
		border-top: 1px solid var(--line);
	}
</style>
