<script lang="ts">
	import CollectionPage from '$lib/components/collection/CollectionPage.svelte';

	let { data } = $props();
</script>

<CollectionPage {data} />
