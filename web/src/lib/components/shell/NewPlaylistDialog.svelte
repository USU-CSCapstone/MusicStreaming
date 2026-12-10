<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { newPlaylist } from '$lib/adding.svelte';
	import PlaylistDetailsDialog, { type PlaylistDetails } from '../PlaylistDetailsDialog.svelte';

	// Asks for a new playlist's details, makes it empty to start with, and opens it as soon as it can be.
	let { library, onclose }: { library: string; onclose: () => void } = $props();

	async function create(details: PlaylistDetails) {
		const { id, open } = await newPlaylist(library, details);
		onclose();
		if (open) await goto(resolve('/playlists/[id]', { id }));
	}
</script>

<PlaylistDetailsDialog
	heading="New playlist"
	action="Create"
	busyAction="Creating…"
	onsave={create}
	{onclose}
/>
