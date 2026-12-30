<script lang="ts">
	import type { TrackSummary } from '$lib/api/types';
	import Artwork from './Artwork.svelte';
	import Icon from './Icon.svelte';

	/**
	 * A queue's picture: the artwork of the song it is on, with those behind it waiting their turn at
	 * its side, which is what tells it from an album's. `play` shows a Play over it, for a queue that
	 * pressing it plays; whoever holds it says when (`--play`, 0 or 1).
	 */
	let {
		track,
		seed,
		size,
		play = false
	}: {
		track: TrackSummary | null | undefined;
		/** Picks the stand-in's colours, where there is no artwork. */
		seed: string;
		/** The side of the artwork, in CSS pixels. */
		size: number;
		play?: boolean;
	} = $props();
</script>

<span class="queue-art" style:--side="{size}px" style:--peek="{size > 50 ? 6 : 4}px">
	<span class="cover">
		<Artwork image={track?.album?.image} {seed} {size} icon="queue" />
		{#if play}<span class="play"><Icon name="play" size={Math.round(size / 2.8)} /></span>{/if}
	</span>
</span>

<style>
	/* As wide as the cover and the two edges beside it. */
	.queue-art {
		position: relative;
		display: block;
		flex: none;
		width: calc(var(--side) + 2 * var(--peek));
		height: var(--side);
		/* The cover's layer, over the two edges, is this picture's own and not the page's. */
		isolation: isolate;
	}

	/* The two songs behind, each a little shorter and paler than the one before it. Over any
	   artwork, as the playlist's stack is, so in no token's colour. */
	.queue-art::before,
	.queue-art::after {
		content: '';
		position: absolute;
		inset-inline-end: var(--peek);
		inset-block: 8%;
		width: 50%;
		border-radius: var(--radius-s);
		background: light-dark(oklch(0.72 0.03 285), oklch(0.5 0.03 285));
	}

	.queue-art::before {
		inset-inline-end: 0;
		inset-block: 16%;
		background: light-dark(oklch(0.84 0.02 285), oklch(0.36 0.03 285));
	}

	.cover {
		position: relative;
		z-index: 1;
		display: block;
		width: var(--side);
		border-radius: var(--radius-s);
		box-shadow: 1px 0 4px oklch(0 0 0 / 0.35);
	}

	.play {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		border-radius: var(--radius-s);
		background: oklch(0 0 0 / 0.5);
		color: oklch(1 0 0);
		opacity: var(--play, 0);
		transition: opacity 0.12s ease;
	}

	@media (prefers-reduced-motion: reduce) {
		.play {
			transition: none;
		}
	}
</style>
