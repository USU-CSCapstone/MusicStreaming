<script lang="ts">
	// A search's single best match, on its own above the sections and large enough to act on at
	// once: played, queued, or added to a playlist without opening it (`requirements/search.md`
	// §4). It is a shortcut, so it stays in its section too.
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { playCard } from '$lib/actions/registry';
	import { cardTarget, trackTarget, type Target } from '$lib/actions/target';
	import type { PlayContext, SearchResult, TrackSummary } from '$lib/api/types';
	import { resultCard, type Card } from '$lib/cards';
	import { albumTitle } from '$lib/format';
	import { fullText } from '$lib/full-text';
	import { holdsCopy, notOnDevice } from '$lib/downloads/availability';
	import { states } from '$lib/downloads/states.svelte';
	import { marks } from '$lib/marks.svelte';
	import { player } from '$lib/player.svelte';
	import type { PlayFrom } from '$lib/queue';
	import type { Selected } from '$lib/recent';
	import { tagTypeName } from '$lib/tags';
	import ArtistLinks from './ArtistLinks.svelte';
	import Artwork from './Artwork.svelte';
	import DownloadState from './DownloadState.svelte';
	import MoreButton from './menu/MoreButton.svelte';
	import PlayButton from './PlayButton.svelte';
	import UnavailableBadge from './UnavailableBadge.svelte';

	let {
		result,
		context,
		from,
		lyrics,
		onact
	}: {
		result: SearchResult;
		/** What a track plays in: the search, as its section plays. */
		context: PlayContext;
		/** The search's songs in its ranking, which a track plays as the first of. */
		from?: PlayFrom;
		/**
		 * The songs of the search's lyric matches, and what they play in, which a lyric plays its
		 * song among, as its section plays it.
		 */
		lyrics?: { tracks: TrackSummary[]; context: PlayContext };
		/**
		 * Playing it is acting on the search's result, which keeps the search: with the result,
		 * where it is a song, an album or an artist, which a recent search can name.
		 */
		onact: (selected?: Selected) => void;
	} = $props();

	const heading = $props.id();
	const libraryId = $derived(page.data.library?.id ?? '');
	// An album, artist, playlist or tag is what its card is; a track is the song alone.
	const card = $derived<Card | null>(resultCard(result));
	// A lyric is the song whose words were found, shown with the line that held them.
	const track = $derived<TrackSummary | null>(result.track ?? result.lyric?.track ?? null);
	// A song shows as its row does: its download state, a note when it cannot stream, and Play
	// only where the row's would play (`TrackList`'s `canPlay`). A card asks for nothing.
	const missing = $derived(track?.availability === 'missing');
	const held = $derived(states('track', libraryId));
	$effect(() => (track && libraryId ? held.show([track.id]) : undefined));
	const status = $derived(track ? held.get(track.id) : undefined);
	const absent = $derived(!missing && notOnDevice(status));
	const canPlay = $derived(missing ? holdsCopy(status) : !notOnDevice(status));
	// A song hidden since the search was read is gone from it, here as from its section.
	const hidden = $derived(track ? marks.hidden(libraryId, track.id) : false);
	const target = $derived<Target | null>(
		card ? cardTarget(card) : track ? trackTarget(track) : null
	);
	const kind = $derived.by(() => {
		if (result.tag) return tagTypeName(result.tag.type, page.data.tagTypes ?? []);
		const kinds = { album: 'Album', artist: 'Artist', playlist: 'Playlist', tag: 'Tag' };
		return card ? kinds[card.type] : result.lyric ? 'Lyrics' : 'Song';
	});

	let starting = $state(false);

	/**
	 * A track plays first of the search's songs, as it would from its section. Anything else plays
	 * from its first song, as its page's Play does, once the first page of its songs has loaded;
	 * the server resolves the rest.
	 */
	async function play() {
		if (track && result.lyric) {
			// From its start, then the matches after it, as its section plays it; alone if it is no
			// longer among them, hidden since, rather than another song in its place.
			const among = lyrics?.tracks ?? [];
			const at = among.findIndex((t) => t.id === track.id);
			const played = lyrics?.context ?? context;
			if (at === -1) player.play([track], 0, played, undefined, missing);
			else player.play(among, at, played, undefined, missing);
			onact({ type: 'track', id: track.id });
			return;
		}
		if (track) {
			player.play([track], 0, context, from, missing);
			onact({ type: 'track', id: track.id });
			return;
		}
		if (!card || starting) return;
		starting = true;
		try {
			const played = await playCard(card, { fetch, libraryId, path: page.url.pathname });
			if (!played) return;
			const { type, id } = card;
			onact(type === 'album' || type === 'artist' ? { type, id } : undefined);
		} finally {
			starting = false;
		}
	}
