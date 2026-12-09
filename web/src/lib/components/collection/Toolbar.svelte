<script lang="ts">
	import type { Snippet } from 'svelte';

	/** The row of controls over a list: its sort, filters and view, each the page's to put in. */
	let { children }: { children: Snippet } = $props();
</script>

<div class="toolbar" role="toolbar" aria-label="Sort and filter">
	{@render children()}
</div>

<style>
	.toolbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2) var(--space-3);
		margin-bottom: var(--space-5);
	}
</style>
