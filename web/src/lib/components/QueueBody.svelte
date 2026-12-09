<script module lang="ts">
	import type { Refusal } from '$lib/queue/protocol';

	/**
	 * The refusal the person has closed, so it shows again only for a later one: kept while the
	 * queue is not shown, so closing and opening it does not bring a closed one back.
	 */
	let dismissed = $state<Refusal | null>(null);
</script>

<script lang="ts">
	import { queue } from '$lib/queue/client.svelte';
	import { placing } from '$lib/queueing.svelte';
	import type { QueueTab } from './QueueTabs.svelte';
	import Icon from './Icon.svelte';
	import KeptQueues from './KeptQueues.svelte';
	import QueueList from './QueueList.svelte';

	// What a tab of the account's queue shows, whichever device plays it (`requirements/queue.md`
	// §2, §7), and why an edit did not stay: the queue panel's content, and the phone player's
	// below its tabs. Choosing where something goes happens in Up Next, so while this is shown the
	// choice stands; once it is gone (the panel closed, or Lyrics shown instead) the choice is given up.
	let { tab, onrestored }: { tab: QueueTab; onrestored: () => void } = $props();

	$effect(() => () => {
		placing.what = null;
	});

	/** What a refusal's code means to the person whose edit it was. */
	const WHY: Record<string, string> = {
		anchor_gone: 'That spot has changed: the song it was beside has played or been removed.',
		play_gone: 'That song is no longer in History.',
		superseded: 'A different queue was started, so this change did not apply.',
		lost: 'The server no longer has that queue, so this change did not apply.',
		no_queue: 'There is no queue to change.'
	};

	const refusal = $derived(queue.refusal && queue.refusal !== dismissed ? queue.refusal : null);
</script>

<div class="body">
	{#if refusal}
		<div class="refusal" role="alert">
			<span>{WHY[refusal.code] ?? refusal.message}</span>
			<button type="button" aria-label="Dismiss" onclick={() => (dismissed = refusal)}>
				<Icon name="close" size={14} />
			</button>
		</div>
	{/if}
	{#key tab}
		{#if tab === 'kept'}
			<KeptQueues {onrestored} />
		{:else}
			<QueueList {tab} />
		{/if}
	{/key}
</div>

<style>
	.body {
		display: flex;
		flex: 1;
		flex-direction: column;
		gap: var(--space-3);
		min-height: 0;
	}

	.refusal {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--danger);
		border-radius: var(--radius-m);
		color: var(--danger);
		font-size: 13px;
	}

	.refusal span {
		flex: 1;
	}

	.refusal button {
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
