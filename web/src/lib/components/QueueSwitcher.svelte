<script module lang="ts">
	/**
	 * The order the switcher steps through the queues in, kept while the app is open, so closing
	 * and opening the panel, or the phone's player, finds each queue where it was.
	 */
	let order: string[] = [];
</script>

<script lang="ts">
	import { untrack } from 'svelte';
	import type { KeptQueue } from '$lib/api/types';
	import { controls } from '$lib/controls.svelte';
	import { queue } from '$lib/queue/client.svelte';
	import { KeptView, type Describable } from '$lib/queue/kept-view.svelte';
	import { ringOf, ringOrder } from '$lib/queue/ring';
	import { toast } from '$lib/toast.svelte';
	import { viewport } from '$lib/viewport.svelte';
	import Icon from './Icon.svelte';
	import KeptQueues from './KeptQueues.svelte';
	import Popover from './menu/Popover.svelte';
	import QueueLabel from './QueueLabel.svelte';

	// Switching between the account's queues (`requirements/queue.md` §6), beside the queue's
	// heading: a dropdown naming what the active queue came from, which shows that queue over the
	// kept ones to restore or delete, between Previous and Next, which restore the queue before or
	// after the active one in the switcher's order (`ringOrder`) at one press, to go back and forth
	// fast.

	const view = new KeptView();
	let open = $state(false);
	let button = $state<HTMLButtonElement>();

	const kept = $derived(queue.kept ?? []);
	const ring = $derived.by(() => {
		order = ringOrder(order, queue.queueId, kept);
		return ringOf(order, queue.queueId, kept);
	});
	const at = $derived(queue.queueId ? ring.indexOf(queue.queueId) : -1);
	const entry = (id: string | undefined) => kept.find((k) => k.queueId === id);
	const previous = $derived(at > 0 ? entry(ring[at - 1]) : undefined);
	const next = $derived(entry(ring[at + 1]));

	/**
	 * The active queue as far as its context's name is looked up, in the library of what plays;
	 * no song of its own is looked up.
	 */
	const active = $derived<Describable | null>(
		queue.queueId && queue.context
			? {
					context: queue.context,
					current: controls.libraryId ? { libraryId: controls.libraryId, trackId: null } : undefined
				}
			: null
	);
	const label = $derived(active ? view.from(active) : queue.queueId ? 'This queue' : 'No queue');

	// Only what is shown is looked up: the active queue's context and the two a press would restore.
	$effect(() => {
		const shown = [active, previous, next].filter((e): e is Describable => !!e);
		untrack(() => void view.describe(shown));
	});

	/** Restores `to`, saying why where it did not happen. */
	async function step(to: KeptQueue) {
		if (!(await view.restore(to)) && view.problem) toast(view.problem);
	}
</script>

<div class="switcher" class:phone={viewport.phone} role="group" aria-label="Switch queue">
	<button
		type="button"
		class="step"
		aria-label={previous ? `Previous queue, ${view.from(previous)}` : 'Previous queue'}
		title="Previous queue"
		disabled={!previous || view.restoring !== null}
		onclick={() => previous && step(previous)}
	>
		<Icon name="back" size={16} />
	</button>
	<button
		bind:this={button}
		type="button"
		class="pick"
		aria-expanded={open}
		aria-label="Queues, now {label}"
		title="Switch queue"
		onclick={() => (open = !open)}
	>
		<span class="label">{label}</span>
		<Icon name="chevron" size={14} />
	</button>
	<button
		type="button"
		class="step"
		aria-label={next ? `Next queue, ${view.from(next)}` : 'Next queue'}
		title="Next queue"
		disabled={!next || view.restoring !== null}
		onclick={() => next && step(next)}
	>
		<Icon name="forward" size={16} />
	</button>
</div>

{#if open && button}
	<Popover anchor={button} label="Queues" onclose={() => (open = false)}>
		<div class="queues" class:phone={viewport.phone}>
			{#if queue.queueId}
				<!-- Where the user is now, so the list below reads as where else they could be. -->
				<div class="now" aria-current="true">
					<QueueLabel
						track={controls.track}
						seed={queue.queueId}
						name={label}
						upNext={queue.counts.upNext}
					/>
					<span class="mark" title="The current queue"><Icon name="check" size={18} /></span>
				</div>
			{/if}
			<KeptQueues onrestored={() => (open = false)} />
		</div>
	</Popover>
{/if}

<style>
	.switcher {
		display: flex;
		align-items: center;
		gap: 2px;
		min-width: 0;
	}

	.step {
		display: grid;
		flex: none;
		place-items: center;
		width: 28px;
		height: 28px;
		border: 0;
		border-radius: 50%;
		background: transparent;
		color: var(--muted);
		cursor: pointer;
	}

	.pick {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		min-width: 0;
		height: 28px;
		padding: 0 var(--space-2) 0 var(--space-3);
		border: 0;
		border-radius: 14px;
		background: var(--fill);
		color: var(--text);
		font: inherit;
		font-size: 13px;
		font-weight: 500;
		cursor: pointer;
	}

	@media (hover: hover) {
		.step:hover:not(:disabled),
		.pick:hover {
			background: var(--fill-hover);
			color: var(--text);
		}
	}

	/* A thumb's size, as the phone player's other controls. */
	.phone .step {
		width: 44px;
		height: 44px;
	}

	.phone .pick {
		height: 44px;
		border-radius: 22px;
	}

	.pick[aria-expanded='true'] {
		background: var(--fill-hover);
	}

	.step:disabled {
		opacity: 0.4;
		cursor: default;
	}

	.step:focus-visible,
	.pick:focus-visible {
		outline: var(--focus-ring);
		outline-offset: 1px;
	}

	.label {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* The kept list scrolls inside the dropdown, which a sheet on a phone fills across. */
	.queues {
		display: flex;
		flex-direction: column;
		width: 340px;
		max-width: calc(100vw - 2 * var(--space-4));
		max-height: min(520px, 66vh);
		padding: var(--space-1);
	}

	.now {
		display: flex;
		flex: none;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-m);
		background: var(--accent-wash);
	}

	.mark {
		display: grid;
		color: var(--accent);
	}

	.queues.phone {
		width: 100%;
		max-width: none;
		padding: 0;
	}
</style>
