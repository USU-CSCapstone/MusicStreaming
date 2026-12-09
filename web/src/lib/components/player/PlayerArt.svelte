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
	// its bottom left corner, or collapsed to a thumb in the bar. Its top right corner resizes it,
	// raised or as the thumb, as the sidebar's edge does: dragged small enough it collapses into the
	// bar, and from the thumb it is raised again. With no room for it in the bar it is the thumb,
	// with nothing to resize. While it is dragged only the artwork follows the pointer; the cell it
	// holds in the bar, and the clearance the sidebar and the page leave for it, change when the
	// drag is over. The image is fetched at one size raised and one as a thumb, so resizing the
	// window or the artwork does not fetch it again for every size it passes through. A right-click,
	// a long press or the menu key on it opens the playing song's menu, as its ⋯ does.
	let { album }: { album: { id: string; image: ImageRef | null } } = $props();

	/** The size under the pointer while the corner is dragged, before it snaps. */
	let preview = $state<number | null>(null);

	const cell = $derived(shell.artDrawn);
	const size = $derived(preview === null ? cell : shell.snapArt(preview));
	const raised = $derived(size > ART_THUMB);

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
		{#if shell.artResizable}
			<Resizer
				label="Resize artwork"
				value={cell}
				min={ART_THUMB}
				max={shell.artMax}
				side="corner"
				step={shell.stepArt}
				onpreview={(px) => (preview = px)}
				onresize={resize}
			/>
			<span class="mark" aria-hidden="true"><Icon name="resize" size={14} /></span>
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

	/* Marks the corner handle: on hover or when the handle has focus, and always where there is no
	   hover. It is not a control; the handle under it is. */
	.mark {
		position: absolute;
		inset-block-start: 4px;
		inset-inline-end: 4px;
		display: grid;
		place-items: center;
		width: 22px;
		height: 22px;
		border-radius: 50%;
		background: var(--material-overlay);
		color: var(--text);
		opacity: 0;
		pointer-events: none;
		rotate: -45deg;
	}

	.frame:hover .mark,
	.frame:has(:global(.resizer:focus-visible)) .mark {
		opacity: 1;
	}

	@media (hover: none) {
		.mark {
			opacity: 1;
		}

		/* A thumb-sized grip on the raised artwork; the thumb's is small, leaving its centre the link. */
		.slot.raised .frame :global(.resizer.corner) {
			inline-size: 36px;
			block-size: 36px;
		}

		.slot:not(.raised) .frame :global(.resizer.corner) {
			inline-size: 20px;
			block-size: 20px;
		}
	}

	/* The thumb is small: the mark and its handle are smaller. */
	.slot:not(.raised) .mark {
		inset: 2px 2px auto auto;
		width: 18px;
		height: 18px;
	}
</style>
