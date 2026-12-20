<script lang="ts">
	import type { Card } from '$lib/cards';
	import type { CollectionView } from '$lib/prefs.svelte';
	import CardRow from './collection/CardRow.svelte';
	import CardTile from './collection/CardTile.svelte';
	import EmptyNote from './collection/EmptyNote.svelte';

	let {
		cards,
		view,
		sentinel,
		empty = 'Nothing here yet.',
		onclear
	}: {
		cards: Card[];
		/** Whether they are laid out as cards or as a list. */
		view: CollectionView;
		/** Attached after the last item, to load more as it comes into view. */
		sentinel?: (el: Element) => () => void;
		empty?: string;
		/** Where a filter leaves nothing, what clears it. */
		onclear?: () => void;
	} = $props();
</script>

{#if cards.length === 0}
	<EmptyNote text={empty} {onclear} />
{:else if view === 'grid'}
	<ul class="grid">
		{#each cards as card (card.id)}
			<CardTile {card} />
		{/each}
	</ul>
{:else}
	<ul class="list">
		{#each cards as card (card.id)}
			<CardRow {card} />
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

	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
		/* Each tile's own padding is most of the space between them. */
		gap: var(--space-2) 0;
	}

	@media (max-width: 767px) {
		.grid {
			grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
			gap: 0;
		}
	}
</style>
