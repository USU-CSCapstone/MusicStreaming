<script lang="ts">
	import { connectivity } from '$lib/connectivity.svelte';
	import { controls } from '$lib/controls.svelte';
	import { fullText } from '$lib/full-text';
	import { playback } from '$lib/playback.svelte';

	// The line that says why a command failed, or where the music plays when another device plays
	// it, or that nothing plays (`requirements/realtime.md` §2, §3, §6). Empty while this device
	// plays without fault.

	/**
	 * Where the music plays, when another device plays it; stopped, it plays nowhere. As the
	 * device list says it: a blip in the connection is not shown (`realtime.svelte.ts`).
	 */
	const where = $derived(
		!controls.remote || controls.stopped
			? null
			: connectivity.state !== 'online'
				? `Last on ${playback.deviceName}`
				: `On ${playback.deviceName}`
	);
</script>

{#if playback.error}
	<span class="status error" role="alert" title={playback.error}>{playback.error}</span>
{:else if where}
	<span class="status where" {@attach fullText}>{where}</span>
{:else if !controls.track}
	<span class="status muted">Nothing playing</span>
{/if}

<style>
	.status {
		min-width: 0;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.where,
	.error {
		font-size: 12px;
	}

	.where {
		color: var(--accent);
	}

	/* One line, so the 64px bar holds it; the title carries the whole text. */
	.error {
		color: var(--danger);
	}

	/* A phone's row grows to fit, so most of why shows, up to two lines. */
	@media (max-width: 767px) {
		.error {
			display: -webkit-box;
			-webkit-box-orient: vertical;
			-webkit-line-clamp: 2;
			line-clamp: 2;
			white-space: normal;
		}
	}
</style>
