<script lang="ts">
	import { controls } from '$lib/controls.svelte';
	import Icon from '../Icon.svelte';

	// Previous, Play or Pause, and Next, for whichever device plays (`controls`).
	let {
		size = 42
	}: {
		/** The Play button's width in px; Previous and Next are a little smaller. */
		size?: number;
	} = $props();

	const track = $derived(controls.track);
	const skip = $derived(Math.round(size * 0.86));
</script>

<div class="transport" style:--play="{size}px" style:--skip="{skip}px">
	<button
		type="button"
		class="skip"
		aria-label="Previous"
		disabled={!track || controls.stopped}
		onclick={() => controls.previous()}
	>
		<Icon name="previous" size={Math.round(skip / 2)} />
	</button>
	<button
		type="button"
		class="play"
		aria-label={controls.playing ? 'Pause' : 'Play'}
		disabled={!track || (controls.stopped && !controls.pickable)}
		onclick={() => controls.toggle()}
	>
		<Icon name={controls.playing ? 'pause' : 'play'} size={Math.round(size / 2.3)} />
	</button>
	<button
		type="button"
		class="skip"
		aria-label="Next"
		disabled={!track || controls.stopped}
		onclick={() => controls.next()}
	>
		<Icon name="next" size={Math.round(skip / 2)} />
	</button>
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
		place-items: center;
		border: 0;
		border-radius: 50%;
		cursor: pointer;
	}

	.skip {
		width: var(--skip);
		height: var(--skip);
		background: transparent;
		color: var(--text);
	}

	.skip:hover:not(:disabled) {
		background: var(--surface-hover);
	}

	.play {
		width: var(--play);
		height: var(--play);
		background: var(--text);
		color: var(--material-base);
	}

	.play:hover:not(:disabled) {
		transform: scale(1.05);
	}

	button:disabled {
		opacity: 0.4;
		cursor: default;
	}
</style>
