<script lang="ts">
	import { marks } from '$lib/marks.svelte';
	import { getTag, listAlbums, listArtists, listTracks } from '$lib/api/client';
	import { albumCard, artistCard } from '$lib/cards';
	import CollectionView from '$lib/components/CollectionView.svelte';
	import DetailHeader from '$lib/components/DetailHeader.svelte';
	import TrackList from '$lib/components/TrackList.svelte';
	import TrackToolbar from '$lib/components/collection/TrackToolbar.svelte';
	import ViewToggle from '$lib/components/ViewToggle.svelte';
	import { plural } from '$lib/format';
	import { DEPENDS, Live } from '$lib/live.svelte';
	import { Paged } from '$lib/paged.svelte';
	import { prefs } from '$lib/prefs.svelte';
	import { player } from '$lib/player.svelte';
	import { currentSort, showSorted } from '$lib/sort-url';
	import { FIELDS } from '$lib/sorting';
	import { tagTypeName } from '$lib/tags';

	// A tag's page: exactly what carries it, browsable and playable like any other collection
	// (`requirements/tags.md` §5, §7).
	let { data } = $props();

	// The tag reads again, in place, when the library changes on the device.
	const shownTag = $derived(
		new Live(
			data.tag,
			() => getTag(fetch, data.lib, data.tag.id),
			data.lib,
			DEPENDS.tags,
			data.since
		)
	);
	const tag = $derived(shownTag.value);
	const context = $derived({ type: 'tag', id: tag.id } as const);
	const sort = $derived(currentSort(FIELDS));
	const albums = $derived(
		new Paged(
			data.albums,
			(cursor, limit) =>
				listAlbums(fetch, data.lib, { tagAll: tag.id, sort: 'name', cursor, limit }),
			data.lib,
			DEPENDS.albums,
			data.since
		)
	);
	const artists = $derived(
		new Paged(
			data.artists,
			(cursor, limit) =>
				listArtists(fetch, data.lib, { tagAll: tag.id, sort: 'name', cursor, limit }),
			data.lib,
			DEPENDS.artists,
			data.since
		)
	);
	const tracks = $derived(
		new Paged(
			data.tracks,
			(cursor, limit) => listTracks(fetch, data.lib, { ...data.songs, cursor, limit }),
			data.lib,
			DEPENDS.tracks,
			data.since
		)
	);
	const counts = $derived(
		[
			plural(tag.trackCount, 'song'),
			plural(tag.albumCount, 'album'),
			plural(tag.artistCount, 'artist')
		].join(' · ')
	);
</script>

<svelte:head><title>{tag.name} · Jewelcase</title></svelte:head>

<DetailHeader
	kind={tagTypeName(tag.type, data.tagTypes)}
	title={tag.name}
	image={null}
	seed={tag.id}
	icon="tag"
	shape="tile"
	onplay={tracks.items.length ? () => player.play(tracks.items, 0, context) : undefined}
>
	<span>{counts}</span>
</DetailHeader>

{#if albums.items.length}
	<section>
		<header>
			<h2>Albums</h2>
			<ViewToggle kind="album" />
		</header>
		<CollectionView
			view={prefs.viewOf('album')}
			cards={albums.items.map(albumCard)}
			sentinel={albums.sentinel}
		/>
	</section>
{/if}

{#if artists.items.length}
	<section>
		<header><h2>Artists</h2></header>
		<CollectionView
			view={prefs.viewOf('artist')}
			cards={artists.items.map(artistCard)}
			sentinel={artists.sentinel}
		/>
	</section>
{/if}

<section>
	<header><h2>Songs</h2></header>
	<TrackToolbar libraryId={data.lib} fields={FIELDS} {sort} onsort={showSorted} />
	<TrackList
		tracks={marks.unhidden(data.lib, tracks.items)}
		sentinel={tracks.sentinel}
		{sort}
		onsort={showSorted}
		{context}
		empty="No songs carry this tag any more."
	/>
</section>

<style>
	section {
		margin-bottom: var(--space-6);
	}

	section header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: var(--space-4);
	}

	h2 {
		font-size: 20px;
	}
</style>
