<script lang="ts">
	import { marks } from '$lib/marks.svelte';
	import { collection, playables } from '$lib/adding.svelte';
	import { albumCard } from '$lib/cards';
	import ArtistLinks from '$lib/components/ArtistLinks.svelte';
	import DetailHeader from '$lib/components/DetailHeader.svelte';
	import DownloadButton from '$lib/components/DownloadButton.svelte';
	import TagLinks from '$lib/components/TagLinks.svelte';
	import MoreButton from '$lib/components/menu/MoreButton.svelte';
	import TrackList from '$lib/components/TrackList.svelte';
	import TrackToolbar from '$lib/components/collection/TrackToolbar.svelte';
	import {
		currentFilter,
		filterByTags,
		isFiltered,
		showFiltered,
		shownFilter,
		tagTypesKnown
	} from '$lib/filters';
	import { DEPENDS, Live } from '$lib/live.svelte';
	import { shownStatus } from '$lib/downloads/shown.svelte';
	import { albumTitle, formatLength, plural, releaseYear } from '$lib/format';
	import { knownTags } from '$lib/known-tags.svelte';
	import { player } from '$lib/player.svelte';
	import { albumRecipe, type PlayFrom } from '$lib/queue';
	import { currentSort, showSorted } from '$lib/sort-url';
	import { ALBUM_FIELDS, serverSort } from '$lib/sorting';
	import { sortTracks } from '$lib/track-sort';
	import { _readAlbum } from './+page';

	let { data } = $props();

	const held = shownStatus(() => ({ kind: 'album', library: data.lib, id: album.id }));

	// The album and its tracks read again, in place, when the library changes on the device.
	const shownAlbum = $derived(
		new Live(
			{ album: data.album, tracks: data.tracks },
			() => _readAlbum(fetch, data.lib, data.album.id),
			data.lib,
			DEPENDS.tracks,
			data.since
		)
	);
	const album = $derived(shownAlbum.value.album);
	const albumTracks = $derived(shownAlbum.value.tracks);
	const context = $derived({ type: 'album', id: album.id } as const);
	// Unsorted is disc then track order (`requirements/albums.md` §4); sorted, it plays as shown
	// (`requirements/conventions.md` §4.1).
	const sort = $derived(currentSort(ALBUM_FIELDS));
	// The album holds its tracks, so it filters them itself, as the server would, and at once
	// for a filter just chosen (`requirements/tags.md` §7).
	const filter = $derived(shownFilter(currentFilter()));
	const shown = $derived(
		filterByTags(
			sortTracks(albumTracks, sort),
			filter,
			(track) => track.tags,
			(tag) => knownTags.get(data.lib, tag)?.type
		)
	);
	// The server resolves the album in the order shown, under the filter shown: within the album,
	// or as sorted. Its tags are read from the tracks and the known tags, so while a tag's type is
	// still unknown the rows shown may differ from the server's, and the songs shown play instead.
	const settled = $derived(
		tagTypesKnown(
			albumTracks,
			filter,
			(track) => track.tags,
			(tag) => knownTags.get(data.lib, tag) !== undefined
		)
	);
	const from = $derived<PlayFrom | undefined>(
		settled
			? {
					recipe: albumRecipe(album.id, serverSort(sort) ?? undefined, filter),
					total: shown.length
				}
			: undefined
	);
	// The songs shown, as a play or a queueing resolves them: unfiltered, the whole album, in the
	// order shown. Filtered, a playlist takes just the songs shown, so its duplicate check and
	// its add agree with the rows; the queue still goes by the recipe.
	const adding = $derived({
		...collection(
			'album',
			album.id,
			albumTitle(album.title),
			shown.length,
			async () => (isFiltered(filter) ? shown : albumTracks),
			from?.recipe
		),
		...(isFiltered(filter) && { refs: playables(shown) })
	});
	/** Plays the songs shown, from the header's Play or the ⋯ menu's. */
	const play = $derived(shown.length ? () => player.play(shown, 0, context, from) : undefined);
	const kinds = { album: 'Album', ep: 'EP', single: 'Single', compilation: 'Compilation' };
	const kind = $derived(
		[kinds[album.type], releaseYear(album.releaseDate)].filter(Boolean).join(' · ')
	);

	// Incomplete is information, never an error (`requirements/albums.md` §4).
	const completeness = $derived.by(() => {
		const parts = [];
		if (album.trackTotal !== null && album.trackCount < album.trackTotal) {
			parts.push(`${album.trackCount} of ${album.trackTotal} tracks`);
		}
		if (album.discTotal !== null && album.discCount < album.discTotal) {
			parts.push(`${album.discCount} of ${album.discTotal} discs`);
		}
		return parts.join(' · ');
	});
</script>

<svelte:head><title>{albumTitle(album.title)} · Jewelcase</title></svelte:head>

<DetailHeader
	held={held.status}
	{kind}
	title={albumTitle(album.title)}
	image={album.image}
	seed={album.id}
	icon="album"
	onplay={play}
>
	<span class="artists"><ArtistLinks artists={album.artists} /></span>
	{#if Object.keys(album.tags).length}<TagLinks tags={album.tags} />{/if}
	<span>
		{plural(album.trackCount, 'song')} · {formatLength(album.durationUs)}
		{#if completeness}· <span class="incomplete">{completeness}</span>{/if}
	</span>
	{#snippet actions()}
		<DownloadButton
			as="button"
			kind="album"
			library={data.lib}
			id={album.id}
			label={adding.label}
		/>
		{#if albumTracks.length}
			<MoreButton
				target={{
					kind: 'card',
					card: albumCard(album),
					adding,
					pin: { kind: 'album', id: album.id },
					play
				}}
				variant="outlined"
			/>
		{/if}
	{/snippet}
</DetailHeader>

<TrackToolbar
	libraryId={data.lib}
	fields={ALBUM_FIELDS}
	{sort}
	onsort={showSorted}
	{filter}
	onfilter={showFiltered}
/>
<TrackList
	tracks={marks.unhidden(data.lib, shown)}
	variant="album"
	{sort}
	onsort={showSorted}
	filtered={isFiltered(filter)}
	{context}
	{from}
	empty={isFiltered(filter) ? 'No songs on this album carry these tags.' : undefined}
/>

<style>
	.artists {
		color: var(--text);
		font-weight: 600;
	}

	.incomplete {
		color: var(--text);
	}
</style>
