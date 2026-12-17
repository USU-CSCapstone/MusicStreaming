<script lang="ts">
	import { page } from '$app/state';
	import { contextMenu } from '$lib/actions/context-menu';
	import { cardTarget } from '$lib/actions/target';
	import { cardAdding } from '$lib/adding.svelte';
	import { type Card, cardCell } from '$lib/cards';
	import type { ColumnOption } from '$lib/columns';
	import { canDrag, drop, lift } from '$lib/dragging';
	import { shownInView } from '$lib/downloads/shown.svelte';
	import { states } from '$lib/downloads/states.svelte';
	import { fullText } from '$lib/full-text';
	import Artwork from '../Artwork.svelte';
	import DownloadState from '../DownloadState.svelte';
	import MoreButton from '../menu/MoreButton.svelte';
	import CardPlay from './CardPlay.svelte';

	/**
	 * A card as a row: a link to its page with its download state, and Play and ⋯ at its end. Given
	 * `columns`, a list wide enough lays them out after its name, as a table's row, and its second
	 * line leaves out what they show.
	 */
	let { card, columns = [] }: { card: Card; columns?: readonly ColumnOption[] } = $props();

	// Held apart from the card, so the same card given again as a new object asks for nothing.
	const id = $derived(card.id);
	const libraryId = $derived(page.data.library?.id ?? '');
	// A tag is no download, so it has no state to show.
	const beside = $derived(card.subtitleBeside?.(columns.map((column) => column.id)));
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
			{#if beside === undefined || beside === card.subtitle}
				<span class="subtitle muted" {@attach fullText}>{card.subtitle}</span>
			{:else}
				<!-- A list too narrow for the columns hides them, and so keeps the whole subtitle. -->
				<span class="subtitle plain muted" {@attach fullText}>{card.subtitle}</span>
				<span class="subtitle beside muted" {@attach fullText}>{beside}</span>
			{/if}
		</span>
		{#each columns as column (column.id)}
			<span class="cell muted" {@attach fullText}>{cardCell(card, column.id)}</span>
		{/each}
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
		background: var(--fill-hover);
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

	.cell,
	.beside {
		display: none;
	}

	/* The table's columns, which `CollectionTable` lays out in `--cols`; the buttons at the row's end
	   keep their room. */
	@container collection (min-width: 600px) {
		.row {
			display: grid;
			grid-template-columns: var(--cols);
			padding-right: calc(76px + var(--space-2) + var(--space-3));
		}

		.plain {
			display: none;
		}

		.beside {
			display: block;
		}

		.cell {
			display: block;
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}

		.held {
			display: flex;
			margin: 0;
		}

		.held:empty {
			display: flex;
		}
	}
</style>
