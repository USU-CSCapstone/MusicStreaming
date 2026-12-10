<script module lang="ts">
	import type { PlayerTab } from '$lib/queue/tabs';

	/** The element id of tab `tab`, which its tab panel is labelled by. */
	export const tabId = (tab: PlayerTab) => `queue-tab-${tab}`;
	/** The element id of the tab panel the tabs control. */
	export const TABPANEL = 'queue-tabpanel';

	const LABEL: Record<PlayerTab, string> = {
		upNext: 'Queue',
		history: 'History',
		lyrics: 'Lyrics'
	};
</script>

<script lang="ts" generics="T extends PlayerTab">
	import { queue } from '$lib/queue/client.svelte';

	// The tab list "Queue", drawn as one segmented control like the search's scopes, its tabs
	// sharing the width: the queue panel's tabs, or the phone player's, which add Lyrics. Queue (Up
	// Next) and History show their counts in a few characters ("500K") so the tabs fit the
	// narrowest panel; each tab's name carries the exact count. Left and Right, Home and End move
	// between the tabs, as a tab list does.
	let {
		tabs,
		selected,
		onselect
	}: { tabs: readonly T[]; selected: T; onselect: (tab: T) => void } = $props();

	const count = $derived<Partial<Record<PlayerTab, number>>>({
		upNext: queue.counts.upNext,
		history: queue.counts.history
	});
	const compact = new Intl.NumberFormat(undefined, { notation: 'compact' });

	function onkeydown(e: KeyboardEvent) {
		const keys: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, Home: -2, End: 2 };
		const step = keys[e.key];
		if (step === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
		e.preventDefault();
		const at = tabs.indexOf(selected);
		const to = Math.abs(step) === 2 ? (step < 0 ? 0 : tabs.length - 1) : at + step;
		const tab = tabs[(to + tabs.length) % tabs.length];
		onselect(tab);
		document.getElementById(tabId(tab))?.focus();
	}
</script>

<div class="tabs" role="tablist" aria-label="Queue" tabindex="-1" {onkeydown}>
	{#each tabs as tab (tab)}
		{@const n = count[tab]}
		<button
			type="button"
			role="tab"
			id={tabId(tab)}
			aria-label={n === undefined ? undefined : `${LABEL[tab]} ${n.toLocaleString()}`}
			aria-selected={selected === tab}
			aria-controls={TABPANEL}
			tabindex={selected === tab ? 0 : -1}
			onclick={() => onselect(tab)}
		>
			{LABEL[tab]}
			{#if n !== undefined}
				<span class="muted tabular">{compact.format(n)}</span>
			{/if}
		</button>
	{/each}
</div>

<style>
	/* The tabs as one pill on a fill, the chosen one raised, as the search's scopes are. */
	.tabs {
		display: flex;
		flex: 1;
		min-width: 0;
		padding: 3px;
		border-radius: 18px;
		background: var(--fill);
	}

	button {
		display: inline-flex;
		flex: 1 1 0;
		align-items: center;
		justify-content: center;
		min-width: 0;
		min-height: 30px;
		padding: 0 var(--space-3);
		border: 0;
		border-radius: 15px;
		background: transparent;
		color: var(--muted);
		font: inherit;
		font-size: 13px;
		font-weight: 500;
		white-space: nowrap;
		cursor: pointer;
	}

	@media (hover: hover) {
		button:hover {
			color: var(--text);
		}
	}

	button[aria-selected='true'] {
		background: var(--overlay-solid);
		box-shadow: var(--shadow);
		color: var(--text);
	}

	button:focus-visible {
		outline: var(--focus-ring);
		outline-offset: -2px;
	}

	/* A count that does not fit ends in an ellipsis; the label beside it stays whole. */
	.tabular {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		margin-inline-start: var(--space-1);
		font-size: 12px;
		font-weight: 400;
	}
</style>
