<script lang="ts">
	// Beside a song the device cannot stream, in a list's row or a search's top result: the note for
	// a song the server lost, or for one the library has that the device lacks.
	import { lostNote } from '$lib/downloads/availability';

	let { absent = false }: { absent?: boolean } = $props();
</script>

<span class="badge" class:absent>{absent ? 'Not on this device' : lostNote}</span>

<style>
	.badge {
		flex-shrink: 0;
		padding: 0 6px;
		border-radius: 4px;
		background: var(--surface-2);
		font-size: 11px;
		line-height: 18px;
	}

	.badge.absent {
		border: 1px dashed var(--text-muted);
		background: none;
	}
</style>
