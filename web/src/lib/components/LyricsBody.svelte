<script lang="ts">
	import { page } from '$app/state';
	import { getLyrics } from '$lib/api/client';
	import type { Lyrics } from '$lib/api/types';
	import { controls } from '$lib/controls.svelte';
	import { scrollParent } from '$lib/scroll-parent';

	// The lyrics of the track the player shows, here or on another device: the lyrics panel's
	// content, and the phone player's Lyrics tab. Synced lyrics follow the song.

	const track = $derived(controls.track);
	let lyrics = $state<Lyrics | null>(null);
	let failed = $state(false);
	let list = $state<HTMLOListElement>();

	// Fetched while shown, again when the track changes. Most tracks have none, and that is a clean
	// empty state, never an error (`requirements/tracks.md` §5).
	$effect(() => {
		const t = track;
		const libraryId = page.data.library?.id;
		if (!t || !libraryId) return;
		let current = true;
		lyrics = null;
		failed = false;
		getLyrics(fetch, libraryId, t.id)
			.then((l) => current && (lyrics = l))
			.catch(() => current && (failed = true));
		return () => {
			current = false;
		};
	});

	const lines = $derived(lyrics?.kind === 'synced' ? (lyrics.lines ?? []) : []);

	/** The line being sung: the last one that has started. Stays right through seeks and pauses. */
	const now = $derived.by(() => {
		const ms = controls.position * 1000;
		let at = -1;
		for (let i = 0; i < lines.length && lines[i].startMs <= ms; i++) at = i;
		return at;
	});

	// The line being sung is kept in the middle of what scrolls the lyrics, and nothing further
	// out moves: the phone's player, which holds them below its first screen, stays where it is.
	$effect(() => {
		const el = now >= 0 ? list?.children[now] : undefined;
		const scroller = scrollParent(el);
		if (!el || !scroller) return;
		const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
		const line = el.getBoundingClientRect();
		const view = scroller.getBoundingClientRect();
		scroller.scrollBy({
			top: line.top + line.height / 2 - (view.top + view.height / 2),
			behavior: reduced ? 'auto' : 'smooth'
		});
	});
</script>

{#if !track}
	<p class="state muted">Play something to see its lyrics.</p>
{:else if failed}
	<p class="state muted">Lyrics could not be loaded.</p>
{:else if !lyrics}
	<p class="state muted" aria-busy="true">Loading…</p>
{:else if lyrics.kind === 'synced'}
	<ol bind:this={list} class="synced">
		{#each lines as line, i (i)}
			<li>
				<!-- Clicking a line seeks there, as the bar does: not where playback stopped. -->
				<button
					type="button"
					disabled={controls.stopped}
					class:current={i === now}
					class:past={i < now}
					aria-current={i === now ? 'true' : undefined}
					onclick={() => controls.seek(line.startMs / 1000)}
				>
					{line.text || '♪'}
				</button>
			</li>
		{/each}
	</ol>
{:else if lyrics.kind === 'plain'}
	<p class="plain">{lyrics.plain}</p>
{:else}
	<p class="state muted">No lyrics for this song.</p>
{/if}

<style>
	.state {
		margin: var(--space-6) 0 0;
		text-align: center;
	}

	/* The first line starts at the top; room below lets the last lines come up to the middle. */
	.synced {
		list-style: none;
		margin: 0;
		padding: 0 0 30%;
	}

	.synced button {
		all: unset;
		display: block;
		width: 100%;
		padding: 6px var(--space-2);
		margin: 0 calc(-1 * var(--space-2));
		border-radius: var(--radius-s);
		font-size: 20px;
		font-weight: 600;
		line-height: 1.35;
		color: var(--text-faint);
		cursor: pointer;
		transition: color 150ms ease-out;
	}

	.synced button:disabled {
		cursor: default;
	}

	@media (hover: hover) {
		.synced button:hover:not(:disabled) {
			background: var(--surface-hover);
		}
	}

	.synced button:focus-visible {
		outline: 2px solid var(--accent);
	}

	.synced button.past {
		color: var(--text-muted);
	}

	.synced button.current {
		color: var(--text);
	}

	.plain {
		margin: 0;
		white-space: pre-line;
		font-size: 16px;
		line-height: 1.6;
	}

	@media (prefers-reduced-motion: reduce) {
		.synced button {
			transition: none;
		}
	}
</style>
