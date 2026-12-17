<script lang="ts">
	import type { Snippet } from 'svelte';

	/** A part of a settings page: a small label over what it holds, usually a tile of rows. */
	let { title, children }: { title: string; children: Snippet } = $props();
	const headingId = $props.id();
</script>

<section aria-labelledby={headingId}>
	<h2 id={headingId}>{title}</h2>
	{@render children()}
</section>

<style>
	section {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	h2 {
		margin: 0;
		padding: 0 4px;
		color: var(--text-muted);
		font-size: 12px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}
</style>
