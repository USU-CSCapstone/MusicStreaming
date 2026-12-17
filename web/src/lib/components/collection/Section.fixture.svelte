<script lang="ts">
	// A section whose content says which view it was given, for Section's spec.
	import type { ViewKey } from '$lib/prefs.svelte';
	import Section from './Section.svelte';

	let {
		kind,
		href,
		withActions = false
	}: { kind?: ViewKey; href?: string; withActions?: boolean } = $props();
</script>

<Section title="Albums" count={1234} {kind} {href}>
	{#snippet actions()}
		{#if withActions}<button type="button">Show all 40</button>{/if}
	{/snippet}
	{#snippet children(view)}
		<p>view: {view}</p>
	{/snippet}
</Section>
