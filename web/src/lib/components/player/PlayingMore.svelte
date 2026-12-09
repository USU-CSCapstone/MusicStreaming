<script lang="ts">
	// The playing song's ⋯. The menu acts in the page's library, so it is offered only while the song
	// plays from that library, never to act in another one.
	import { page } from '$app/state';
	import { trackTarget } from '$lib/actions/target';
	import type { TrackSummary } from '$lib/api/types';
	import { controls } from '$lib/controls.svelte';
	import MoreButton from '../menu/MoreButton.svelte';

	let { track }: { track: TrackSummary } = $props();

	const here = $derived(!!controls.libraryId && controls.libraryId === page.data.library?.id);
</script>

{#if here}
	<MoreButton target={trackTarget(track)} label="Actions for the playing song" />
{/if}
