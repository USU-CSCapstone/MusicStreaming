<script lang="ts">
	import { page } from '$app/state';
	import { playCard } from '$lib/actions/registry';
	import type { Card } from '$lib/cards';
	import Icon from '../Icon.svelte';

	/** Plays a card from its first song: the round Play over a tile's artwork or at a row's end. */
	let { card, size }: { card: Card; size: number } = $props();

	let starting = $state(false);

	async function play() {
		if (starting) return;
		starting = true;
		try {
			await playCard(card, {
				fetch,
				libraryId: page.data.library?.id ?? '',
				path: page.url.pathname
			});
		} finally {
			starting = false;
		}
	}
</script>

<button
	type="button"
	class="play"
	class:busy={starting}
	style:--size="{size}px"
	aria-label="Play {card.title}"
	onclick={play}
>
	<Icon name="play" size={size / 2} />
</button>

<style>
	.play {
		display: grid;
		place-items: center;
		width: var(--size);
		height: var(--size);
		padding: 0;
		/* Transparent, so forced colours draw the button's edge. */
		border: 1px solid transparent;
		border-radius: 50%;
		background: var(--accent);
		color: var(--on-accent);
		box-shadow: var(--shadow);
		cursor: pointer;
	}

	.play:hover {
		filter: brightness(1.08);
	}

	.busy {
		cursor: progress;
		opacity: 0.7;
	}
</style>
