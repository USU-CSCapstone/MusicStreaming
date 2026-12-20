<script lang="ts">
	// The playing song's ⋯, offered only while the song plays from the page's library.
	import { playingTarget } from '$lib/actions/playing';
	import MoreButton from '../menu/MoreButton.svelte';

	const target = $derived(playingTarget());
</script>

{#if target}
	<MoreButton {target} label="Actions for the playing song" />
{/if}
