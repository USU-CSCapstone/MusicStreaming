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
	import type { CollectionView } from '$lib/prefs.svelte';
	import Artwork from './Artwork.svelte';
	import DownloadState from './DownloadState.svelte';
	import MoreButton from './menu/MoreButton.svelte';

	let {
		cards,
		view,
		sentinel,
		empty = 'Nothing here yet.'
	}: {
		cards: Card[];
		/** Whether they are laid out as cards or as a list. */
		view: CollectionView;
		/** Attached after the last item, to load more as it comes into view. */
		sentinel?: (el: Element) => () => void;
		empty?: string;
	} = $props();

	const libraryId = $derived(page.data.library?.id ?? '');

	/** A mouse drags the card toward the queue panel; its songs are only fetched if it is dropped. */
	const dragCard = (e: DragEvent, card: Card) =>
		lift(e, cardAdding(fetch, libraryId, card), libraryId);
</script>

{#if cards.length === 0}
	<p class="empty muted">{empty}</p>
{:else if view === 'grid'}
	<ul class="grid">
		{#each cards as card (card.id)}
			<!-- A tag is no download, so it has no state to show. -->
			{@const held = card.type === 'tag' ? undefined : states(card.type, libraryId)}
			{@const id = card.id}
			<li
				{@attach held && libraryId ? shownInView(held, id) : false}
				{@attach contextMenu(() => cardTarget(card))}
			>
				<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved in cards.ts -->
				<a
					class="card"
					href={card.href}
					draggable={canDrag}
					ondragstart={(e) => dragCard(e, card)}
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
				<span class="more"><MoreButton target={cardTarget(card)} variant="outlined" /></span>
			</li>
		{/each}
	</ul>
{:else}
	<ul class="list">
		{#each cards as card (card.id)}
			<!-- A tag is no download, so it has no state to show. -->
			{@const held = card.type === 'tag' ? undefined : states(card.type, libraryId)}
			{@const id = card.id}
			<li
				{@attach held && libraryId ? shownInView(held, id) : false}
				{@attach contextMenu(() => cardTarget(card))}
			>
				<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved in cards.ts -->
				<a
					class="row"
					href={card.href}
					draggable={canDrag}
					ondragstart={(e) => dragCard(e, card)}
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
				<span class="more"><MoreButton target={cardTarget(card)} /></span>
			</li>
		{/each}
	</ul>
{/if}
{#if sentinel}
	<div {@attach sentinel} aria-hidden="true"></div>
{/if}

<style>
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}

	li {
		position: relative;
	}

	/* Over a card's corner, or at a row's end; shown for the card pointed at, and always where
	   there is no pointing. */
	.more {
		position: absolute;
		opacity: 0;
	}

	/* Over a card's artwork, at its corner; at a row's end, before the ⋯ that sits over it. */
	.held {
		display: flex;
	}

	.held:empty {
		display: none;
	}

	.grid .held {
		position: absolute;
		top: var(--space-3);
		left: var(--space-3);
		padding: 3px 6px;
		border-radius: 10px;
		background: var(--surface);
		box-shadow: var(--shadow);
	}

	.list .held {
		margin-left: auto;
		margin-right: 40px;
	}

	.grid .more {
		top: var(--space-2);
		right: var(--space-2);
	}

	.list .more {
		/* Centred on the row, without a transform, which would hold the menu's fixed position. */
		top: calc(50% - 16px);
		right: var(--space-2);
	}

	li:hover .more,
	li:focus-within .more {
		opacity: 1;
	}

	@media (hover: none) {
		.more {
			opacity: 1;
		}
	}

	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
		gap: var(--space-5) var(--space-4);
	}

	.card {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		padding: var(--space-2);
		margin: calc(-1 * var(--space-2));
		border-radius: var(--radius-m);
	}

	.card:hover,
	.row:hover {
		background: var(--surface-hover);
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

	.row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2);
		border-radius: var(--radius-m);
	}

	.thumb {
		width: 44px;
	}

	.text {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}

	.empty {
		padding: var(--space-6) 0;
	}

	@media (max-width: 767px) {
		.grid {
			grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
			gap: var(--space-4) var(--space-3);
		}
	}
</style>
