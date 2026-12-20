<script lang="ts">
	// The library's recent searches, which a search surface offers while its box is empty
	// (`requirements/search.md` §6). Removing and clearing apply at once, offline too, and reach the
	// server through the sync log (`requirements/general.md` §3.4). The list follows the device's
	// copy as every list does (`$lib/live.svelte`): a copy that has just taken over from the server
	// may not hold yet a search the server kept meanwhile. Shows nothing when there are none.
	import { listRecentSearches } from '$lib/api/client';
	import type { RecentSearch } from '$lib/api/types';
	import { catalog } from '$lib/catalog/client.svelte';
	import { reloadOnChange } from '$lib/live.svelte';
	import { changeSearches, searchChanges, searchesReadable } from '$lib/search/settler';
	import Icon from '../Icon.svelte';

	let {
		libraryId,
		onpick
	}: {
		libraryId: string;
		/** The user chose a search to run again. */
		onpick: (query: string) => void;
	} = $props();

	let recent = $state<RecentSearch[]>([]);

	/** Reads the list. One that cannot be read leaves what is shown, which is none at first. */
	async function load() {
		if (!libraryId) return;
		for (;;) {
			const made = searchChanges();
			let items: RecentSearch[];
			try {
				await searchesReadable(libraryId);
				items = (await listRecentSearches(fetch, libraryId)).items;
			} catch {
				return;
			}
			// A change made here while it was read may not be in it, and would be undone on screen.
			if (made !== searchChanges()) continue;
			recent = items;
			return;
		}
	}

	$effect(() => {
		const library = libraryId;
		if (!library) return;
		const since = catalog.changes;
		void load();
		return reloadOnChange(library, ['searches'], load, since);
	});

	function remove(r: RecentSearch) {
		recent = recent.filter((other) => other.id !== r.id);
		if (!changeSearches('deleteSearch', { libraryId, id: r.id, query: r.query })) void load();
	}

	function clearAll() {
		recent = [];
		if (!changeSearches('clearSearches', { libraryId })) void load();
	}
</script>

{#if recent.length}
	<div class="recent" role="region" aria-label="Recent searches">
		<header>
			<span>Recent searches</span>
			<button type="button" class="clear-all" onclick={clearAll}>Clear all</button>
		</header>
		<ul>
			{#each recent as r (r.id)}
				<li>
					<button type="button" class="query" onclick={() => onpick(r.query)}>{r.query}</button>
					<button
						type="button"
						class="icon"
						aria-label="Remove “{r.query}” from recent searches"
						onclick={() => remove(r)}
					>
						<Icon name="close" size={12} />
					</button>
				</li>
			{/each}
		</ul>
	</div>
{/if}

<style>
	button {
		border: 0;
		background: transparent;
		font: inherit;
		cursor: pointer;
	}

	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: var(--space-1) var(--space-2);
		color: var(--text-muted);
		font-size: 12px;
	}

	.clear-all {
		padding: 2px var(--space-1);
		border-radius: var(--radius-s);
		color: var(--accent);
		font-size: 12px;
	}

	.clear-all:hover {
		background: var(--accent-soft);
	}

	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	li {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		padding-right: var(--space-1);
		border-radius: var(--radius-s);
	}

	li:hover,
	li:focus-within {
		background: var(--surface-hover);
	}

	.query {
		flex: 1;
		min-width: 0;
		/* A comfortable target for touch. */
		min-height: 36px;
		padding: 0 var(--space-2);
		overflow: hidden;
		color: var(--text);
		text-align: left;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.icon {
		display: grid;
		flex: none;
		place-items: center;
		width: 22px;
		height: 22px;
		border-radius: 50%;
		color: var(--text-muted);
	}

	.icon:hover {
		background: var(--surface-hover);
		color: var(--text);
	}

	.query:focus-visible,
	.clear-all:focus-visible,
	.icon:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}
</style>
