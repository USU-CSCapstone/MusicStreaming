<script lang="ts">
	import { marks } from '$lib/marks.svelte';
	import { view } from '$lib/adding.svelte';
	import { listTracks } from '$lib/api/client';
	import DownloadButton from '$lib/components/DownloadButton.svelte';
	import type { PlayContext } from '$lib/api/types';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import MoreButton from '$lib/components/menu/MoreButton.svelte';
	import TrackList from '$lib/components/TrackList.svelte';
	import TrackToolbar from '$lib/components/collection/TrackToolbar.svelte';
	import { isFiltered, showFiltered, shownFilter } from '$lib/filters';
	import { plural } from '$lib/format';
	import { Paged } from '$lib/paged.svelte';
	import { shownStatus } from '$lib/downloads/shown.svelte';
	import { DEPENDS } from '$lib/live.svelte';
	import { libraryRecipe, type PlayFrom } from '$lib/queue';
	import { showSorted } from '$lib/sort-url';
	import { FIELDS } from '$lib/sorting';

	let { data } = $props();

	const held = shownStatus(() => ({ kind: 'library', library: data.lib, id: data.lib }));

	const tracks = $derived(
		new Paged(
			data.tracks,
			(cursor, limit) => listTracks(fetch, data.lib, { ...data.query, cursor, limit }),
			data.lib,
			DEPENDS.tracks,
			data.since
		)
	);
	const filtered = $derived(isFiltered(data.filter));

	// A filtered list is a filtered view, which a play records as what it was played from
	// (`requirements/playlists.md` Overview, `requirements/analytics.md` §1).
	const context: PlayContext = $derived(
		filtered
			? { type: 'filter', filter: { tagAll: data.filter.all, tagAny: data.filter.any } }
			: { type: 'library' }
	);
	// The library under the loaded filter, in the order shown, as the server resolves it.
	const from = $derived<PlayFrom>({
		recipe: libraryRecipe({ sort: data.query.sort, order: data.query.order }, data.filter),
		total: tracks.total
	});
	// All of them, in the order shown, which only queues: there is no entity to add to a playlist.
	const all = $derived(view('all songs', tracks.total, from.recipe));
</script>

<svelte:head><title>Songs · Jewelcase</title></svelte:head>

<!-- Songs are always a list: a grid of one album cover per song says nothing. -->
<PageHeader
	title="Songs"
	held={filtered ? undefined : held.status}
	subtitle={plural(tracks.total, 'song')}
>
	{#snippet actions()}
		<!-- A filtered list is a view of the library, not the library, so it is not downloaded. -->
		{#if !filtered}
			<DownloadButton
				as="button"
				kind="library"
				library={data.lib}
				id={data.lib}
				label="the library"
			/>
		{/if}
		{#if tracks.total}
			<MoreButton
				target={{
					kind: 'view',
					label: all.label,
					adding: all,
					pin: filtered ? undefined : { kind: 'library', id: data.lib }
				}}
				variant="outlined"
			/>
		{/if}
	{/snippet}
</PageHeader>
<!-- An empty library has nothing to sort or filter. -->
{#if tracks.total || filtered}
	<TrackToolbar
		libraryId={data.lib}
		fields={FIELDS}
		sort={data.sort}
		onsort={showSorted}
		filter={data.filter}
		onfilter={showFiltered}
	/>
{/if}
<TrackList
	tracks={marks.unhidden(data.lib, tracks.items)}
	sentinel={tracks.sentinel}
	sort={data.sort}
	onsort={showSorted}
	filtered={isFiltered(shownFilter(data.filter))}
	{context}
	{from}
	empty={filtered
		? 'No songs carry these tags.'
		: 'No songs yet. They appear here as the library is scanned.'}
/>
