<script lang="ts">
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { contextMenu } from '$lib/actions/context-menu';
	import { cardTarget } from '$lib/actions/target';
	import { type Adding, newPlaylist } from '$lib/adding.svelte';
	import { ApiError } from '$lib/api/root';
	import { listPlaylists } from '$lib/api/client';
	import type { Playlist } from '$lib/api/types';
	import { catalog } from '$lib/catalog/client.svelte';
	import { playlistCard } from '$lib/cards';
	import { connectivity } from '$lib/connectivity.svelte';
	import { deleted } from '$lib/deletions.svelte';
	import { carried, drop } from '$lib/dragging';
	import { plural } from '$lib/format';
	import { DEPENDS } from '$lib/live.svelte';
	import { marks } from '$lib/marks.svelte';
	import { Paged } from '$lib/paged.svelte';
	import { shell } from '$lib/shell.svelte';
	import AddingToPlaylist from '../AddingToPlaylist.svelte';
	import Artwork from '../Artwork.svelte';
	import Icon from '../Icon.svelte';
	import PlaylistDetailsDialog, { type PlaylistDetails } from '../PlaylistDetailsDialog.svelte';

	// The user's playlists, Liked Songs first, as many as have been scrolled to; a new one joins
	// them as soon as the device has it. Each opens its menu on a right-click, a long press or the
	// menu key, and takes songs, an album, an artist or a playlist dropped on it. The list can be
	// hidden, and where it cannot be read it says so in place, so nothing around it moves.
	let { library, rail = false }: { library: string; rail?: boolean } = $props();

	let list = $state<Paged<Playlist> | null>(null);
	let unreadable = $state<'offline' | 'failed' | null>(null);
	let creating = $state(false);
	const headingId = $props.id();

	// Deleted ones go at once, while their Undo is still on offer.
	const shown = $derived((list?.items ?? []).filter((p) => !deleted.has(p.id)));

	/** The playlist something is dragged over that it can be dropped on. */
	let over = $state<string | null>(null);
	/** What was dropped on each playlist, while it is being added: a drop waits for none before it. */
	let drops = $state<{ id: number; what: Adding; playlist: Playlist }[]>([]);
	let dropCount = 0;

	/** What is being dragged, if a playlist here can take it: what names songs, from this library. */
	function droppable(): Adding | null {
		const { what, libraryId } = carried;
		return what?.refs.length && libraryId === library ? what : null;
	}

	function dragOver(e: DragEvent, playlist: Playlist) {
		if (!droppable()) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
		over = playlist.id;
	}

	function dragLeave(e: DragEvent) {
		if (!(e.currentTarget as Element).contains(e.relatedTarget as Node | null)) over = null;
	}

	function dropOn(e: DragEvent, playlist: Playlist) {
		const what = droppable();
		over = null;
		if (!what) return;
		e.preventDefault();
		drop();
		drops.push({ id: ++dropCount, what, playlist });
	}

	$effect(() => marks.note(list?.items ?? []));

	/** Counts the tries to read again a list that could not be read. */
	let retries = $state(0);

	// A list that could not be read is read again once the server can be reached.
	$effect(() => {
		if (connectivity.state !== 'online') return;
		untrack(() => {
			if (unreadable) retries++;
		});
	});

	// Read when the library changes, and again on a retry. The read itself looks at connectivity
	// and the catalog, which must not re-read a list that loaded.
	$effect(() => {
		void retries;
		const id = library;
		let current = true;
		untrack(() => read(id)).then(
			(read) => {
				if (!current) return;
				list = read;
				unreadable = null;
			},
			(error) => {
				if (!current) return;
				list = null;
				unreadable = error instanceof ApiError && error.status === 503 ? 'offline' : 'failed';
			}
		);
		return () => (current = false);
	});

	async function read(id: string) {
		const since = catalog.changes;
		const first = await listPlaylists(fetch, id);
		return new Paged(
			first,
			(cursor, limit) => listPlaylists(fetch, id, { cursor, limit }),
			id,
			DEPENDS.playlists,
			since
		);
	}

	/** A new playlist, empty to start with, opened as soon as it can be. */
	async function create(details: PlaylistDetails) {
		const { id, open } = await newPlaylist(library, details);
		creating = false;
		if (open) await goto(resolve('/playlists/[id]', { id }));
	}
</script>

