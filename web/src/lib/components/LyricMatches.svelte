<script lang="ts">
	// A search's lyric matches: each a song found by a line of its lyrics, its row with the line
	// under its title, between the lines around it, so the user sees the words they remembered and
	// can do all a song's row does (`requirements/search.md` §4). Playing one plays its song from
	// the start, as a song in a list plays, and the songs after it here (`design/search.md` §2.4).
	import type { LyricMatch, PlayContext, TrackSummary } from '$lib/api/types';
	import TrackList from './TrackList.svelte';

	let {
		matches,
		context,
		sentinel,
		onplay
	}: {
		matches: LyricMatch[];
		/** What a match plays in: the search's lyrics. */
		context: PlayContext;
		/** Loads more as the list's end comes into view. */
		sentinel?: (el: Element) => () => void;
		/** A match played, which acts on the search. */
		onplay?: (track: TrackSummary) => void;
	} = $props();

	const tracks = $derived(matches.map((match) => match.track));
</script>

<TrackList list="search" {tracks} {context} {sentinel} {onplay}>
	{#snippet detail(i: number)}
		{@const match = matches[i]}
		<div class="lines">
			{#each match.before as line, j (j)}<p class="context muted">{line}</p>{/each}
			<p class="line">{match.line.text}</p>
			{#each match.after as line, j (j)}<p class="context muted">{line}</p>{/each}
		</div>
	{/snippet}
</TrackList>

<style>
	.lines p {
		margin: 0;
		overflow-wrap: anywhere;
	}

	/* The line found, between the lines around it. */
	.line {
		font-weight: 600;
	}

	.context {
		font-size: 14px;
	}
</style>
