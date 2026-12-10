<script lang="ts">
	import Icon from '../Icon.svelte';
	import { shell } from '$lib/shell.svelte';
	import { startPlaylist } from '$lib/new-playlist.svelte';
	import PlaylistList from './PlaylistList.svelte';

	// The sidebar's section of the user's playlists: a heading with New playlist and a toggle that
	// hides the list, and the list in a scroller of its own, which it never shrinks under a floor.
	let { library, rail = false }: { library: string; rail?: boolean } = $props();

	let creating = $state(false);

	async function create() {
		creating = true;
		await startPlaylist(library);
		creating = false;
	}
	let scroller = $state<HTMLElement | null>(null);
	const headingId = $props.id();
</script>

<section aria-labelledby={headingId} class:rail class:open={shell.playlistsOpen}>
	<div class="head">
		<h2 id={headingId} class:visually-hidden={rail}>Your playlists</h2>
		<button
			type="button"
			aria-label="New playlist"
			title="New playlist"
			disabled={creating}
			onclick={create}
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
	<!-- Kept when hidden, so the list stays read and what it holds stays noted. -->
	<div class="scroll" bind:this={scroller} hidden={!shell.playlistsOpen}>
		<PlaylistList {library} {rail} sentinelRoot={scroller} />
	</div>
</section>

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
		color: var(--muted);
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
		background: var(--fill-hover);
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
</style>
