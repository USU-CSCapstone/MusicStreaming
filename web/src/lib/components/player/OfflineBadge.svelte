<script lang="ts">
	import { connectivity } from '$lib/connectivity.svelte';

	// What the connectivity indicator says: offline, or working offline by choice
	// (`requirements/offline.md` §7). Always rendered, so a screen reader announces the change;
	// empty, it takes no room.
</script>

<span class="offline" class:chosen={connectivity.workOffline} role="status"
	>{connectivity.label}</span
>

<style>
	.offline {
		flex: none;
		margin-inline-end: var(--space-2);
		padding: 2px var(--space-2);
		border: 1px solid var(--danger);
		border-radius: var(--radius-s);
		color: var(--danger);
		font-size: 12px;
		white-space: nowrap;
	}

	.offline:empty {
		display: none;
	}

	/* Chosen, not a fault. */
	.offline.chosen {
		border-color: var(--line);
		color: var(--muted);
	}
</style>
