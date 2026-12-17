<script lang="ts">
	import type { Snippet } from 'svelte';
	import PageHeader from '../PageHeader.svelte';

	/** One settings section: its title, and a line under it, over a body of a readable width. */
	let { title, subtitle, children }: { title: string; subtitle?: string; children: Snippet } =
		$props();
</script>

<svelte:head><title>{title} · Settings · Jewelcase</title></svelte:head>

<PageHeader {title} {subtitle} />
<div class="body">{@render children()}</div>

<style>
	.body {
		display: flex;
		flex-direction: column;
		gap: var(--space-6);
		max-width: 640px;
	}
</style>
