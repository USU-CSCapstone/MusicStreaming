<script lang="ts">
	import type { Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import Icon from '../Icon.svelte';
	import PageHeader from '../PageHeader.svelte';

	/**
	 * One settings section: its title, and a line under it, over a body of a readable width. On a
	 * phone, which has no settings nav beside it, a link above leads back to the Settings hub.
	 */
	let { title, subtitle, children }: { title: string; subtitle?: string; children: Snippet } =
		$props();
</script>

<svelte:head><title>{title} · Settings · Jewelcase</title></svelte:head>

<a class="back" href={resolve('/settings')}><Icon name="back" size={18} />Settings</a>
<PageHeader {title} {subtitle} />
<div class="body">{@render children()}</div>

<style>
	.back {
		display: none;
	}

	/* An installed app on an iPhone has no Back of the system's to return by. */
	@media (max-width: 767px) {
		.back {
			display: inline-flex;
			align-items: center;
			gap: var(--space-1);
			min-height: 44px;
			margin-left: calc(-1 * var(--space-1));
			padding-right: var(--space-2);
			color: var(--accent);
			font-weight: 500;
		}

		.back:hover {
			text-decoration: none;
		}
	}

	.body {
		display: flex;
		flex-direction: column;
		gap: var(--space-6);
		max-width: 640px;
	}
</style>
