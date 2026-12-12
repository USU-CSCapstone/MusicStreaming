<script lang="ts">
	import { shell } from '$lib/shell.svelte';
	import { placing } from '$lib/queueing.svelte';
	import Panel from './Panel.svelte';
	import QueueBody from './QueueBody.svelte';
	import type { QueueTab } from '$lib/queue/tabs';
	import QueueTabs, { TABPANEL, tabId } from './QueueTabs.svelte';

	// The account's queue beside the page: what is coming, what has played, and the kept queues.
	// Kept queues are a third tab, so they are reached the same way at every width, by touch, mouse
	// and keyboard, and sit beside the queue they were once the active one of. The player bar has
	// Shuffle and Repeat.

	const TABS: readonly QueueTab[] = ['upNext', 'history', 'kept'];
	let tab = $state<QueueTab>('upNext');
	// Choosing where something goes happens in Up Next, so show it.
	$effect(() => {
		if (placing.what) tab = 'upNext';
	});
</script>

{#if shell.panel === 'queue'}
	<Panel title="Queue" onclose={() => shell.close()}>
		<div class="queue">
			<div class="bar">
				<QueueTabs tabs={TABS} selected={tab} onselect={(t) => (tab = t)} />
			</div>
			<div class="tabpanel" id={TABPANEL} role="tabpanel" aria-labelledby={tabId(tab)}>
				<QueueBody --queue-gutter="var(--panel-gutter)" {tab} onrestored={() => (tab = 'upNext')} />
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
