<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { newPlaylist } from '$lib/adding.svelte';
	import CollectionPage from '$lib/components/collection/CollectionPage.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import PlaylistDetailsDialog, {
		type PlaylistDetails
	} from '$lib/components/PlaylistDetailsDialog.svelte';

	let { data } = $props();

	let creating = $state(false);

	/**
	 * A new playlist, empty to start with (`requirements/playlists.md` §2), opened as soon as it can
	 * be; where it cannot yet, the dialog closes and a toast says it is left for later.
	 */
	async function create(details: PlaylistDetails) {
		const { id, open } = await newPlaylist(data.lib, details);
		if (!open) {
			creating = false;
			return;
		}
		// The dialog stays up, busy, until the new playlist's page replaces this one.
		await goto(resolve('/playlists/[id]', { id }));
	}
</script>

<CollectionPage {data}>
	{#snippet actions()}
		<!-- On a phone the label goes, and the button keeps its name. -->
		<button type="button" class="new" aria-label="New playlist" onclick={() => (creating = true)}>
			<Icon name="plus" size={18} />
			<span class="label">New playlist</span>
		</button>
	{/snippet}
</CollectionPage>

{#if creating}
	<PlaylistDetailsDialog
		heading="New playlist"
		action="Create"
		busyAction="Creating…"
		onsave={create}
		onclose={() => (creating = false)}
	/>
{/if}

<style>
	.new {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		height: 34px;
		padding: 0 var(--space-3) 0 var(--space-2);
		border: 0;
		border-radius: var(--radius-m);
		background: var(--accent);
		color: var(--accent-text);
		font-weight: 500;
		cursor: pointer;
	}

	@media (max-width: 767px) {
		.new {
			width: 34px;
			padding: 0;
			justify-content: center;
		}

		.label {
			display: none;
		}
	}
</style>
