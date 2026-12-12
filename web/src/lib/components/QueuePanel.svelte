<script lang="ts">
	import { shell } from '$lib/shell.svelte';
	import { queue } from '$lib/queue/client.svelte';
	import { placing } from '$lib/queueing.svelte';
	import { viewport } from '$lib/viewport.svelte';
	import type { Refusal } from '$lib/queue/protocol';
	import Icon from './Icon.svelte';
	import KeptQueues from './KeptQueues.svelte';
	import Panel from './Panel.svelte';
	import Modes from './player/Modes.svelte';
	import QueueList from './QueueList.svelte';

	// The account's queue: what is coming and what has played. It shows and edits the account's
	// queue, whichever device plays it (`requirements/queue.md` §2, §7). On a phone it also has
	// Shuffle and Repeat, which the phone's player bar has no room for; elsewhere the bar has them.
	// Kept queues are a third tab, so they are reached the same way at every width, by touch, mouse
	// and keyboard, and sit beside the queue they were once the active one of.

	const tabs = [
		{ id: 'upNext', label: 'Up Next' },
		{ id: 'history', label: 'History' },
		{ id: 'kept', label: 'Kept' }
	] as const;
	let tab = $state<'upNext' | 'history' | 'kept'>('upNext');
	// Choosing where something goes happens in Up Next, so show it; closing the panel gives the choice up.
	$effect(() => {
		if (placing.what) tab = 'upNext';
	});
	$effect(() => {
		if (shell.panel !== 'queue') placing.what = null;
	});
	const count = $derived({ upNext: queue.counts.upNext, history: queue.counts.history });
	/** A tab's count in a few characters ("500K"), so the tabs fit the narrowest panel. */
	const compact = new Intl.NumberFormat(undefined, { notation: 'compact' });

	/** Left and Right, Home and End move between the tabs, as a tab list does. */
	function onkeydown(e: KeyboardEvent) {
		const keys: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, Home: -2, End: 2 };
		const step = keys[e.key];
		if (step === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
		e.preventDefault();
		const at = tabs.findIndex((t) => t.id === tab);
		const to = Math.abs(step) === 2 ? (step < 0 ? 0 : tabs.length - 1) : at + step;
		tab = tabs[(to + tabs.length) % tabs.length].id;
		document.getElementById(`queue-tab-${tab}`)?.focus();
	}

	/** What a refusal's code means to the person whose edit it was. */
	const WHY: Record<string, string> = {
		anchor_gone: 'That spot has changed: the song it was beside has played or been removed.',
		play_gone: 'That song is no longer in History.',
		superseded: 'A different queue was started, so this change did not apply.',
		lost: 'The server no longer has that queue, so this change did not apply.',
		no_queue: 'There is no queue to change.'
	};

	/** The refusal the person has closed, so it shows again only for a later one. */
	let dismissed = $state<Refusal | null>(null);
	const refusal = $derived(queue.refusal && queue.refusal !== dismissed ? queue.refusal : null);
</script>

{#if shell.panel === 'queue'}
	<Panel title="Queue" onclose={() => shell.close()}>
		<div class="queue">
			<div class="bar">
				<div class="tabs" role="tablist" aria-label="Queue" tabindex="-1" {onkeydown}>
					{#each tabs as { id, label } (id)}
						<!-- The name carries the exact count; the tab shows it short. -->
						<button
							type="button"
							role="tab"
							id="queue-tab-{id}"
							aria-label={id === 'kept' ? undefined : `${label} ${count[id].toLocaleString()}`}
							aria-selected={tab === id}
							aria-controls="queue-tabpanel"
							tabindex={tab === id ? 0 : -1}
							onclick={() => (tab = id)}
						>
							{label}
							{#if id !== 'kept'}
								<span class="muted tabular">{compact.format(count[id])}</span>
							{/if}
						</button>
					{/each}
				</div>
				{#if viewport.phone}<Modes />{/if}
			</div>
			{#if refusal}
				<div class="refusal" role="alert">
					<span>{WHY[refusal.code] ?? refusal.message}</span>
					<button type="button" aria-label="Dismiss" onclick={() => (dismissed = refusal)}>
						<Icon name="close" size={14} />
					</button>
				</div>
			{/if}
			<div class="tabpanel" id="queue-tabpanel" role="tabpanel" aria-labelledby="queue-tab-{tab}">
				{#key tab}
					{#if tab === 'kept'}
						<KeptQueues onrestored={() => (tab = 'upNext')} />
					{:else}
						<QueueList --queue-gutter="var(--panel-gutter)" {tab} />
					{/if}
				{/key}
			</div>
		</div>
	</Panel>
{/if}

<style>
	.queue {
		display: flex;
		flex-direction: column;
		height: 100%;
		gap: var(--space-3);
	}

	.bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
	}

	/* The tabs as one segmented control on the panel's material. */
	.tabs {
		display: flex;
		min-width: 0;
		gap: 2px;
		padding: 3px;
		border-radius: var(--radius-m);
		background: var(--material-content);
		box-shadow: inset 0 0 0 1px var(--line);
	}

	.tabs button {
		display: inline-flex;
		min-width: 0;
		padding: 5px var(--space-2);
		border: 0;
		border-radius: var(--radius-s);
		background: transparent;
		color: var(--muted);
		font: inherit;
		font-size: 13px;
		font-weight: 500;
		white-space: nowrap;
		cursor: pointer;
	}

	.tabs button:hover {
		color: var(--text);
	}

	.tabs button[aria-selected='true'] {
		background: var(--accent-soft);
		color: var(--accent);
	}

	.tabs button:focus-visible {
		outline: var(--focus-ring);
		outline-offset: -2px;
	}

	/* A count that does not fit ends in an ellipsis; the label beside it stays whole. */
	.tabs .tabular {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		margin-inline-start: var(--space-1);
		font-size: 12px;
		font-weight: 400;
	}

	.tabpanel {
		display: flex;
		flex: 1;
		flex-direction: column;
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