</script>

{#if !hidden}
	<section class="top" aria-labelledby={heading}>
		<h2 id={heading} class="label muted">Top result</h2>
		<div class="art">
			{#if card}
				<Artwork image={card.image} seed={card.id} size={112} icon={card.icon} shape={card.shape} />
			{:else if track}
				<Artwork image={track.album.image} seed={track.album.id} size={112} icon="song" />
			{/if}
		</div>
		<div class="text">
			<span class="kind muted">{kind}</span>
			{#if card}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in cards.ts -->
				<a class="title" href={card.href} {@attach fullText}>{card.title}</a>
				<span class="subtitle muted" {@attach fullText}>{card.subtitle}</span>
			{:else if track}
				<span class="name">
					<span class="title" {@attach fullText}>{track.title}</span>
					{#if missing}<UnavailableBadge />{/if}
					{#if absent}<UnavailableBadge absent />{/if}
					<DownloadState status={missing && !holdsCopy(status) ? undefined : status} />
				</span>
				<span class="subtitle muted">
					<ArtistLinks artists={track.artists} />
					<span class="sep">·</span>
					<a class="album" href={resolve('/albums/[id]', { id: track.album.id })} {@attach fullText}
						>{albumTitle(track.album.title)}</a
					>
				</span>
				{#if result.lyric}
					<p class="lyric" {@attach fullText}>“{result.lyric.line.text}”</p>
				{/if}
			{/if}
			<div class="buttons">
				<PlayButton
					label="Play {card?.title ?? track?.title ?? ''}"
					busy={starting}
					disabled={!!track && !canPlay}
					onclick={play}
				/>
				{#if target}
					<!-- Quoted, so it is told from the song's own row below. -->
					<MoreButton
						{target}
						label={track ? `Actions for “${track.title}”` : undefined}
						variant="outlined"
					/>
				{/if}
			</div>
		</div>
	</section>
{/if}

<style>
	.top {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		align-items: center;
		gap: var(--space-2) var(--space-5);
		margin-bottom: var(--space-6);
		padding: var(--space-4);
		border: 1px solid var(--border);
		border-radius: var(--radius-l);
		background: var(--surface-2);
	}

	.label {
		grid-column: 1 / -1;
		margin: 0;
		font-size: 12px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	.art {
		width: 112px;
		flex-shrink: 0;
	}

	.text {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: var(--space-1);
		min-width: 0;
	}

	.kind {
		font-size: 12px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	.title {
		max-width: 100%;
		overflow: hidden;
		color: var(--text);
		font-size: 20px;
		font-weight: 700;
		text-decoration: none;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.name {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		max-width: 100%;
	}

	a.title:hover,
	.album:hover {
		text-decoration: underline;
	}

	.subtitle {
		display: flex;
		align-items: baseline;
		gap: var(--space-1);
		max-width: 100%;
		overflow: hidden;
		white-space: nowrap;
	}

	.lyric {
		max-width: 100%;
		margin: 0;
		overflow: hidden;
		font-weight: 600;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.album {
		overflow: hidden;
		color: inherit;
		text-overflow: ellipsis;
	}

	.buttons {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		margin-top: var(--space-2);
	}

	@media (max-width: 767px) {
		.top {
			gap: var(--space-4);
			padding: var(--space-3);
		}

		.art {
			width: 88px;
		}

		.title {
			font-size: 18px;
		}
	}
</style>
