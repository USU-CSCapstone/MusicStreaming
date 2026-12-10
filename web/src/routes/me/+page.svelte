<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Icon from '$lib/components/Icon.svelte';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import { startPlaylist } from '$lib/new-playlist.svelte';
	import PlaylistList from '$lib/components/shell/PlaylistList.svelte';

	// What a phone's account tab opens: the user's playlists, New playlist, and the gear that
	// opens Settings, where the account's own pages and Log out are. On a wider screen it is a
	// page like any other. `<main>` scrolls the list, so each page of it is read as the end nears.
	const me = $derived(page.data.me);
	const library = $derived(page.data.library);

	let creating = $state(false);

	async function create(library: string) {
		creating = true;
		await startPlaylist(library);
		creating = false;
	}
</script>

<svelte:head><title>{me?.displayName ?? 'Account'} · Jewelcase</title></svelte:head>

<PageHeader title={me?.displayName ?? 'Account'}>
	{#snippet actions()}
		<a class="settings" href={resolve('/settings')} aria-label="Settings" title="Settings">
			<Icon name="settings" size={22} />
		</a>
	{/snippet}
</PageHeader>

{#if library}
	<div class="playlists">
		<h2>Your playlists</h2>
		<button type="button" disabled={creating} onclick={() => create(library.id)}>
			<Icon name="plus" size={18} />
			New playlist
		</button>
	</div>
	<PlaylistList library={library.id} />
{/if}

<style>
	.playlists {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		margin-bottom: var(--space-2);
	}

	.settings {
		display: grid;
		place-items: center;
		flex: none;
		width: 44px;
		height: 44px;
		border-radius: 50%;
		color: var(--text);
	}

	.settings:hover {
		background: var(--fill-hover);
		text-decoration: none;
	}

	h2 {
		margin: 0;
		font-size: 12px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--muted);
	}

	button {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		height: 34px;
		padding: 0 var(--space-3) 0 var(--space-2);
		/* Transparent, so forced colours draw the button's edge. */
		border: 1px solid transparent;
		border-radius: 17px;
		background: var(--accent);
		color: var(--on-accent);
		font-weight: 500;
		cursor: pointer;
	}
</style>
