<script lang="ts">
	import CollectionPage from '$lib/components/collection/CollectionPage.svelte';
	import { tagTypePlural } from '$lib/tags';

	// One type's tags, each a card or row leading to its page (`requirements/tags.md` §7). A messy
	// library shows as messy: near-duplicates are listed as they are (§4).
	let { data } = $props();
</script>

<CollectionPage {data} title={tagTypePlural(String(data.query.type), data.tagTypes)} />
