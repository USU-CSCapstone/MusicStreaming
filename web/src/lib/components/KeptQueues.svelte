<script lang="ts">
	import { untrack } from 'svelte';
	import type { KeptQueue } from '$lib/api/types';
	import { plural } from '$lib/format';
	import { queue } from '$lib/queue/client.svelte';
	import { ago } from '$lib/queue/kept';
	import { KeptView } from '$lib/queue/kept-view.svelte';
	import Icon from './Icon.svelte';

	// The account's kept queues, the ones a start or a restore replaced after they were adjusted
	// (`requirements/queue.md` §6): each is named as the queue's switcher names a queue, by what it
	// came from, over what it was playing, how much is up next and when it was last active. The list is the device's (`QueueClient.kept`), online and offline: the queue
	// worker keeps it from the server's and from the queues replaced here. Restoring one makes it the
	// active queue at once and plays it here where it was left; deleting is one press, a change the
	// log sends in its turn with the queue's others.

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

	/** Restores `entry`, and tells the panel it was. */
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
			{#each drawn as entry (entry.queueId)}
				<li>
					<button
						type="button"
						class="restore"
						disabled={view.restoring !== null}
						aria-busy={view.restoring === entry.queueId}
						onclick={() => restore(entry)}
					>
						<span class="title"><span class="sr">Restore </span>{view.from(entry)}</span>
						<span class="muted detail">{view.playing(entry)}</span>
						<span class="muted detail tabular">
							{plural(entry.upNext, 'song')} up next ·
							<time datetime={entry.lastActive}>{ago(entry.lastActive)}</time>
						</span>
					</button>
					<button
						type="button"
						class="delete"
						aria-label="Delete {view.playing(entry)}, {view.from(entry)}"
						title="Delete"
						onclick={() => remove(entry)}
					>
						<Icon name="trash" size={16} />
					</button>
				</li>
			{/each}
		</ul>
		{#if items.length > shown}
			<button type="button" class="retry" onclick={() => (shown += STEP)}>Show more</button>
		{/if}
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

	li {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		min-height: 64px;
	}

	/* The hidden "Restore" is placed against its button, not whatever box above the list is
	   positioned, which it would stretch with room to scroll into. */
	.restore {
		position: relative;
		display: flex;
		flex: 1;
		flex-direction: column;
		align-items: flex-start;
		gap: 2px;
		min-width: 0;
		padding: var(--space-2) var(--space-3);
		border: 0;
		border-radius: var(--radius-m);
		background: transparent;
		color: var(--text);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.restore:hover:not(:disabled) {
		background: var(--fill-hover);
	}

	.restore:disabled {
		opacity: 0.6;
		cursor: default;
	}

	.title,
	.detail {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.sr {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	.detail {
		font-size: 13px;
	}

	.delete {
		display: grid;
		place-items: center;
		flex-shrink: 0;
		width: 40px;
		height: 40px;
		border: 0;
		border-radius: 50%;
		background: transparent;
		color: var(--muted);
		cursor: pointer;
	}

	.delete:hover {
		background: var(--fill-hover);
		color: var(--danger);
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
