<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { contextMenu } from '$lib/actions/context-menu';
	import { cardTarget } from '$lib/actions/target';
	import { albumCard, playlistCard, tagCard } from '$lib/cards';
	import { COLLECTIONS } from '$lib/collections/kinds';
	import { deleted } from '$lib/deletions.svelte';
	import { plural } from '$lib/format';
	import { writeSortParams } from '$lib/sort-params';
	import { DEPENDS, Live } from '$lib/live.svelte';
	import { tagTypeHref, tagTypeName } from '$lib/tags';
	import Artwork from '$lib/components/Artwork.svelte';
	import Shelf from '$lib/components/collection/Shelf.svelte';
	import KeptShelf from '$lib/components/home/KeptShelf.svelte';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import { _readHome } from './+page';

	// The library's front page: a greeting, the playlists changed last as quick tiles, and shelves
	// of what was added, what was left in the queue, and the first type of tag.

	let { data } = $props();

	// What the library shows reads again, in place, when it changes on the device.
	const shown = $derived(
		new Live(
			{ albums: data.albums, playlists: data.playlists, tags: data.tags },
			() => _readHome(fetch, data.lib, data.tagType),
			data.lib,
			DEPENDS.home,
			data.since
		)
	);
	// Deleted ones go at once, while their Undo is still on offer.
	const quick = $derived(shown.value.playlists.filter((p) => !deleted.has(p.id)));
	const library = $derived(page.data.library);
	const tagTypes = $derived(page.data.tagTypes ?? []);
	// "Show all" for Recently added: every album, newest first.
	const newest = writeSortParams(new URL(resolve('/albums'), page.url), {
		key: 'dateAdded',
		order: 'desc'
	});
	const typeName = $derived(data.tagType ? tagTypeName(data.tagType, tagTypes) : '');

	/** What the hour of the day is greeted with. */
	function greeting(hour: number) {
		if (hour < 12) return 'Good morning';
		return hour < 18 ? 'Good afternoon' : 'Good evening';
	}
</script>

<svelte:head><title>Home · Jewelcase</title></svelte:head>

<PageHeader
	title={greeting(new Date().getHours())}
	subtitle={library ? `${library.name} · ${plural(library.trackCount, 'song')}` : undefined}
/>

{#if quick.length > 0}
	<ul class="quick" aria-label="Recent playlists">
		{#each quick.map(playlistCard) as card (card.id)}
			<li {@attach contextMenu(() => cardTarget(card))}>
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in cards.ts -->
				<a href={card.href}>
					<Artwork
						image={card.image}
						seed={card.id}
						size={48}
						hue={card.hue}
						icon={card.icon}
						shape={card.shape}
					/>
					<span class="title">{card.title}</span>
				</a>
			</li>
		{/each}
	</ul>
{/if}

{#if shown.value.albums.length > 0}
	<Shelf
		title="Recently added"
		cards={shown.value.albums.map(albumCard)}
		more={newest.pathname + newest.search}
	/>
{:else}
	<p class="empty muted">{COLLECTIONS.album.empty}</p>
{/if}
<KeptShelf />
{#if data.tagType && shown.value.tags.length > 0}
	<Shelf
		title="Browse by {typeName.toLowerCase()}"
		cards={shown.value.tags.map(tagCard)}
		more={tagTypeHref(data.tagType)}
	/>
{/if}

<style>
	.quick {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
		gap: 10px;
		margin: 0 0 var(--space-6);
		padding: 0;
		list-style: none;
	}

	.quick a {
		display: flex;
		align-items: center;
		gap: 12px;
		min-width: 0;
		padding: 8px;
		border-radius: 14px;
		background: var(--material-chrome);
		color: inherit;
		text-decoration: none;
	}

	.quick a:hover {
		background: var(--fill-hover);
	}

	.quick :global(.art) {
		flex: none;
		width: 48px;
	}

	.title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		font-weight: 600;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.empty {
		padding: var(--space-6) 0;
	}

	@media (max-width: 767px) {
		.quick {
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: 8px;
		}
	}
</style>
