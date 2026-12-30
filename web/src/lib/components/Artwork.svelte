<script lang="ts" module>
	/** One observer per scrolling area, shared by every picture in it. */
	const observers = new WeakMap<Element, IntersectionObserver>();
	/** The callback of each element still being watched, run when it nears. */
	const waiting = new WeakMap<Element, () => void>();

	/**
	 * An attachment that calls `onNear` once, when the element comes within a screen of view in
	 * its scrolling area (`main`, else the window). A list mounts every row, so decoding waits for
	 * the rows that are about to be seen.
	 */
	function whenNear(onNear: () => void) {
		return (node: HTMLElement) => {
			const root = node.closest('main');
			const key = root ?? document.body;
			let observer = observers.get(key);
			if (!observer) {
				const made = new IntersectionObserver(
					(entries) => {
						for (const { target, isIntersecting } of entries) {
							if (!isIntersecting) continue;
							made.unobserve(target);
							waiting.get(target)?.();
							waiting.delete(target);
						}
					},
					{ root, rootMargin: '400px' }
				);
				observers.set(key, (observer = made));
			}
			waiting.set(node, onNear);
			observer.observe(node);
			return () => {
				waiting.delete(node);
				observer.unobserve(node);
			};
		};
	}
</script>

<script lang="ts">
	import { page } from '$app/state';
	import { imageUrl } from '$lib/api/client';
	import type { ImageRef } from '$lib/api/types';
	import { connectivity } from '$lib/connectivity.svelte';
	import { keptImageUrl } from '$lib/image-cache';
	import { placeholderUrl } from '$lib/placeholder';
	import type { Shape } from '$lib/cards';
	import Icon, { type IconName } from './Icon.svelte';

	let {
		image,
		seed,
		size,
		icon = 'album',
		shape = 'square',
		alt = '',
		hue: fixed
	}: {
		image: ImageRef | null | undefined;
		/** Picks the placeholder's colours, so each entity's stand-in is stable. */
		seed: string;
		/** The displayed size in CSS pixels; picks the resolution fetched. */
		size: number;
		icon?: IconName;
		/** How the artwork is drawn; CSS only, so the picture loads the same in each. */
		shape?: Shape;
		alt?: string;
		/** The stand-in's colour, in place of the one `seed` picks: Liked Songs' is always the same. */
		hue?: number;
	} = $props();

	let loaded = $state(false);
	let failed = $state(false);
	const libraryId = $derived(page.data.library?.id ?? '');
	const user = $derived(page.data.me?.id);
	const wanted = $derived(image && libraryId ? imageUrl(libraryId, image, size) : null);
	// Decoded only near the viewport and until the real image loads; a row far off screen is not
	// decoded.
	let near = $state(false);
	// Working offline, only a kept image shows, read from the cache: the page makes no request.
	let kept = $state<string | null>(null);
	$effect(() => {
		kept = null;
		if (!connectivity.workOffline || !wanted || !near || !user) return;
		let current = true;
		let url: string | null = null;
		keptImageUrl(user, wanted).then((made) => {
			url = made;
			if (current) kept = made;
			else if (made) URL.revokeObjectURL(made);
		});
		return () => {
			current = false;
			if (url) URL.revokeObjectURL(url);
		};
	});
	const src = $derived(connectivity.workOffline ? kept : wanted);
	const blurred = $derived(near && !loaded ? placeholderUrl(image?.placeholder) : null);
	const hue = $derived(
		fixed ?? [...seed].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 360
	);

	$effect(() => {
		void src;
		loaded = false;
		failed = false;
	});
</script>

<!-- Missing art is the common case in a fresh library, so the stand-in is designed, not broken
     (`requirements/conventions.md` §5). -->
<div
	class="art {shape}"
	style:--hue={hue}
	style:--peek="{size <= 48 ? 3 : 6}px"
	style:--tuck="{size <= 48 ? 1 : 3}px"
	{@attach whenNear(() => (near = true))}
>
	{#if !loaded}
		<div class="placeholder">
			{#if blurred}
				<img src={blurred} alt="" class="thumb" />
			{:else}
				<Icon name={icon} size={Math.max(16, Math.min(56, size / 3))} />
			{/if}
		</div>
	{/if}
	{#if src && !failed}
		<img
			{src}
			{alt}
			loading="lazy"
			decoding="async"
			class:loaded
			onload={() => (loaded = true)}
			onerror={() => (failed = true)}
		/>
	{/if}
</div>

<style>
	.art {
		position: relative;
		width: 100%;
		aspect-ratio: 1;
		border-radius: var(--radius-s);
		overflow: hidden;
		background: var(--fill);
		box-shadow: var(--art-shadow, none);
		flex-shrink: 0;
	}

	.circle {
		border-radius: 50%;
	}

	/* A colour of its own rather than a picture's stand-in, dark enough for white words over it
	   whatever its hue: OKLCH holds the lightness still as the hue turns, which HSL does not. */
	.tile {
		border-radius: var(--radius-m);
	}

	.tile .placeholder {
		color: oklch(1 0 0 / 0.85);
		background: linear-gradient(
			135deg,
			oklch(0.52 0.13 var(--hue)),
			oklch(0.38 0.11 calc(var(--hue) + 40))
		);
	}

	/* Two outlines peek above the cover, so it is a little narrower to leave them room. The
	   shadows reach past the box, which its own `overflow` does not clip. */
	.stack {
		width: calc(100% - 2 * var(--peek));
		margin: calc(2 * var(--peek)) auto 0;
		border-radius: var(--radius-m);
		box-shadow:
			0 calc(-1 * var(--peek)) 0 calc(-1 * var(--tuck))
				light-dark(rgb(30 30 60 / 0.28), rgb(255 255 255 / 0.3)),
			0 calc(-2 * var(--peek)) 0 calc(-2 * var(--tuck) - 1px)
				light-dark(rgb(30 30 60 / 0.14), rgb(255 255 255 / 0.15)),
			var(--art-shadow, 0 0 transparent);
	}

	.placeholder {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		color: hsl(var(--hue) 40% 92% / 0.75);
		background: linear-gradient(
			135deg,
			hsl(var(--hue) 42% 58%),
			hsl(calc(var(--hue) + 45) 38% 38%)
		);
	}

	.thumb {
		opacity: 1;
	}

	img {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
		opacity: 0;
		transition: opacity 120ms ease-out;
	}

	img.loaded {
		opacity: 1;
	}
</style>
