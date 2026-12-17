<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { Card } from '$lib/cards';
	import CardTile from './CardTile.svelte';

	/**
	 * A titled region with its tiles, from `cards` and then `children`, in one row that scrolls
	 * sideways, and a link to all of them.
	 */
	let {
		title,
		cards = [],
		more,
		children
	}: {
		title: string;
		cards?: Card[];
		/** Where all of them are, which shows a "Show all" link. */
		more?: string;
		/** Tiles of its own, after those of `cards`. */
		children?: Snippet;
	} = $props();

	const heading = $props.id();
</script>

<section aria-labelledby={heading}>
	<header>
		<h2 id={heading}>{title}</h2>
		{#if more}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved by the caller -->
			<a href={more}>Show all</a>
		{/if}
	</header>
	<ul>
		{#each cards as card (card.id)}
			<CardTile {card} />
		{/each}
		{@render children?.()}
	</ul>
</section>

<style>
	section {
		margin-bottom: var(--space-6);
	}

	header {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--space-3);
	}

	h2 {
		margin: 0;
		font-size: 18px;
	}

	ul {
		display: flex;
		/* Each tile's own padding is the space between them, as in the grid. */
		gap: 0;
		/* The row runs to the window's edges, under the sidebar and the panel, and pads its track by
		   what the page keeps clear of them: its first tile lines up with the page, its last
		   scrolls fully into view, and focus and snapping bring a tile out from under them. */
		margin: 0 calc(-1 * var(--bleed-end, 0px)) 0 calc(-1 * var(--bleed-start, 0px));
		padding: 0 var(--bleed-end, 0px) 0 var(--bleed-start, 0px);
		scroll-padding-inline: var(--bleed-start, 0px) var(--bleed-end, 0px);
		overflow-x: auto;
		/* Sideways rows show no scrollbar; they scroll by wheel, trackpad, touch and Tab. */
		scrollbar-width: none;
		list-style: none;
	}

	/* Every tile the same width: without a floor of 0, a long title or subtitle, which does not
	   wrap, would make its tile as wide as the words. */
	ul :global(li) {
		flex: 0 0 160px;
		min-width: 0;
	}
</style>
