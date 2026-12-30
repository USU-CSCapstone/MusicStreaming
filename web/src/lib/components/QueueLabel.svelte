<script lang="ts">
	import type { TrackSummary } from '$lib/api/types';
	import { fullText } from '$lib/full-text';
	import { leftOf } from '$lib/queue/kept';
	import QueueArt from './QueueArt.svelte';

	/**
	 * How a queue is shown wherever there is more than one: its picture, then what it came from over
	 * how much is left of it and the song it is on. Whoever holds it lays the two side by side and
	 * draws what is round them.
	 */
	let {
		track,
		seed,
		name,
		upNext,
		size = 44,
		play = false
	}: {
		/** The song the queue is on, where it can be read. */
		track: TrackSummary | null | undefined;
		/** Picks the stand-in's colours, where there is no artwork. */
		seed: string;
		/** What the queue came from. */
		name: string;
		upNext: number;
		/** The side of the artwork, in CSS pixels. */
		size?: number;
		/** Whether pressing it plays it: see `QueueArt`. */
		play?: boolean;
	} = $props();
</script>

<QueueArt {track} {seed} {size} {play} />
<span class="text">
	<span class="title" {@attach fullText}>{name}</span>
	<span class="detail muted" {@attach fullText}>{leftOf(upNext, track?.title)}</span>
</span>

<style>
	.text {
		display: flex;
		flex: 1;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.title {
		font-weight: 600;
	}

	.title,
	.detail {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.detail {
		font-size: 13px;
	}
</style>
