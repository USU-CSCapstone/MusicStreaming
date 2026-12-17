<script lang="ts">
	// A section whose content says which view it was given, for Section's spec.
	import type { ViewKey } from '$lib/prefs.svelte';
	import Section from './Section.svelte';

	let { kind }: { kind?: ViewKey } = $props();
</script>

<Section title="Albums" count={1234} {kind}>
	{#snippet children(view)}
		<p>view: {view}</p>
	{/snippet}
</Section>
