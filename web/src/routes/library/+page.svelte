<script lang="ts">
	import LibraryNav from '$lib/components/shell/LibraryNav.svelte';
	import { sections } from '$lib/sections';
</script>

<svelte:head><title>Library · Jewelcase</title></svelte:head>

<h1>Library</h1>
<!-- Home is the tab beside this one. -->
<LibraryNav sections={sections.filter((s) => s.route !== '/')} />

<style>
	h1 {
		font-size: 24px;
		letter-spacing: -0.01em;
		margin-bottom: var(--space-4);
	}
</style>
