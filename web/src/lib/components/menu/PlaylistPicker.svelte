<script lang="ts">
	// Puts songs in a playlist (`requirements/playlists.md` §4): one of the user's own, paged in as
	// the list scrolls, warning first of songs already there (`AddingToPlaylist`), or a new one made
	// on the spot with the default title, renamed later on its page. Its items belong to the menu it
	// sits in; its dialog is inside it too, so a popover holding it stays open under it.
	import { onMount } from 'svelte';
	import { listPlaylists } from '$lib/api/client';
	import type { Playlist } from '$lib/api/types';
	import { type Adding, newPlaylist } from '$lib/adding.svelte';
	import { catalog } from '$lib/catalog/client.svelte';
	import { deleted } from '$lib/deletions.svelte';
	import { plural } from '$lib/format';
	import { DEPENDS } from '$lib/live.svelte';
	import { marks } from '$lib/marks.svelte';
	import { Paged } from '$lib/paged.svelte';
	import { NEW_PLAYLIST_TITLE } from '$lib/new-playlist.svelte';
	import { toast } from '$lib/toast.svelte';
	import AddingToPlaylist from '../AddingToPlaylist.svelte';
	import MenuItem from './MenuItem.svelte';

	let {
		what,
		libraryId,
		ondone
	}: {
		what: Adding;
		libraryId: string;
		/** The songs were added, or the user changed their mind: whatever holds it can close. */
		ondone: () => void;
	} = $props();

	type Step = { kind: 'choosing' } | { kind: 'creating' } | { kind: 'adding'; playlist: Playlist };
	let step = $state<Step>({ kind: 'choosing' });
	let playlists = $state<Paged<Playlist> | null>(null);
	let failed = $state('');
	const shown = $derived(playlists?.items.filter((p) => !deleted.has(p.id)) ?? []);

	onMount(() => void load());

	/** Every playlist, a page at a time as the list scrolls. */
	async function load() {
		try {
			const since = catalog.changes;
			const first = await listPlaylists(fetch, libraryId);
			marks.note(first.items);
			playlists = new Paged(
				first,
				(cursor, limit) => listPlaylists(fetch, libraryId, { cursor, limit }),
				libraryId,
				DEPENDS.playlists,
				since
			);
		} catch (e) {
			failed = e instanceof Error ? e.message : String(e);
		}
	}

	function choose(playlist: Playlist) {
		if (step.kind === 'choosing') step = { kind: 'adding', playlist };
	}

	/** Makes a playlist holding `what`, with the default title, saying so once it can be opened. */
	async function create() {
		if (step.kind !== 'choosing') return;
		step = { kind: 'creating' };
		try {
			const { open } = await newPlaylist(
				libraryId,
				{ title: NEW_PLAYLIST_TITLE, description: null },
				what
			);
			if (open) toast(`Added ${what.label} to “${NEW_PLAYLIST_TITLE}”`);
		} catch (e) {
			toast(`Couldn’t create a playlist. ${e instanceof Error ? e.message : ''}`.trim());
		}
		ondone();
	}
</script>

<p class="heading muted" aria-hidden="true">Add to playlist</p>
<MenuItem icon="plus" onselect={create}>New playlist</MenuItem>
{#if shown.length}<hr />{/if}
<div class="list">
	{#each shown as playlist (playlist.id)}
		<MenuItem onselect={() => choose(playlist)}>
			<span class="title">{playlist.title}</span>
			<span class="count muted">{plural(playlist.trackCount, 'song')}</span>
		</MenuItem>
	{/each}
	{#if playlists}
		<div {@attach (el) => playlists?.sentinel(el, el.parentElement)} aria-hidden="true"></div>
	{/if}
</div>
{#if playlists === null && !failed}
	<p class="state muted">Loading your playlists…</p>
{:else if failed}
	<p class="state error">{failed}</p>
{/if}

{#if step.kind === 'adding'}
	<AddingToPlaylist {what} playlist={step.playlist} {ondone} />
{/if}

<style>
	.heading {
		margin: 0;
		padding: var(--space-2) var(--space-3) var(--space-1);
		font-size: 12px;
		font-weight: 600;
	}

	.list {
		display: flex;
		flex-direction: column;
		max-height: min(320px, 50vh);
		overflow-y: auto;
		/* Its end does not scroll the page behind, which would close the menu. */
		overscroll-behavior: contain;
	}

	.title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.count {
		flex-shrink: 0;
		font-size: 12px;
	}

	hr {
		width: 100%;
		margin: var(--space-1) 0;
		border: 0;
		border-top: 1px solid var(--line);
	}

	.state {
		margin: 0;
		padding: var(--space-2) var(--space-3);
	}

	.error {
		color: var(--danger);
	}
</style>
