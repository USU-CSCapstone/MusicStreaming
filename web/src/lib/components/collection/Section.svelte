<script lang="ts">
	import type { Snippet } from 'svelte';
	import { prefs, type CollectionView, type ViewKey } from '$lib/prefs.svelte';
	import ViewToggle from '../ViewToggle.svelte';

	/**
	 * A titled section of a page. Given a `kind`, it carries that kind's Cards/List toggle and
	 * hands the view the toggle shows to its content, so the two cannot disagree. Given an `href`
	 * the title links to it, and `actions` are the section's own buttons, before the toggle.
	 */
	let {
		title,
		count,
		kind,
		href,
		actions,
		children
	}: {
		title: string;
		/** How many there are in all, said beside the title. */
		count?: number;
		kind?: ViewKey;
		/** Where the title leads, which a link to the whole of the section is. */
		href?: string;
		actions?: Snippet;
		children: Snippet<[view: CollectionView]>;
	} = $props();

	const heading = $props.id();
</script>

<section aria-labelledby={heading}>
	<header>
		<div class="title">
			<h2 id={heading}>
				{#if href}
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved by the caller -->
					<a {href}>{title}</a>
				{:else}
					{title}
				{/if}
			</h2>
			{#if count !== undefined}<span class="count muted">{count.toLocaleString()}</span>{/if}
		</div>
		<div class="controls">
			{@render actions?.()}
			{#if kind}<ViewToggle {kind} />{/if}
		</div>
	</header>
	{@render children(kind ? prefs.viewOf(kind) : 'grid')}
</section>

<style>
	section {
		margin-bottom: var(--space-6);
	}

	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		margin-bottom: var(--space-4);
	}

	.title {
		display: flex;
		align-items: baseline;
		gap: var(--space-2);
	}

	.controls {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}

	h2 {
		margin: 0;
		font-size: 20px;
	}

	h2 a {
		color: inherit;
		text-decoration: none;
	}

	h2 a:hover {
		text-decoration: underline;
	}
</style>
