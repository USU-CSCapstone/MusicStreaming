<script lang="ts">
	import { untrack } from 'svelte';
	import type { KeptQueue } from '$lib/api/types';
	import { queue } from '$lib/queue/client.svelte';
	import { since } from '$lib/queue/kept';
	import { KeptView } from '$lib/queue/kept-view.svelte';
	import Icon from './Icon.svelte';
	import QueueLabel from './QueueLabel.svelte';

	// The account's kept queues, the ones a start or a restore replaced after they were adjusted
	// (`requirements/queue.md` §6), in the queue switcher's dropdown, under the day each was last
	// active. The list is the device's (`QueueClient.kept`), online and offline: the queue worker
	// keeps it from the server's and from the queues replaced here. Pressing one makes it the active
	// queue at once and plays it here where it was left; deleting is one press, a change the log
	// sends in its turn with the queue's others.

	let { onrestored }: { onrestored?: () => void } = $props();

	/** How many entries are drawn, and added by each "Show more". */
	const STEP = 50;

	/** How many entries are drawn. */
	let shown = $state(STEP);
	const view = new KeptView();

	const items = $derived(queue.kept ?? []);
	const drawn = $derived(items.slice(0, shown));

	// Only the entries drawn are followed: what `describe` reads and learns is not.
	$effect(() => {
		const entries = drawn;
		untrack(() => void view.describe(entries));
	});

	/** Restores `entry`, and tells the caller it was. */
	async function restore(entry: KeptQueue) {
		if (await view.restore(entry)) onrestored?.();
	}

	/**
	 * Deletes `entry` here at once and gives the delete to the log, online or not; one the server
	 * refuses, as the active queue, is told by the log and shows again.
	 */
	function remove(entry: KeptQueue) {
		view.problem = '';
		queue.deleteKept(entry.queueId);
	}
</script>

<div class="kept">
	{#if view.problem}
		<div class="problem" role="alert">
			<span>{view.problem}</span>
			<button type="button" aria-label="Dismiss" onclick={() => (view.problem = '')}>
				<Icon name="close" size={14} />
			</button>
		</div>
	{/if}
	{#if queue.kept === null}
		<p class="muted note">Loading…</p>
	{:else if items.length === 0}
		<p class="muted note">
			Queues you leave behind are kept here for 30 days, to go back to where you were.
		</p>
	{:else}
		<ul aria-label="Kept queues">
			{#each drawn as entry, i (entry.queueId)}
				{@const when = since(entry.lastActive)}
				<li>
					{#if i === 0 || since(drawn[i - 1].lastActive) !== when}
						<h3 class="when muted">{when}</h3>
					{/if}
					<div class="row">
						<button
							type="button"
							class="restore"
							disabled={view.restoring !== null}
							aria-busy={view.restoring === entry.queueId}
							aria-label={view.restoreLabel(entry)}
							onclick={() => restore(entry)}
						>
							<QueueLabel
								track={view.track(entry)}
								seed={entry.queueId}
								name={view.from(entry)}
								upNext={entry.upNext}
								play
							/>
						</button>
						<button
							type="button"
							class="delete"
							aria-label="Delete {view.playing(entry)}, {view.from(entry)}"
							title="Delete this queue"
							onclick={() => remove(entry)}
						>
							<Icon name="trash" size={16} />
						</button>
					</div>
				</li>
			{/each}
		</ul>
		{#if items.length > shown}
			<button type="button" class="retry" onclick={() => (shown += STEP)}>Show more</button>
		{/if}
		<p class="muted note end">A queue is kept for 30 days after you last play it.</p>
	{/if}
</div>

<style>
	.kept {
		display: flex;
		flex: 1;
		flex-direction: column;
		gap: var(--space-2);
		min-height: 0;
		overflow-y: auto;
	}

	ul {
		display: flex;
		flex-direction: column;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	/* The day a run of queues was last active, over the first of them. */
	.when {
		padding: var(--space-3) var(--space-3) var(--space-1);
		font-size: 12px;
		font-weight: 600;
	}

	.row {
		position: relative;
		border-radius: var(--radius-m);
	}

	.restore {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		width: 100%;
		min-height: 60px;
		/* Its end is Delete's, which lies over it. */
		padding: var(--space-2) 48px var(--space-2) var(--space-3);
		border: 0;
		border-radius: var(--radius-m);
		background: transparent;
		color: var(--text);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.restore:disabled {
		opacity: 0.6;
		cursor: default;
	}

	.delete {
		position: absolute;
		inset-block-start: calc(50% - 18px);
		inset-inline-end: var(--space-1);
		display: grid;
		place-items: center;
		width: 36px;
		height: 36px;
		border: 0;
		border-radius: 50%;
		background: transparent;
		color: var(--muted);
		cursor: pointer;
	}

	/* With a pointer, a row's Delete waits until the row is pointed at or focused, so the list reads
	   as queues and not as a column of bins. */
	@media (hover: hover) {
		.delete {
			opacity: 0;
		}

		.row:hover .delete,
		.row:has(:focus-visible) .delete {
			opacity: 1;
		}

		.row:hover {
			background: var(--fill-hover);
		}

		.row:hover .restore:not(:disabled) {
			--play: 1;
		}

		.delete:hover {
			background: var(--fill-hover);
			color: var(--danger);
		}
	}

	.restore:focus-visible {
		--play: 1;
	}

	.note {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: var(--space-2);
		margin: 0;
		padding: var(--space-3);
		font-size: 14px;
	}

	.note.end {
		font-size: 12px;
	}

	.retry {
		align-self: flex-start;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
		background: transparent;
		color: var(--text);
		font: inherit;
		font-size: 14px;
		cursor: pointer;
	}

	.problem {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--danger);
		border-radius: var(--radius-m);
		color: var(--danger);
		font-size: 13px;
	}

	.problem span {
		flex: 1;
	}

	.problem button {
		display: grid;
		place-items: center;
		width: 24px;
		height: 24px;
		border: 0;
		border-radius: 50%;
		background: transparent;
		color: inherit;
		cursor: pointer;
	}
</style>
