<script lang="ts">
	import type { Snippet } from 'svelte';
	import PageHeader from '../PageHeader.svelte';

	/** One settings section: its title over a body of a readable width. */
	let { title, children }: { title: string; children: Snippet } = $props();
</script>

<svelte:head><title>{title} · Settings · Jewelcase</title></svelte:head>

<PageHeader {title} />
<div class="body">{@render children()}</div>

<style>
	.body {
		max-width: 640px;
	}
</style>
