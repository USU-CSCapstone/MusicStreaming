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
	import MoreButton from '../menu/MoreButton.svelte';
	import CardPlay from './CardPlay.svelte';

	/** A card as a row: a link to its page with its download state, and Play and ⋯ at its end. */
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
		class="row"
		href={card.href}
		draggable={canDrag}
		ondragstart={(e) => lift(e, cardAdding(fetch, libraryId, card), libraryId)}
		ondragend={drop}
	>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
		<span class="thumb">
			<Artwork
				image={card.image}
				seed={card.id}
				size={44}
				hue={card.hue}
				icon={card.icon}
				shape={card.shape}
			/>
		</span>
		<span class="text">
			<span class="title" {@attach fullText}>{card.title}</span>
			<span class="subtitle muted" {@attach fullText}>{card.subtitle}</span>
		</span>
		<span class="held"><DownloadState status={held?.get(card.id)} /></span>
	</a>
	<span class="end">
		<span class="reveal"><CardPlay {card} size={32} /></span>
		<MoreButton target={cardTarget(card)} />
	</span>
</li>

<style>
	li {
		position: relative;
		content-visibility: auto;
		/* The height it last drew, not a fixed one, as `CardTile` says. */
		contain-intrinsic-size: auto none;
	}

	.row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2);
		border-radius: var(--radius-m);
		text-decoration: none;
	}

	.row:hover {
		background: var(--surface-hover);
	}

	.thumb {
		width: 44px;
	}

	.text {
		display: flex;
		flex-direction: column;
		min-width: 0;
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

	/* Before the buttons that sit over the row's end. */
	.held {
		display: flex;
		margin-left: auto;
		margin-right: 76px;
	}

	.held:empty {
		display: none;
	}

	/* Centred on the row, without a transform, which would hold the menu's fixed position. */
	.end {
		position: absolute;
		top: calc(50% - 16px);
		right: var(--space-2);
		display: flex;
		align-items: center;
		gap: var(--space-1);
	}

	.reveal {
		display: grid;
		opacity: 0;
	}

	li:hover .reveal,
	.reveal:focus-within {
		opacity: 1;
	}

	@media (hover: none) {
		.reveal {
			display: none;
		}
	}
</style>
