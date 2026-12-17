<script lang="ts">
	/** The note of a collection with nothing in it, and where a filter is why, a way to clear it. */
	let { text, onclear }: { text: string; onclear?: () => void } = $props();
</script>

<p class="empty muted">
	{text}
	{#if onclear}
		<button type="button" class="clear" onclick={onclear}>Clear filters</button>
	{/if}
</p>

<style>
	.empty {
		padding: var(--space-6) 0;
	}

	.clear {
		margin-left: var(--space-2);
		padding: 0;
		border: 0;
		background: none;
		color: var(--accent);
		font: inherit;
		cursor: pointer;
	}
</style>
