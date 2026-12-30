<script lang="ts">
	import type { Snippet } from 'svelte';
	import { prefs, type CollectionView, type ViewKey } from '$lib/prefs.svelte';
	import ViewToggle from '../ViewToggle.svelte';

	/**
	 * A titled section of a detail page. Given a `kind`, it carries that kind's Cards/List toggle and
	 * hands the view the toggle shows to its content, so the two cannot disagree.
	 */
	let {
		title,
		count,
		kind,
		children
	}: {
		title: string;
		/** How many there are in all, said beside the title. */
		count?: number;
		kind?: ViewKey;
		children: Snippet<[view: CollectionView]>;
	} = $props();

	const heading = $props.id();
</script>

<section aria-labelledby={heading}>
	<header>
		<div class="title">
			<h2 id={heading}>{title}</h2>
			{#if count !== undefined}<span class="count muted">{count.toLocaleString()}</span>{/if}
		</div>
		{#if kind}<ViewToggle {kind} />{/if}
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

	h2 {
		margin: 0;
		font-size: 20px;
	}
</style>
