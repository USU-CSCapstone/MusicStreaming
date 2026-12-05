<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { DownloadStatus } from '$lib/catalog/protocol';
	import AccountLink from './AccountLink.svelte';
	import DownloadState from './DownloadState.svelte';
	import ViewToggle from './ViewToggle.svelte';

	let {
		title,
		subtitle,
		toggle = false,
		held,
		actions
	}: {
		title: string;
		subtitle?: string;
		toggle?: boolean;
		/** What the device holds of what the page lists, said under the subtitle. */
		held?: DownloadStatus;
		/** The page's own actions, before the view toggle. */
		actions?: Snippet;
	} = $props();
</script>

<header>
	<div>
		<h1>{title}</h1>
		{#if subtitle}<p class="muted">{subtitle}</p>{/if}
		<DownloadState status={held} text />
	</div>
	<div class="actions">
		{@render actions?.()}
		{#if toggle}<ViewToggle />{/if}
		<!-- On a phone there is no sidebar, so the account is reached from here. -->
		<span class="account"><AccountLink /></span>
	</div>
</header>

<style>
	header {
		display: flex;
		align-items: flex-end;
		justify-content: space-between;
		gap: var(--space-4);
		margin-bottom: var(--space-5);
	}

	h1 {
		font-size: 28px;
		letter-spacing: -0.01em;
	}

	p {
		margin: var(--space-1) 0 0;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		align-items: center;
		/* What takes a line of its own, as a refused download's reason, ends under the buttons. */
		text-align: end;
		gap: var(--space-3);
	}

	.account {
		display: none;
	}

	@media (max-width: 767px) {
		.account {
			display: contents;
		}

		h1 {
			font-size: 24px;
		}
	}
</style>