<section aria-labelledby={headingId} class:rail class:open={shell.playlistsOpen}>
	<div class="head">
		<h2 id={headingId} class:visually-hidden={rail}>Your playlists</h2>
		<button
			type="button"
			aria-label="New playlist"
			title="New playlist"
			onclick={() => (creating = true)}
		>
			<Icon name="plus" size={16} />
		</button>
		<button
			type="button"
			aria-label={shell.playlistsOpen ? 'Hide playlists' : 'Show playlists'}
			title={shell.playlistsOpen ? 'Hide playlists' : 'Show playlists'}
			aria-expanded={shell.playlistsOpen}
			onclick={() => shell.setPlaylistsOpen(!shell.playlistsOpen)}
		>
			<span class="fold" class:open={shell.playlistsOpen}><Icon name="chevron" size={16} /></span>
		</button>
	</div>
	{#if shell.playlistsOpen}
		{#if list}
			<div class="scroll">
				<ul>
					{#each shown as playlist (playlist.id)}
						{@const card = playlistCard(playlist)}
						{@const current = page.route.id === '/playlists/[id]' && page.params.id === card.id}
						<li
							class:over={over === playlist.id}
							ondragover={(e) => dragOver(e, playlist)}
							ondragleave={dragLeave}
							ondrop={(e) => dropOn(e, playlist)}
							{@attach contextMenu(() => cardTarget(card))}
						>
							<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved in cards.ts -->
							<a
								href={card.href}
								aria-label={card.title}
								aria-current={current ? 'page' : undefined}
								class:current
								title={rail ? card.title : undefined}
							>
								<span class="cover">
									<Artwork
										image={card.image}
										seed={card.id}
										size={36}
										icon={card.icon}
										hue={card.hue}
										shape={card.shape}
									/>
								</span>
								{#if !rail}
									<span class="text">
										<span class="title">{card.title}</span>
										<span class="sub">{plural(card.count, 'song')}</span>
									</span>
								{/if}
							</a>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
						</li>
					{/each}
				</ul>
				<div {@attach (el) => list?.sentinel(el, el.parentElement)}></div>
			</div>
		{:else if unreadable}
			<p class="muted" class:visually-hidden={rail}>
				{unreadable === 'offline' ? 'Unavailable offline' : 'Couldn’t load your playlists'}
			</p>
		{/if}
	{/if}
</section>

{#if creating}
	<PlaylistDetailsDialog
		heading="New playlist"
		action="Create"
		busyAction="Creating…"
		onsave={create}
		onclose={() => (creating = false)}
	/>
{/if}

{#each drops as { id, what, playlist } (id)}
	<AddingToPlaylist {what} {playlist} ondone={() => (drops = drops.filter((d) => d.id !== id))} />
{/each}

<style>
	section {
		display: flex;
		flex-direction: column;
	}

	/* A shown list never shrinks under this floor: the sidebar scrolls instead. A hidden one leaves
	   only the heading, so the rail, as tall as its content, ends below its buttons. */
	section.open {
		min-height: 160px;
	}

	.head {
		display: flex;
		align-items: center;
		gap: 2px;
		padding: 0 var(--space-1) var(--space-1);
		color: var(--text-muted);
	}

	.rail .head {
		flex-direction: column;
	}

	h2 {
		flex: 1;
		margin: 0;
		padding-inline-start: var(--space-2);
		font-size: 12px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	button {
		display: grid;
		place-items: center;
		width: 28px;
		height: 28px;
		border: 0;
		border-radius: var(--radius-m);
		background: transparent;
		color: inherit;
		cursor: pointer;
	}

	button:hover {
		background: var(--surface-hover);
		color: var(--text);
	}

	.fold {
		display: grid;
		transition: transform 0.15s;
	}

	.fold:not(.open) {
		transform: rotate(-90deg);
	}

	@media (prefers-reduced-motion: reduce) {
		.fold {
			transition: none;
		}
	}

	.scroll {
		min-height: 0;
		overflow-y: auto;
		scrollbar-width: none;
	}

	ul {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	a {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: 4px var(--space-3);
		border-radius: var(--radius-m);
		color: var(--text);
	}

	.rail a {
		justify-content: center;
		padding: 4px 0;
	}

	a:hover {
		background: var(--surface-hover);
		text-decoration: none;
	}

	a.current {
		background: var(--accent-soft);
	}

	/* Where what is dragged would be dropped. */
	.over a {
		background: var(--accent-soft);
		box-shadow: inset 0 0 0 2px var(--accent);
	}

	.cover {
		flex: none;
		width: 36px;
	}

	.text {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}

	.title,
	.sub {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.title {
		font-weight: 500;
	}

	.sub {
		color: var(--text-muted);
		font-size: 12px;
	}

	p {
		margin: 0;
		padding: var(--space-2) var(--space-3);
		font-size: 13px;
	}
</style>
