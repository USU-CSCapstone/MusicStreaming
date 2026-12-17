<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Icon from '$lib/components/Icon.svelte';
	import NewPlaylistDialog from '$lib/components/shell/NewPlaylistDialog.svelte';
	import PlaylistList from '$lib/components/shell/PlaylistList.svelte';

	// What a phone's account tab opens: the user's playlists, New playlist, and the gear that
	// opens Settings, where the account's own pages and Log out are. On a wider screen it is a
	// page like any other. `<main>` scrolls the list, so each page of it is read as the end nears.
	const me = $derived(page.data.me);
	const library = $derived(page.data.library);

	let creating = $state(false);
</script>

<svelte:head><title>{me?.displayName ?? 'Account'} · Jewelcase</title></svelte:head>

<header>
	<h1>{me?.displayName}</h1>
	<a href={resolve('/settings')} aria-label="Settings" title="Settings">
		<Icon name="settings" size={22} />
	</a>
</header>

{#if library}
	<div class="playlists">
		<h2>Your playlists</h2>
		<button type="button" onclick={() => (creating = true)}>
			<Icon name="plus" size={18} />
			New playlist
		</button>
	</div>
	<PlaylistList library={library.id} />
	{#if creating}
		<NewPlaylistDialog library={library.id} onclose={() => (creating = false)} />
	{/if}
{/if}

<style>
	header,
	.playlists {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
	}

	header {
		margin-bottom: var(--space-5);
	}

	h1 {
		min-width: 0;
		margin: 0;
		overflow: hidden;
		font-size: 24px;
		letter-spacing: -0.01em;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	header a {
		display: grid;
		place-items: center;
		flex: none;
		width: 44px;
		height: 44px;
		border-radius: 50%;
		color: var(--text);
	}

	header a:hover {
		background: var(--surface-hover);
		text-decoration: none;
	}

	.playlists {
		margin-bottom: var(--space-2);
	}

	h2 {
		margin: 0;
		font-size: 12px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--text-muted);
	}

	button {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border: 0;
		border-radius: var(--radius-m);
		background: var(--accent);
		color: var(--accent-text);
		font-weight: 500;
		cursor: pointer;
	}
</style>
