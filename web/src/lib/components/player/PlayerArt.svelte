<script lang="ts">
	import { resolve } from '$app/paths';
	import { contextMenu } from '$lib/actions/context-menu';
	import { playingTarget } from '$lib/actions/playing';
	import type { ImageRef } from '$lib/api/types';
	import { ART, ART_THUMB, shell } from '$lib/shell.svelte';
	import Artwork from '../Artwork.svelte';
	import Icon from '../Icon.svelte';
	import Resizer from '../shell/Resizer.svelte';

	// The album's artwork, always the link to the album: raised large, standing above the bar from
	// its bottom left corner, or shrunk to a thumb in the bar. Raised, its top right corner resizes
	// it. With no room for it in the bar it is the thumb, with nothing to enlarge or resize. While
	// it is dragged only the artwork follows the pointer; the cell it holds in the bar, and the
	// clearance the sidebar and the page leave for it, change when the drag is over. The image is
	// fetched at one size raised and one as a thumb, so resizing the window or the artwork does not
	// fetch it again for every size it passes through. A right-click, a long press or the menu key on
	// it opens the playing song's menu, as its ⋯ does.
	let { album }: { album: { id: string; image: ImageRef | null } } = $props();

	/** The size under the pointer while the corner is dragged. */
	let preview = $state<number | null>(null);

	const raised = $derived(shell.artRaised);
	const cell = $derived(shell.artDrawn);
	const size = $derived(raised ? (preview ?? cell) : cell);

	function resize(px: number) {
		shell.resizeArt(px);
		preview = null;
	}
</script>

<!-- Holds the room the artwork takes in the bar's row; the raised artwork stands on its bottom. -->
<div class="slot" class:raised style:width="{cell}px" style:height="{ART_THUMB}px">
	<div class="frame" style:width="{size}px">
		<a
			href={resolve('/albums/[id]', { id: album.id })}
			aria-label="Open album"
			{@attach contextMenu(playingTarget)}
		>
			<Artwork image={album.image} seed={album.id} size={raised ? ART.max : ART_THUMB} />
		</a>
		{#if raised}
			<button
				type="button"
				class="toggle"
				aria-label="Shrink artwork"
				title="Shrink artwork"
				onclick={() => shell.setArtExpanded(false)}
			>
				<Icon name="chevron" size={16} />
			</button>
			<Resizer
				label="Resize artwork"
				value={cell}
				min={ART.min}
				max={shell.artMax}
				side="corner"
				onpreview={(px) => (preview = px)}
				onresize={resize}
			/>
		{:else if !shell.artExpanded}
			<button
				type="button"
				class="toggle"
				aria-label="Enlarge artwork"
				title="Enlarge artwork"
				onclick={() => shell.setArtExpanded(true)}
			>
				<Icon name="up" size={14} />
			</button>
		{/if}
	</div>
</div>

<style>
	.slot {
		position: relative;
		flex: none;
	}

	.frame {
		position: relative;
		border-radius: var(--radius-s);
	}

	/* The raised artwork lies over the sidebar and the page, above their resize edges. */
	.raised .frame {
		position: absolute;
		inset-block-end: 0;
		inset-inline-start: 0;
		z-index: 2;
		box-shadow: var(--shadow);
	}

	a {
		display: block;
	}

	/* A corner of the artwork, shown on hover or focus (the corner handle is the other), and
	   always where there is no hover. */
	.toggle {
		position: absolute;
		inset-block-start: 4px;
		inset-inline-start: 4px;
		display: grid;
		place-items: center;
		width: 24px;
		height: 24px;
		padding: 0;
		border: 0;
		border-radius: 50%;
		background: var(--material-overlay);
		color: var(--text);
		cursor: pointer;
		opacity: 0;
	}

	.frame:hover .toggle,
	.toggle:focus-visible {
		opacity: 1;
	}

	@media (hover: none) {
		.toggle {
			opacity: 1;
		}

		/* A round mark on the corner handle, which has no hover to show it, and a thumb-sized grip. */
		.frame :global(.resizer.corner) {
			inline-size: 36px;
			block-size: 36px;
		}

		.frame :global(.resizer.corner)::after {
			content: '';
			position: absolute;
			inset-block-start: 6px;
			inset-inline-end: 6px;
			width: 14px;
			height: 14px;
			border-radius: 50%;
			background: var(--material-overlay);
			box-shadow: inset 0 0 0 2px var(--text);
		}
	}

	/* The thumb is too small to carry the button over its middle: it takes the corner. */
	.slot:not(.raised) .toggle {
		inset: auto 2px 2px auto;
		width: 18px;
		height: 18px;
	}
</style>
