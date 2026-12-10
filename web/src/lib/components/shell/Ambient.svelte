<script lang="ts">
	import { untrack } from 'svelte';
	import { ambientColour, nearestHue } from '$lib/ambient';
	import { controls } from '$lib/controls.svelte';
	import { prefs } from '$lib/prefs.svelte';

	// The playing track's colour as soft fields behind the app. A track's colour is taken once it
	// has stood for `SETTLE` ms, so skipping through a queue does not flash through every one; the
	// change itself is a CSS transition of the registered hue and chroma (`app.css`), the hue
	// taking the short way round the wheel. A layer drawn while something plays, as the phone's
	// player's is as it opens, starts in that track's colour.
	const SETTLE = 250;

	const colour = $derived(ambientColour(controls.track?.album.image?.placeholder ?? null));
	/** The colour the layer shows; kept when there is none, so the layer fades out in the hue it had. */
	let shown = $state<{ h: number; c: number } | null>(untrack(() => colour));
	let visible = $state(untrack(() => colour !== null));

	$effect(() => {
		const next = colour;
		const timer = setTimeout(() => {
			visible = next !== null;
			if (next) shown = { h: nearestHue(shown?.h ?? next.h, next.h), c: next.c };
		}, SETTLE);
		return () => clearTimeout(timer);
	});
</script>

{#if prefs.ambient && shown}
	<div
		class="ambient"
		class:visible
		data-ambient
		aria-hidden="true"
		style:--ambient-hue={shown.h}
		style:--ambient-chroma={shown.c}
	></div>
{/if}

<style>
	/* A few static gradients on one element: a field in each corner and one low in the middle. */
	.ambient {
		position: absolute;
		inset: 0;
		z-index: -1;
		pointer-events: none;
		opacity: 0;
		background:
			radial-gradient(60% 55% at 12% 8%, var(--ambient-tint), transparent),
			radial-gradient(50% 50% at 92% 18%, var(--ambient-tint), transparent),
			radial-gradient(70% 45% at 50% 100%, var(--ambient-tint), transparent);
		transition:
			opacity 0.8s ease,
			--ambient-hue 0.8s ease,
			--ambient-chroma 0.8s ease;
	}

	.visible {
		opacity: 1;

		@starting-style {
			opacity: 0;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.ambient {
			transition: none;
		}
	}
</style>
