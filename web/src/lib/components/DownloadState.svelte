<script lang="ts">
	// What the device holds of one entity, in the one vocabulary wherever it appears
	// (`requirements/offline.md` §10): a small icon, with its words beside it where there is room.
	// The words are always there for a screen reader and are not a live region, so a refresh does
	// not chatter; nothing at all is shown for an entity that is not downloaded.
	import type { DownloadStatus } from '$lib/catalog/protocol';
	import { plural } from '$lib/format';
	import { downloadWord } from '$lib/downloads/states.svelte';
	import Icon from './Icon.svelte';

	let { status, text = false }: { status?: DownloadStatus; text?: boolean } = $props();

	const word = $derived(status ? downloadWord(status) : 'none');
	const label = $derived.by(() => {
		if (!status) return '';
		switch (word) {
			case 'downloaded':
				return status.unplayable > 0
					? `Downloaded, but ${plural(status.unplayable, 'song')} can’t be played on this device`
					: 'Downloaded';
			case 'partial':
				return `Partly downloaded: ${status.wanted} of ${plural(status.total, 'song')}`;
			case 'downloading':
				return 'Downloading';
			default:
				return 'Waiting to download';
		}
	});
</script>

{#if word !== 'none'}
	<span class="state {word}" class:warn={status && status.unplayable > 0} title={label}>
		<Icon
			name={word === 'queued' ? 'clock' : word === 'downloaded' ? 'check' : 'download'}
			size={13}
		/>
		<span class:visually-hidden={!text}>{label}</span>
	</span>
{/if}

<style>
	.state {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		flex-shrink: 0;
		color: var(--text-muted);
		font-size: 12px;
		font-weight: 500;
	}

	.downloaded,
	.downloading {
		color: var(--accent);
	}

	.warn {
		color: var(--text-muted);
	}

	.downloading :global(svg) {
		animation: fetching 1.2s ease-in-out infinite;
	}

	@keyframes fetching {
		50% {
			opacity: 0.35;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.downloading :global(svg) {
			animation: none;
		}
	}
</style>
