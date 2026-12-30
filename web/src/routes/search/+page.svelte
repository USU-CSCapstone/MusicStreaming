<script lang="ts">
	import { marks } from '$lib/marks.svelte';
	import { onMount } from 'svelte';
	import type { NavigationTarget } from '@sveltejs/kit';
	import { beforeNavigate, invalidate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { navigating } from '$app/state';
	import { view } from '$lib/adding.svelte';
	import { searchSection } from '$lib/api/client';
	import type { LyricMatch, PlayContext, SearchSectionType } from '$lib/api/types';
	import { resultCard } from '$lib/cards';
	import CollectionView from '$lib/components/CollectionView.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import LyricMatches from '$lib/components/LyricMatches.svelte';
	import SearchBox, { settler } from '$lib/components/SearchBox.svelte';
	import SearchScope from '$lib/components/SearchScope.svelte';
	import SearchTabs from '$lib/components/SearchTabs.svelte';
	import TopResult from '$lib/components/TopResult.svelte';
	import MoreButton from '$lib/components/menu/MoreButton.svelte';
	import TrackList from '$lib/components/TrackList.svelte';
	import TrackToolbar from '$lib/components/collection/TrackToolbar.svelte';
	import { DEPENDS, reloadOnChange } from '$lib/live.svelte';
	import { Paged } from '$lib/paged.svelte';
	import { prefs } from '$lib/prefs.svelte';
	import { tagTypePlural } from '$lib/tags';
	import type { Selected } from '$lib/recent';
	import { searchRecipe, type PlayFrom } from '$lib/queue';
	import { HELD, SEARCH_DEPENDENCY, scopeParams } from '$lib/search-scope';
	import { tabHref, tabLabel, type Tab } from '$lib/search-tabs';
	import { currentSort, showSorted } from '$lib/sort-url';
	import { FIELDS, serverSort } from '$lib/sorting';
	import { sortTracks } from '$lib/track-sort';
	import ViewToggle from '$lib/components/ViewToggle.svelte';

	let { data } = $props();

	const titles = {
		tracks: 'Songs',
		albums: 'Albums',
		artists: 'Artists',
		playlists: 'Playlists',
		tags: 'Tags',
		lyrics: 'Lyrics'
	};

	/** A section's title: a tags section's is its type of tag's, such as Genres. */
	const title = (section: { type: keyof typeof titles; tagType?: string }) =>
		section.type === 'tags' && section.tagType
			? tagTypePlural(section.tagType, tagTypes)
			: titles[section.type];

	// A tab's matches, a page at a time as the list scrolls, read again when the library changes
	// what its type would find. Lyric matches are songs, so they read again as a song list does.
	const paged = $derived.by(() => {
		const { tab, section } = data;
		if (!tab || !section) return null;
		return new Paged(
			section.first,
			(cursor, limit) =>
				searchSection(fetch, data.lib, tab.type, data.q, { ...section.query, cursor, limit }),
			data.lib,
			DEPENDS[tab.type === 'lyrics' ? 'tracks' : tab.type],
			data.since
		);
	});
	const searched = $derived(Boolean(data.results || data.section));

	/** What a device's answer says of the lyrics it did not search, each in its own words. */
	const NOTICES = {
		partial: 'Some lyrics were not searched on this device.',
		indexing: 'Lyrics are being made ready to search.'
	};
	// A tab's answer is its first page's. Only a device's answer says it.
	const coverage = $derived(data.results?.lyricCoverage ?? data.section?.first.lyricCoverage);
	const lyricNotice = $derived(coverage ? NOTICES[coverage] : null);
	// The Lyrics tab does not say nothing matched while the lyrics are not yet searched.
	const tabIndexing = $derived(data.tab?.type === 'lyrics' && coverage === 'indexing');
	// While lyrics are being made ready, the search is asked again once a build ends (and a download
	// pass, which announces the same), so its matches show with no keystroke. Asking again while a
	// navigation is pending would take the navigation over and drop the newer query or click, so
	// it asks nothing then: the pending load reads `since` before it searches, and finds any build
	// that ended meanwhile itself.
	$effect(() => {
		if (coverage !== 'indexing') return;
		return reloadOnChange(
			data.lib,
			['downloads'],
			async () => {
				if (!navigating.to) await invalidate(SEARCH_DEPENDENCY);
			},
			data.since
		);
	});
	// The container the search was started from, which every link keeps, and the one it keeps
	// to, which what it plays keeps to as well (`requirements/search.md` §5).
	const scope = $derived(scopeParams(data.container?.within ?? null, data.within));
	const narrowedTo = $derived(data.within ? (data.container?.within ?? null) : null);
	const sections = $derived(
		paged && data.tab
			? paged.total
				? [
						{
							type: data.tab.type,
							tagType: data.tab.tagType,
							items: paged.items,
							total: paged.total
						}
					]
				: []
			: (data.results?.sections ?? [])
	);
	const top = $derived(data.results?.top ?? null);
	// All is told afresh with every search whether the library holds no music. A tab has only the
	// count the app loaded as it started, which a scan since may have filled, so it takes the
	// library for empty only when it found nothing too (`requirements/search.md` §8).
	const libraryEmpty = $derived(
		data.results ? data.results.libraryEmpty : !sections.length && data.library?.trackCount === 0
	);
	// What the search nearly found, where it found nothing: on a tab, of the tab's type alone.
	const nearMisses = $derived(data.results?.nearMisses ?? data.section?.first.nearMisses ?? []);
	// What nothing found on a tab is called, as the tab is.
	const tagTypes = $derived(data.tagTypes ?? []);
	const looking = $derived(tabLabel(data.tab, tagTypes)?.toLowerCase() ?? 'music');

	/**
	 * The tab that holds every match of `section`, which on All it leads to: its own, as every
	 * section is a tab, the tags' of its type of tag.
	 */
	function tabOf(section: { type: SearchSectionType; tagType?: string }): Tab | undefined {
		if (section.type !== 'tags') return { type: section.type };
		return section.tagType ? { type: 'tags', tagType: section.tagType } : undefined;
	}
	// Songs come in match order; sorted, they play as shown (`requirements/conventions.md` §4.1).
	// All sorts the few it shows itself; the Songs tab's come sorted by the server.
	const sort = $derived(currentSort(FIELDS));
	const songs = $derived.by(() => {
		const found = sections.find((s) => s.type === 'tracks')?.items ?? [];
		const tracks = found.flatMap((r) => (r.track ? [r.track] : []));
		return paged ? tracks : [...sortTracks(tracks, sort)];
	});

	// The songs the search finds, in its ranking, which the server resolves to the end. Unsorted,
	// the songs shown are the first of them. The top result, a track, always plays first of them.
	const ranked = $derived<PlayFrom | undefined>(
		data.q
			? {
					recipe: searchRecipe(data.q, null, narrowedTo),
					total: sections.find((s) => s.type === 'tracks')?.total ?? songs.length
				}
			: undefined
	);
	// Sorted, the Songs tab shows the first of every song found in the server's sort, which a
	// sorted recipe resolves to the end; All sorts only the few it shows, which play as shown.
	const from = $derived.by((): PlayFrom | undefined => {
		const server = serverSort(sort);
		if (!ranked || !sort) return ranked;
		if (!paged || !server) return undefined;
		return { recipe: searchRecipe(data.q, server, narrowedTo), total: ranked.total };
	});
	// What plays records the search as it was: kept to a container, and sorted by the server.
	const context = $derived.by((): PlayContext => {
		const server = paged ? serverSort(sort) : null;
		return {
			type: 'search',
			query: data.q ?? '',
			section: 'tracks',
			...(narrowedTo && { within: narrowedTo }),
			...(server && { sort: { field: server.sort, order: server.order } })
		};
	});

	// Lyric matches, but those whose songs the user has hidden since; each plays its song, then
	// those after it, in what it matched.
	const lyrics = $derived.by((): LyricMatch[] => {
		const found = sections.find((s) => s.type === 'lyrics')?.items ?? [];
		const matches = found.flatMap((r) => (r.lyric ? [r.lyric] : []));
		return matches.filter((match) => !marks.hidden(data.lib, match.track.id));
	});
	const lyricContext = $derived<PlayContext>({
		type: 'search',
		query: data.q ?? '',
		section: 'lyrics',
		...(narrowedTo && { within: narrowedTo })
	});

	// All the songs the search finds, in the order shown, which only queues. Sorted on All, there
	// is no recipe for the order shown, and the rows queue one by one.
	const everySong = $derived(from ? view('all songs found', from.total, from.recipe) : null);

	// A search is kept once it settles (`$lib/recent`): the user opens or plays one of its
	// results, submits it in the box, or leaves it after it has stood a moment.
	$effect(() => settler.shown(data.library?.id ?? '', data.q ?? ''));

	/** The routes of the results a search can open, by the type of result each opens. */
	const OPENS = {
		'/albums/[id]': 'album',
		'/artists/[id]': 'artist',
		'/playlists/[id]': 'playlist',
		'/tags/[id]': 'tag'
	} as const;

	/**
	 * Whether `to` opens one of these results, and which, where it is an album or an artist,
	 * which a recent search can name.
	 */
	function opened(to: NavigationTarget | null): { selected?: Selected } | undefined {
		const id = to?.params?.id;
		const type = OPENS[to?.route.id as keyof typeof OPENS];
		if (!id || !type || !sections.some((s) => s.items.some((r) => r[type]?.id === id))) {
			return undefined;
		}
		return type === 'album' || type === 'artist' ? { selected: { type, id } } : {};
	}

	beforeNavigate(({ to, willUnload }) => {
		// Another query is still the same search.
		if (to?.route.id === '/search') return;
		const result = opened(to);
		if (result) settler.settle(result.selected);
		settler.leave(willUnload);
	});

	// Closing the page or the app, which a phone may do without warning.
	onMount(() => {
		const closing = () => settler.leave(true);
		addEventListener('pagehide', closing);
		return () => removeEventListener('pagehide', closing);
	});
</script>

<svelte:head><title>{data.q ? `${data.q} · ` : ''}Search · Jewelcase</title></svelte:head>

<!-- The sidebar holds the box on wide screens; at phone width this page does. -->
<div class="box"><SearchBox /></div>

{#if searched && !libraryEmpty}
	{#if data.container}
		<SearchScope q={data.q} tab={data.tab} container={data.container} within={data.within} />
	{/if}
	<SearchTabs
		q={data.q}
		current={data.tab}
		{scope}
		holds={data.within && data.container ? HELD[data.container.kind] : undefined}
	/>
{/if}

{#if !searched}
	<p class="state muted">Search songs, albums, artists, and playlists.</p>
	<!-- Each type's tags to browse, which on a phone, without the sidebar, are only here. -->
	{#if tagTypes.length}
		<nav class="browse" aria-label="Browse tags">
			{#each tagTypes as type (type.key)}
				<a href="{resolve('/tags')}?{new URLSearchParams({ type: type.key })}">
					<Icon name="tag" size={18} />
					{tagTypePlural(type.key, tagTypes)}
				</a>
			{/each}
		</nav>
	{/if}
{:else if sections.length === 0}
	<!-- "No music yet" and "nothing matches" call for different responses (`requirements/search.md` §8). -->
	<div class="state">
		{#if tabIndexing}
			<p class="muted">{lyricNotice}</p>
		{:else if libraryEmpty}
			<h2>You have no music yet</h2>
			<p class="muted">Songs appear here once the library has been scanned.</p>
		{:else}
			<h2>No {looking} {looking === 'music' ? 'matches' : 'match'} “{data.q}”</h2>
			{#if nearMisses.length}
				<p class="muted">
					Did you mean
					{#each nearMisses as miss, i (miss)}
						{#if i > 0},
						{/if}<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in search-tabs.ts -->
						<a href={tabHref(miss, data.tab, scope)}>{miss}</a>
					{/each}?
				</p>
			{:else}
				<p class="muted">Check the spelling, or try fewer words.</p>
			{/if}
			{#if lyricNotice}<p class="muted">{lyricNotice}</p>{/if}
		{/if}
	</div>
{:else}
	{#if !data.tab && top}
		<TopResult
			result={top}
			{context}
			from={ranked}
			lyrics={{ tracks: lyrics.map((match) => match.track), context: lyricContext }}
			onact={(selected) => settler.settle(selected)}
		/>
	{/if}
	{#each sections as section (`${section.type}:${section.tagType ?? ''}`)}
		{@const tab = data.tab ? undefined : tabOf(section)}
		<section>
			<header>
				<!-- On All, a section leads to its tab, which holds every match (`requirements/search.md` §4). -->
				{#if tab}
					<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved in search-tabs.ts -->
					<h2><a href={tabHref(data.q, tab, scope)}>{title(section)}</a></h2>
				{:else}
					<h2>{title(section)}</h2>
				{/if}
				<div class="actions">
					{#if tab && section.total > section.items.length}
						<a class="all" href={tabHref(data.q, tab, scope)}>Show all {section.total}</a>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					{/if}
					{#if section.type === 'tracks' && everySong}<MoreButton
							target={{ kind: 'view', label: everySong.label, adding: everySong }}
							variant="outlined"
						/>{/if}
					{#if section.type !== 'tracks' && section.type !== 'lyrics'}<ViewToggle
							kind="search"
						/>{/if}
				</div>
			</header>
			{#if section.type === 'lyrics' && lyricNotice}<p class="muted">{lyricNotice}</p>{/if}
			{#if section.type === 'tracks'}
				<TrackToolbar libraryId={data.lib} fields={FIELDS} {sort} onsort={showSorted} />
				<TrackList
					tracks={marks.unhidden(data.lib, songs)}
					sentinel={paged?.sentinel}
					{sort}
					onsort={showSorted}
					{context}
					{from}
					onplay={(track) => settler.settle({ type: 'track', id: track.id })}
				/>
			{:else if section.type === 'lyrics'}
				<LyricMatches
					matches={lyrics}
					context={lyricContext}
					sentinel={paged?.sentinel}
					onplay={(track) => settler.settle({ type: 'track', id: track.id })}
				/>
			{:else}
				<CollectionView
					view={prefs.viewOf('search')}
					cards={section.items.flatMap((r) => resultCard(r) ?? [])}
					sentinel={paged?.sentinel}
				/>
			{/if}
		</section>
	{/each}
	<!-- With no lyric matches, All has no Lyrics section to say what was not searched in. -->
	{#if lyricNotice && !data.tab && !sections.some((s) => s.type === 'lyrics')}
		<section>
			<header><h2>Lyrics</h2></header>
			<p class="muted">{lyricNotice}</p>
		</section>
	{/if}
{/if}

<style>
	.box {
		display: none;
		margin-bottom: var(--space-5);
	}

	section {
		margin-bottom: var(--space-6);
	}

	.browse {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: var(--space-2);
		margin-top: var(--space-5);
	}

	.browse a {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		min-height: 44px;
		padding: 0 var(--space-4);
		border: 1px solid var(--border);
		border-radius: 22px;
		background: var(--surface);
		color: var(--text);
		text-decoration: none;
	}

	.browse a:hover {
		background: var(--surface-hover);
	}

	section header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		margin-bottom: var(--space-4);
	}

	h2 a {
		color: inherit;
		text-decoration: none;
	}

	h2 a:hover,
	.all:hover {
		text-decoration: underline;
	}

	.actions {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}

	.all {
		color: var(--text-muted);
		font-weight: 600;
		text-decoration: none;
		white-space: nowrap;
	}

	h2 {
		font-size: 20px;
	}

	.state {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin-top: 10vh;
		text-align: center;
	}

	.state p {
		margin: 0;
	}

	.state a {
		color: var(--accent);
	}

	@media (max-width: 767px) {
		.box {
			display: block;
		}
	}
</style>
