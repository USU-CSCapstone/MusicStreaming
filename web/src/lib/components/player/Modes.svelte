<script lang="ts">
	import { player } from '$lib/player.svelte';
	import { queue } from '$lib/queue/client.svelte';
	import type { Repeat } from '$lib/queue/protocol';
	import Icon from '../Icon.svelte';

	// Shuffle and Repeat, which change the account's queue (`requirements/queue.md` §5).

	/** Repeat goes Off, All, One, and back. */
	const NEXT_REPEAT: Record<Repeat, Repeat> = { off: 'all', all: 'one', one: 'off' };
</script>

<div class="modes">
	<button
		type="button"
		class:on={queue.shuffled}
		aria-label="Shuffle"
		aria-pressed={queue.shuffled}
		title="Shuffle"
		disabled={!queue.queueId}
		onclick={() => player.setShuffle(!queue.shuffled)}
	>
		<Icon name="shuffle" size={18} />
	</button>
	<button
		type="button"
		class:on={queue.repeat !== 'off'}
		aria-label="Repeat {queue.repeat}"
		title="Repeat {queue.repeat}"
		disabled={!queue.queueId}
		onclick={() => player.setRepeat(NEXT_REPEAT[queue.repeat])}
	>
		<Icon name={queue.repeat === 'one' ? 'repeatOne' : 'repeat'} size={18} />
	</button>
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
		place-items: center;
		width: 34px;
		height: 34px;
		border: 0;
		border-radius: 50%;
		background: transparent;
		color: var(--muted);
		cursor: pointer;
	}

	button:hover:not(:disabled) {
		color: var(--text);
		background: var(--surface-hover);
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
