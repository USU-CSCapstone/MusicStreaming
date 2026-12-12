<script module lang="ts">
	import { controls } from '$lib/controls.svelte';
	import Icon from '../Icon.svelte';

	// Previous, Play or Pause, and Next, for whichever device plays (`controls`). Each button is
	// also a snippet of its own, taking its width in px, for a player that shows only some of them.
	export { previous, playPause, next };
</script>

<script lang="ts">
	let {
		size = 42
	}: {
		/** The Play button's width in px; Previous and Next are a little smaller. */
		size?: number;
	} = $props();

	const skip = $derived(Math.round(size * 0.86));
</script>

{#snippet previous(px: number)}
	<button
		type="button"
		class="skip"
		style:--size="{px}px"
		aria-label="Previous"
		disabled={!controls.track || controls.stopped}
		onclick={() => controls.previous()}
	>
		<Icon name="previous" size={Math.round(px / 2)} />
	</button>
{/snippet}

{#snippet playPause(px: number)}
	<button
		type="button"
		class="play"
		style:--size="{px}px"
		aria-label={controls.playing ? 'Pause' : 'Play'}
		disabled={!controls.track || (controls.stopped && !controls.pickable)}
		onclick={() => controls.toggle()}
	>
		<Icon name={controls.playing ? 'pause' : 'play'} size={Math.round(px / 2.3)} />
	</button>
{/snippet}

{#snippet next(px: number)}
	<button
		type="button"
		class="skip"
		style:--size="{px}px"
		aria-label="Next"
		disabled={!controls.track || controls.stopped}
		onclick={() => controls.next()}
	>
		<Icon name="next" size={Math.round(px / 2)} />
	</button>
{/snippet}

<div class="transport">
	{@render previous(skip)}
	{@render playPause(size)}
	{@render next(skip)}
</div>

<style>
	.transport {
		display: flex;
		flex: none;
		align-items: center;
		gap: var(--space-1);
	}

	button {
		display: grid;
		flex: none;
		place-items: center;
		width: var(--size);
		height: var(--size);
		border: 0;
		border-radius: 50%;
		cursor: pointer;
	}

	.skip {
		background: transparent;
		color: var(--text);
	}

	.play {
		background: var(--text);
		color: var(--material-base);
	}

	/* A finger's tap leaves no hover behind. */
	@media (hover: hover) {
		.skip:hover:not(:disabled) {
			background: var(--surface-hover);
		}

		.play:hover:not(:disabled) {
			transform: scale(1.05);
		}
	}

	button:disabled {
		opacity: 0.4;
		cursor: default;
	}
</style>
