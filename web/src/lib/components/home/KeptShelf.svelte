<script lang="ts">
	import { untrack } from 'svelte';
	import { queue } from '$lib/queue/client.svelte';
	import { KeptView } from '$lib/queue/kept-view.svelte';
	import QueueLabel from '../QueueLabel.svelte';
	import Shelf from '../collection/Shelf.svelte';

	/**
	 * The newest of the account's kept queues, each named by what it came from over how much is
	 * left and the song it stopped on, on a card of its own shape so that it is not taken for an
	 * album; pressing one makes it the active queue and plays it here where it was left. Without
	 * any kept queue there is no shelf. All of them list in the Queue panel's Kept tab.
	 */

	/** How many cards the shelf draws. */
	const SHOWN = 12;

	const view = new KeptView();
	const entries = $derived((queue.kept ?? []).slice(0, SHOWN));

	$effect(() => {
		const drawn = entries;
		untrack(() => void view.describe(drawn));
	});
</script>

{#if entries.length > 0}
	<Shelf title="Your queues" note="Pick up where you left off">
		{#each entries as entry (entry.queueId)}
			<li class="queue">
				<button
					type="button"
					aria-label={view.restoreLabel(entry)}
					disabled={view.restoring !== null}
					aria-busy={view.restoring === entry.queueId}
					onclick={() => view.restore(entry)}
				>
					<QueueLabel
						track={view.track(entry)}
						seed={entry.queueId}
						name={view.from(entry)}
						upNext={entry.upNext}
						size={60}
						play
					/>
				</button>
			</li>
		{/each}
	</Shelf>
	{#if view.problem}
		<p class="problem" role="alert">{view.problem}</p>
	{/if}
{/if}

<style>
	/* Wider than the shelf's tiles, and low: a card to press, not a cover to open. */
	li.queue {
		flex-basis: 288px;
		padding: var(--space-1) var(--space-2);
	}

	button {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		width: 100%;
		padding: 10px;
		border: 1px solid var(--line);
		border-radius: var(--radius-l);
		background: var(--material-content);
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	button:focus-visible {
		--play: 1;
	}

	@media (hover: hover) {
		button:hover:not(:disabled) {
			--play: 1;
			background: var(--surface-hover);
		}
	}

	button:disabled {
		opacity: 0.6;
		cursor: default;
	}

	.problem {
		margin: var(--space-2) 0 0;
		color: var(--danger);
		font-size: 13px;
	}

	@media (max-width: 767px) {
		li.queue {
			flex-basis: 256px;
		}
	}
</style>
