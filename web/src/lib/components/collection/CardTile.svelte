<script lang="ts">
	import { page } from '$app/state';
	import { contextMenu } from '$lib/actions/context-menu';
	import { cardTarget } from '$lib/actions/target';
	import { cardAdding } from '$lib/adding.svelte';
	import type { Card } from '$lib/cards';
	import { canDrag, drop, lift } from '$lib/dragging';
	import { shownInView } from '$lib/downloads/shown.svelte';
	import { states } from '$lib/downloads/states.svelte';
	import { fullText } from '$lib/full-text';
	import Artwork from '../Artwork.svelte';
	import DownloadState from '../DownloadState.svelte';
	import CardPlay from './CardPlay.svelte';

	/**
	 * A card as a tile: its artwork, title and subtitle as one link to its page. Pointing at it or
	 * focusing it grows it and shows Play over the artwork; a touch shows neither, so a tap opens
	 * it and a hold opens its menu, as a right-click or the menu key does. A tag, which has no
	 * artwork, is its name on a tile of its colour.
	 */
	let { card }: { card: Card } = $props();

	// Held apart from the card, so the same card given again as a new object asks for nothing.
	const id = $derived(card.id);
	const libraryId = $derived(page.data.library?.id ?? '');
	// A tag is no download, so it has no state to show.
	const held = $derived(card.type === 'tag' ? undefined : states(card.type, libraryId));
</script>

<li
	{@attach held && libraryId ? shownInView(held, id) : false}
	{@attach contextMenu(() => cardTarget(card))}
>
	<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved in cards.ts -->
	<a
		class="card"
		class:tag={card.type === 'tag'}
		href={card.href}
		draggable={canDrag}
		ondragstart={(e) => lift(e, cardAdding(fetch, libraryId, card), libraryId)}
		ondragend={drop}
	>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
		<Artwork
			image={card.image}
			seed={card.id}
			size={180}
			hue={card.hue}
			icon={card.icon}
			shape={card.shape}
		/>
		<span class="title" {@attach fullText}>{card.title}</span>
		<span class="subtitle muted" {@attach fullText}>{card.subtitle}</span>
		<span class="held"><DownloadState status={held?.get(card.id)} /></span>
	</a>
	<!-- As tall as the artwork is wide, so Play sits at its centre. -->
	<span class="over" class:tag={card.type === 'tag'}
		><span class="reveal"><CardPlay {card} size={card.type === 'tag' ? 40 : 48} /></span></span
	>
</li>

<style>
	li {
		position: relative;
		padding: var(--space-2);
		border-radius: var(--radius-m);
		/* Paint containment clips to the box, which the padding leaves room inside. */
		content-visibility: auto;
		/* Skipped, a tile holds the height it last drew, and none before it first draws: in
		   Chromium a fixed size makes restyling every tile at once (a modal, `inert`, a theme)
		   cost the square of their count. */
		contain-intrinsic-size: auto none;
		transition: transform 0.15s ease;
	}

	.card {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		text-decoration: none;
	}

	.card :global(.art) {
		margin-bottom: var(--space-1);
		--art-shadow: var(--shadow);
	}

	.title {
		font-weight: 600;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.subtitle {
		font-size: 13px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* Over the artwork's corner; the artwork is the tile's width and sits first in it. */
	.held {
		position: absolute;
		top: calc(2 * var(--space-2));
		left: calc(2 * var(--space-2));
		display: flex;
		padding: 3px 6px;
		border-radius: 10px;
		background: var(--content-solid);
		box-shadow: var(--shadow);
	}

	.held:empty {
		display: none;
	}

	.over {
		position: absolute;
		top: var(--space-2);
		left: var(--space-2);
		right: var(--space-2);
		display: grid;
		aspect-ratio: 1;
		place-items: center;
		pointer-events: none;
	}

	/* A tag's name and count lie on its tile, in white, which its colour is dark enough for. */
	.card.tag {
		position: relative;
	}

	.tag :global(.art) {
		aspect-ratio: 5 / 3;
		margin: 0;
	}

	.tag :global(.placeholder) {
		place-items: end;
		padding: var(--space-2);
	}

	.tag :global(.placeholder svg) {
		width: 34px;
		height: 34px;
		opacity: 0.35;
	}

	.tag .title,
	.tag .subtitle {
		position: absolute;
		inset-inline: var(--space-3);
		color: oklch(1 0 0);
	}

	.tag .title {
		top: 10px;
		font-size: 16px;
	}

	.tag .subtitle {
		top: 34px;
	}

	/* Play takes the corner the icon is in, clear of the words. */
	.over.tag {
		aspect-ratio: 5 / 3;
		place-items: end;
		padding: var(--space-2);
	}

	.reveal {
		display: grid;
		opacity: 0;
		pointer-events: auto;
		transition: opacity 0.15s ease;
	}

	@media (hover: hover) {
		li:hover,
		li:focus-within {
			transform: scale(1.03);
		}

		li:hover .reveal,
		li:focus-within .reveal {
			opacity: 1;
		}
	}

	/* A touch has no pointing to show Play on: it is gone, and a tap opens the tile. */
	@media (hover: none) {
		.over {
			display: none;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		li {
			transition: none;
		}
	}
</style>
