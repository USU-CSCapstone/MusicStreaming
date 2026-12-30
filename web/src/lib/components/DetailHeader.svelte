<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { ImageRef } from '$lib/api/types';
	import type { Shape } from '$lib/cards';
	import type { DownloadStatus } from '$lib/catalog/protocol';
	import Artwork from './Artwork.svelte';
	import DownloadState from './DownloadState.svelte';
	import EditableTitle from './EditableTitle.svelte';
	import type { IconName } from './Icon.svelte';
	import PlayButton from './PlayButton.svelte';

	/** The artwork's side, in px. */
	const ART = 208;

	let {
		kind,
		title,
		image,
		seed,
		icon,
		shape = 'square',
		hue,
		held,
		onplay,
		onrename,
		renaming = $bindable(false),
		actions,
		children
	}: {
		/** "Album", "Artist", "Playlist" — shown above the title. */
		kind: string;
		title: string;
		image: ImageRef | null;
		seed: string;
		icon: IconName;
		shape?: Shape;
		/** The artwork's stand-in colour, where it is fixed ([`Artwork`]). */
		hue?: number;
		/** What the device holds of the page's entity, said under the title. */
		held?: DownloadStatus;
		/** Plays the page's songs from the top; omitted when there is nothing to play. */
		onplay?: () => void;
		/** Renames the page's entity: the title is edited in place when given. */
		onrename?: (title: string) => void;
		/** Whether the title is being edited; set to start with it. */
		renaming?: boolean;
		/** The page's own buttons, beside Play. */
		actions?: Snippet;
		/** Credits and details under the title. */
		children?: Snippet;
	} = $props();
</script>

<header>
	<div class="art" style:--art-size="{ART}px">
		<Artwork {image} {seed} size={ART} {icon} {shape} {hue} />
	</div>
	<div class="text">
		<span class="kind muted">{kind}</span>
		<h1>
			{#if onrename}
				<EditableTitle {title} label="{kind} title" onsave={onrename} bind:editing={renaming} />
			{:else}
				{title}
			{/if}
		</h1>
		{#if children}<div class="meta">{@render children()}</div>{/if}
		<DownloadState status={held} text />
		{#if onplay || actions}
			<div class="buttons">
				{#if onplay}<PlayButton onclick={onplay} />{/if}
				{@render actions?.()}
			</div>
		{/if}
	</div>
</header>

<style>
	header {
		display: flex;
		align-items: flex-end;
		gap: 26px;
		margin-bottom: var(--space-6);
	}

	.art {
		width: var(--art-size);
		flex-shrink: 0;
	}

	.art :global(.art) {
		--art-shadow: var(--shadow);
	}

	.text {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: var(--space-2);
		min-width: 0;
	}

	.kind {
		font-size: 12px;
		font-weight: 600;
		letter-spacing: 0.06em;
		text-transform: uppercase;
	}

	h1 {
		font-size: 44px;
		font-weight: 700;
		line-height: 1.05;
		letter-spacing: -0.025em;
		overflow-wrap: anywhere;
	}

	.meta {
		display: flex;
		flex-direction: column;
		gap: 2px;
		color: var(--muted);
	}

	.buttons {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		margin-top: var(--space-3);
	}

	@media (max-width: 767px) {
		header {
			flex-direction: column;
			align-items: center;
			text-align: center;
			gap: var(--space-4);
		}

		.art {
			width: min(var(--art-size), 60vw);
		}

		.text {
			align-items: center;
		}

		.buttons {
			justify-content: center;
		}

		h1 {
			font-size: 30px;
		}

		.meta {
			align-items: center;
		}
	}
</style>
