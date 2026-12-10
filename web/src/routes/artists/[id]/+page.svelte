<script lang="ts">
	import { marks } from '$lib/marks.svelte';
	import { untrack } from 'svelte';
	import { listAlbums, listTracks } from '$lib/api/client';
	import { artistTracks, collection } from '$lib/adding.svelte';
	import { albumCard, artistCard, SHAPES } from '$lib/cards';
	import CollectionView from '$lib/components/CollectionView.svelte';
	import DetailHeader from '$lib/components/DetailHeader.svelte';
	import DownloadButton from '$lib/components/DownloadButton.svelte';
	import TagLinks from '$lib/components/TagLinks.svelte';
	import MoreButton from '$lib/components/menu/MoreButton.svelte';
	import TrackList from '$lib/components/TrackList.svelte';
	import TrackToolbar from '$lib/components/collection/TrackToolbar.svelte';
	import Section from '$lib/components/collection/Section.svelte';
	import { artistName, plural } from '$lib/format';
	import { shownStatus } from '$lib/downloads/shown.svelte';
	import { DEPENDS, Live } from '$lib/live.svelte';
	import { Paged } from '$lib/paged.svelte';
	import { player } from '$lib/player.svelte';
	import { artistRecipe, type PlayFrom } from '$lib/queue';
	import { currentSort, showSorted } from '$lib/sort-url';
	import { FIELDS } from '$lib/sorting';
	import { toast } from '$lib/toast.svelte';
	import { _readArtist, _songOrder as songOrder } from './+page';

	let { data } = $props();

	const held = shownStatus(() => ({ kind: 'artist', library: data.lib, id: artist.id }));

	// The artist and their appearances read again, in place, when the library changes on the device.
	const shownArtist = $derived(
		new Live(
			{ artist: data.artist, appearances: data.appearances },
			() => _readArtist(fetch, data.lib, data.artist.id),
			data.lib,
			DEPENDS.tracks,
			data.since
		)
	);
	const artist = $derived(shownArtist.value.artist);
	const appearances = $derived(shownArtist.value.appearances);
	const context = $derived({ type: 'artist', id: artist.id, scope: 'all' } as const);
	const albums = $derived(
		new Paged(
			data.albums,
			(cursor, limit) =>
				listAlbums(fetch, data.lib, {
					artistId: artist.id,
					artistCredit: 'owned',
					sort: 'releaseDate',
					order: 'desc',
					cursor,
					limit
				}),
			data.lib,
			DEPENDS.albums,
			data.since
		)
	);
	const sort = $derived(currentSort(FIELDS));
	// The songs as the page loaded them, until another sort fetches its own first page here,
	// leaving the rest of the page as it is. Another artist starts over from what loads.
	let songs = $derived({ order: data.songs, first: data.tracks });
	$effect(() => {
		const order = songOrder(sort);
		const shown = untrack(() => songs.order);
		if (order.sort === shown.sort && order.order === shown.order) return;
		let current = true;
		listTracks(fetch, data.lib, { artistId: artist.id, ...order }).then(
			(first) => {
				if (current) songs = { order, first };
			},
			(e) => toast(`Couldn’t sort songs. ${e instanceof Error ? e.message : ''}`.trim())
		);
		return () => {
			current = false;
		};
	});
	const tracks = $derived(
		new Paged(
			songs.first,
			(cursor, limit) =>
				listTracks(fetch, data.lib, { artistId: artist.id, ...songs.order, cursor, limit }),
			data.lib,
			DEPENDS.tracks,
			data.since
		)
	);
	// The songs shown, as the server resolves them in the same order.
	const from = $derived<PlayFrom>({
		recipe: artistRecipe(artist.id, songs.order),
		total: tracks.total
	});
	// Every song the artist is credited on, which the page shows a page at a time and
	// `tracks.total` counts. Queued, it is the order shown, as the server resolves it.
	const adding = $derived(
		collection(
			'artist',
			artist.id,
			artistName(artist.name),
			tracks.total,
			artistTracks(fetch, data.lib, artist.id),
			from.recipe
		)
	);
	/** Plays the songs shown, from the header's Play or the ⋯ menu's. */
	const play = $derived(
		tracks.items.length ? () => player.play(tracks.items, 0, context, from) : undefined
	);
	const counts = $derived(
		[
			artist.albumCount > 0 ? plural(artist.albumCount, 'album') : null,
			plural(artist.trackCount, 'song')
		]
			.filter(Boolean)
			.join(' · ')
	);
</script>

<svelte:head><title>{artistName(artist.name)} · Jewelcase</title></svelte:head>

<DetailHeader
	held={held.status}
	kind="Artist"
	title={artistName(artist.name)}
	image={artist.image}
	seed={artist.id}
	icon="artist"
	shape={SHAPES.artist}
	onplay={play}
>
	<span>{counts}</span>
	{#if Object.keys(artist.tags).length}<TagLinks tags={artist.tags} />{/if}
	{#snippet actions()}
		<DownloadButton
			as="button"
			kind="artist"
			library={data.lib}
			id={artist.id}
			label={adding.label}
		/>
		{#if tracks.total}
			<MoreButton
				target={{
					kind: 'card',
					card: artistCard(artist),
					adding,
					pin: { kind: 'artist', id: artist.id },
					play
				}}
				variant="outlined"
			/>
		{/if}
	{/snippet}
</DetailHeader>

{#if artist.biography}
	<p class="bio">{artist.biography}</p>
{/if}

{#if albums.items.length}
	<Section title="Albums" count={artist.albumCount} kind="album">
		{#snippet children(view)}
			<CollectionView {view} cards={albums.items.map(albumCard)} sentinel={albums.sentinel} />
		{/snippet}
	</Section>
{/if}

{#if appearances.items.length}
	<Section title="Appears On" count={artist.appearanceCount} kind="album">
		{#snippet children(view)}
			<CollectionView {view} cards={appearances.items.map(albumCard)} />
		{/snippet}
	</Section>
{/if}

<Section title="Songs" count={tracks.total}>
	<TrackToolbar libraryId={data.lib} fields={FIELDS} {sort} onsort={showSorted} />
	<TrackList
		tracks={marks.unhidden(data.lib, tracks.items)}
		sentinel={tracks.sentinel}
		{sort}
		onsort={showSorted}
		{context}
		{from}
	/>
</Section>

<style>
	.bio {
		max-width: 70ch;
		margin: 0 0 var(--space-6);
		color: var(--muted);
		white-space: pre-line;
	}
</style>
