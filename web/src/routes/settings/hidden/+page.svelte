<script lang="ts">
	import HiddenSongs from '$lib/components/HiddenSongs.svelte';

	let { data } = $props();
</script>

<HiddenSongs library={data.lib} first={data.hidden} since={data.since} />
