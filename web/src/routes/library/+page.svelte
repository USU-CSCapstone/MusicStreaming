<script lang="ts">
	import PageHeader from '$lib/components/PageHeader.svelte';
	import LibraryNav from '$lib/components/shell/LibraryNav.svelte';
	import { librarySections } from '$lib/sections';
</script>

<svelte:head><title>Library · Jewelcase</title></svelte:head>

<PageHeader title="Library" />
<LibraryNav sections={librarySections} />
