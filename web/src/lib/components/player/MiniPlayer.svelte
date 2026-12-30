<script lang="ts">
	import { contextMenu } from '$lib/actions/context-menu';
	import { playingTarget } from '$lib/actions/playing';
	import { connectivity } from '$lib/connectivity.svelte';
	import { controls } from '$lib/controls.svelte';
	import { fullText } from '$lib/full-text';
	import { nowPlaying } from '$lib/now-playing.svelte';
	import { playback } from '$lib/playback.svelte';
	import Artwork from '../Artwork.svelte';
	import OfflineBadge from './OfflineBadge.svelte';
	import PlayerStatus from './PlayerStatus.svelte';
	import { next, playPause } from './Transport.svelte';

	// The phone's player, docked above the tab bar: the artwork and title with the status line
	// under it, the connectivity status, Play or Pause and Next, and a thin line of how far the song
	// has played. A tap anywhere but its buttons opens the phone's player (`NowPlaying`), and a long
	// press there opens the playing song's menu, as the player's ⋯ does. It shows while something
	// plays, or while it has something to say: offline, or why a command failed.

	const track = $derived(controls.track);
	const played = $derived(
		controls.duration > 0 ? Math.min(1, controls.position / controls.duration) : 0
	);
</script>

<section
	class="mini"
	class:idle={!track && !controls.remote && !connectivity.label && !playback.error}
	aria-label="Player"
>
	<!-- Positioned, so it lies over the artwork and the title and takes a tap on them; only the
	     buttons, positioned after it, lie over it. -->
	<button
		type="button"
		class="open"
		aria-label="Expand"
		onclick={() => nowPlaying.show()}
		{@attach contextMenu(playingTarget)}
	></button>
	{#if track}
		<span class="art"><Artwork image={track.album.image} seed={track.album.id} size={44} /></span>
	{/if}
	<div class="meta">
		{#if track}<span class="title" {@attach fullText}>{track.title}</span>{/if}
		<PlayerStatus />
	</div>
	<OfflineBadge />
	<span class="buttons">
		{@render playPause(40)}
		{@render next(40)}
	</span>
	<span class="progress" aria-hidden="true"><span style:transform="scaleX({played})"></span></span>
</section>

<style>
	.mini {
		position: relative;
		display: flex;
		align-items: center;
		gap: var(--space-3);
		height: 60px;
		padding: 0 var(--space-2) 0 var(--space-3);
	}

	.mini.idle {
		display: none;
	}

	.open {
		position: absolute;
		inset: 0;
		border: 0;
		background: transparent;
		cursor: pointer;
	}

	.open:focus-visible {
		outline: var(--focus-ring);
		outline-offset: -2px;
	}

	.art {
		flex: none;
		width: 44px;
	}

	.meta {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
		font-size: 14px;
	}

	.title {
		font-weight: 600;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.buttons {
		position: relative;
		display: flex;
		flex: none;
		align-items: center;
		gap: var(--space-1);
	}

	.progress {
		position: absolute;
		inset: auto 0 0;
		height: 2px;
		background: var(--line);
		pointer-events: none;
	}

	.progress span {
		display: block;
		height: 100%;
		background: var(--accent);
		transform-origin: left;
	}
</style>
