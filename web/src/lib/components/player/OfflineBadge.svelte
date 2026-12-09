<script lang="ts">
	import { connectivity } from '$lib/connectivity.svelte';

	// What the connectivity indicator says: offline, or working offline by choice
	// (`requirements/offline.md` §7). Always rendered, so a screen reader announces the change;
	// empty, it takes no room. In a bar narrower than 900px, where there is no room for words, it is
	// a dot, and the words stay as its title and for screen readers.
	const label = $derived(connectivity.label);
</script>

<span
	class="offline"
	class:chosen={connectivity.workOffline}
	class:empty={!label}
	role="status"
	aria-label={label || undefined}
	title={label || undefined}><span class="words">{label}</span></span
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

	.offline.empty {
		display: none;
	}

	/* Chosen, not a fault. */
	.offline.chosen {
		border-color: var(--line);
		color: var(--muted);
	}
	/* A dot with its words hidden from the eye only. A phone's row keeps the words. */
	@media (min-width: 768px) {
		@container player-bar (width < 900px) {
			.offline {
				width: 10px;
				height: 10px;
				padding: 0;
				border: 0;
				border-radius: 50%;
				background: var(--danger);
			}

			.offline.chosen {
				background: var(--muted);
			}

			.words {
				position: absolute;
				width: 1px;
				height: 1px;
				overflow: hidden;
				clip-path: inset(50%);
			}
		}
	}
</style>
