<script lang="ts">
	// Puts songs in a playlist (`requirements/playlists.md` §4): one of the user's own, paged in as
	// the list scrolls, or a new one made on the spot. Songs already in the chosen playlist are
	// warned about first, as adding them again is usually a mistake (§3). Its items belong to the
	// menu it sits in; its dialogs are inside it too, so a popover holding it stays open under them.
	import { onMount, tick } from 'svelte';
	import { listPlaylists } from '$lib/api/client';
	import type { Playlist, TrackSummary } from '$lib/api/types';
	import { type Adding, addTo, alreadyIn, newPlaylist } from '$lib/adding.svelte';
	import { catalog } from '$lib/catalog/client.svelte';
	import { deleted } from '$lib/deletions.svelte';
	import { plural } from '$lib/format';
	import { DEPENDS } from '$lib/live.svelte';
	import { marks } from '$lib/marks.svelte';
	import { Paged } from '$lib/paged.svelte';
	import { toast } from '$lib/toast.svelte';
	import PlaylistDetailsDialog, { type PlaylistDetails } from '../PlaylistDetailsDialog.svelte';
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

	type Step =
		| { kind: 'choosing' }
		| { kind: 'checking' }
		| { kind: 'create' }
		| { kind: 'confirm'; playlist: Playlist; repeated: string[] };
	let step = $state<Step>({ kind: 'choosing' });
	let playlists = $state<Paged<Playlist> | null>(null);
	let failed = $state('');
	let confirm = $state<HTMLDialogElement>();
	const uid = $props.id();
	const confirmId = `already-${uid}`;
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

	async function choose(playlist: Playlist) {
		if (step.kind !== 'choosing') return;
		// Adding to Liked Songs likes, and a song liked already is skipped, so nothing to warn of.
		if (playlist.kind === 'liked') return add(playlist);
		step = { kind: 'checking' };
		let repeated: string[];
		try {
			repeated = await alreadyIn(fetch, playlist, what);
		} catch (e) {
			couldNotAdd(playlist, e);
			return ondone();
		}
		if (repeated.length === 0) return add(playlist);
		step = { kind: 'confirm', playlist, repeated };
		await tick();
		confirm?.showModal();
	}

	/** Says the songs could not be added to `playlist`, and why. */
	function couldNotAdd(playlist: Playlist, e: unknown) {
		toast(`Couldn’t add to “${playlist.title}”. ${e instanceof Error ? e.message : ''}`.trim());
	}

	/** All of it, or `only` some of its songs. */
	function add(playlist: Playlist, only?: TrackSummary[]) {
		void addTo(fetch, playlist, what, only);
		ondone();
	}

	/** Everything but the songs already there. */
	async function skip(playlist: Playlist, repeated: string[]) {
		try {
			const fresh = (await what.tracks()).filter((t) => !repeated.includes(t.id));
			if (fresh.length) return add(playlist, fresh);
			toast(`Nothing new to add to “${playlist.title}”`);
		} catch (e) {
			couldNotAdd(playlist, e);
		}
		ondone();
	}

	/** How much of `what` is already in `playlist`, as a sentence. */
	function already(playlist: string, repeated: number) {
		const songs = what.refs[0]?.type === 'track';
		if (what.count === 1) return `${what.label} is already in “${playlist}”. Add it anyway?`;
		const all = repeated >= what.count;
		if (all && songs) return `These songs are already in “${playlist}”. Add them anyway?`;
		if (all) return `All of ${what.label} is already in “${playlist}”. Add it anyway?`;
		const of = songs
			? `of these ${what.count} songs`
			: `of the ${what.count} songs in ${what.label}`;
		const verb = repeated === 1 ? 'is' : 'are';
		return `${repeated} ${of} ${verb} already in “${playlist}”. Add them anyway?`;
	}

	/** Makes a playlist holding `what`, saying so once it can be opened. */
	async function create(details: PlaylistDetails) {
		const { open } = await newPlaylist(libraryId, details, what);
		if (open) toast(`Added ${what.label} to “${details.title}”`);
		ondone();
	}
</script>

<p class="heading muted" aria-hidden="true">Add to playlist</p>
<MenuItem icon="plus" onselect={() => (step = { kind: 'create' })}>New playlist…</MenuItem>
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

{#if step.kind === 'create'}
	<PlaylistDetailsDialog
		heading="New playlist"
		action="Create"
		busyAction="Creating…"
		onsave={create}
		onclose={ondone}
	/>
{:else if step.kind === 'confirm'}
	{@const { playlist, repeated } = step}
	<dialog
		bind:this={confirm}
		aria-labelledby={confirmId}
		oncancel={(e) => {
			e.preventDefault();
			ondone();
		}}
	>
		<h2 id={confirmId}>Already in this playlist</h2>
		<p>{already(playlist.title, repeated.length)}</p>
		<footer>
			<button type="button" onclick={ondone}>Cancel</button>
			{#if repeated.length < what.count}
				<button type="button" onclick={() => skip(playlist, repeated)}>Skip duplicates</button>
			{/if}
			<button type="button" class="primary" onclick={() => add(playlist)}>Add anyway</button>
		</footer>
	</dialog>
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
		border-top: 1px solid var(--border);
	}

	.state {
		margin: 0;
		padding: var(--space-2) var(--space-3);
	}

	.error {
		color: var(--danger);
	}

	dialog {
		width: min(400px, calc(100vw - 2 * var(--space-4)));
		padding: var(--space-5);
		border: 0;
		border-radius: var(--radius-l);
		background: var(--surface);
		color: var(--text);
		box-shadow: var(--shadow);
		text-align: left;
	}

	dialog::backdrop {
		background: #0006;
	}

	dialog h2 {
		font-size: 18px;
	}

	dialog p {
		margin: var(--space-3) 0 var(--space-4);
	}

	footer {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
	}

	footer button {
		height: 36px;
		padding: 0 var(--space-4);
		border: 1px solid var(--border);
		border-radius: var(--radius-m);
		background: var(--surface);
		color: var(--text);
		font-weight: 500;
		cursor: pointer;
	}

	footer button.primary {
		border-color: var(--accent);
		background: var(--accent);
		color: var(--accent-text);
	}
</style>
