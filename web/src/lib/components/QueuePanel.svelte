<script lang="ts">
	import { shell } from '$lib/shell.svelte';
	import { placing } from '$lib/queueing.svelte';
	import Panel from './Panel.svelte';
	import QueueBody from './QueueBody.svelte';
	import type { QueueTab } from '$lib/queue/tabs';
	import QueueSwitcher from './QueueSwitcher.svelte';
	import QueueTabs, { TABPANEL, tabId } from './QueueTabs.svelte';

	// The account's queue beside the page: what is coming (the Queue tab) and what has played, with
	// the switcher between it and the kept queues in the header's corner, where a Close button would
	// be: the player's Queue button and Escape close it. The player bar has Shuffle and Repeat.

	const TABS: readonly QueueTab[] = ['upNext', 'history'];
	let tab = $state<QueueTab>('upNext');
	// Choosing where something goes happens in Up Next, so show it.
	$effect(() => {
		if (placing.what) tab = 'upNext';
	});
</script>

{#if shell.panel === 'queue'}
	<Panel title="Queue" closeButton={false} onclose={() => shell.close()}>
		{#snippet tools()}<QueueSwitcher />{/snippet}
		<div class="queue">
			<div class="bar">
				<QueueTabs tabs={TABS} selected={tab} onselect={(t) => (tab = t)} />
			</div>
			<div class="tabpanel" id={TABPANEL} role="tabpanel" aria-labelledby={tabId(tab)}>
				<QueueBody --queue-gutter="var(--panel-gutter)" {tab} />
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
		min-width: 0;
	}

	.tabpanel {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
	}
</style>
