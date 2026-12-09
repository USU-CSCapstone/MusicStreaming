<script module lang="ts">
	import { player } from '$lib/player.svelte';
	import { queue } from '$lib/queue/client.svelte';
	import type { Repeat } from '$lib/queue/protocol';
	import Icon from '../Icon.svelte';

	// Shuffle and Repeat, which change the account's queue (`requirements/queue.md` §5). Each is
	// also a snippet of its own, taking its width in px, for a player that sets them apart.
	export { shuffle, repeat };

	/** Repeat goes Off, All, One, and back. */
	const NEXT_REPEAT: Record<Repeat, Repeat> = { off: 'all', all: 'one', one: 'off' };
</script>

{#snippet shuffle(px: number)}
	<button
		type="button"
		class:on={queue.shuffled}
		style:--size="{px}px"
		aria-label="Shuffle"
		aria-pressed={queue.shuffled}
		title="Shuffle"
		disabled={!queue.queueId}
		onclick={() => player.setShuffle(!queue.shuffled)}
	>
		<Icon name="shuffle" size={Math.round(px * 0.53)} />
	</button>
{/snippet}

{#snippet repeat(px: number)}
	<button
		type="button"
		class:on={queue.repeat !== 'off'}
		style:--size="{px}px"
		aria-label="Repeat {queue.repeat}"
		title="Repeat {queue.repeat}"
		disabled={!queue.queueId}
		onclick={() => player.setRepeat(NEXT_REPEAT[queue.repeat])}
	>
		<Icon name={queue.repeat === 'one' ? 'repeatOne' : 'repeat'} size={Math.round(px * 0.53)} />
	</button>
{/snippet}

<div class="modes">
	{@render shuffle(34)}
	{@render repeat(34)}
</div>

<style>
	.modes {
		display: flex;
		flex: none;
		align-items: center;
		gap: 2px;
	}

	button {
		display: grid;
		flex: none;
		place-items: center;
		width: var(--size);
		height: var(--size);
		border: 0;
		border-radius: 50%;
		background: transparent;
		color: var(--muted);
		cursor: pointer;
	}

	@media (hover: hover) {
		button:hover:not(:disabled) {
			color: var(--text);
			background: var(--surface-hover);
		}
	}

	button.on {
		color: var(--accent);
		background: var(--accent-soft);
	}

	button:disabled {
		opacity: 0.4;
		cursor: default;
	}
</style>
