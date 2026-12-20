<script lang="ts">
	// The search box: the top bar's on every page, and the search page's own on a phone, which has
	// no top bar. Typing in it shows the search page, its results updating as the user types with
	// no submit step (`requirements/search.md` §7); started from another page, the search offers
	// to keep to the container that page shows (§5). An empty box offers the recent searches (§6).
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { navigating, page } from '$app/state';
	import { readTab, tabParams } from '$lib/search-tabs';
	import { FROM_PARAM, WITHIN_PARAM, containerOf, scopeParams } from '$lib/search-scope';
	import { searchField } from '$lib/search/box';
	import { settler } from '$lib/search/settler';
	import Icon from './Icon.svelte';
	import RecentSearches from './search/RecentSearches.svelte';

	let input: HTMLInputElement;
	let list = $state<HTMLElement>();
	/** Whether the search page is the page shown, whose query the box holds. */
	const onSearch = $derived(page.route.id === '/search');
	/** The query the page shows: the search page's, and none on any other page. */
	const shownQuery = $derived(onSearch ? (page.url.searchParams.get('q') ?? '') : '');
	// svelte-ignore state_referenced_locally
	let text = $state(shownQuery);
	const libraryId = $derived(page.data.library?.id ?? '');

	// The keys that go to search focus this box while it is drawn.
	$effect(() => searchField(input));

	// Recent searches are offered while the box is focused and empty (`requirements/search.md` §6).
	let focused = $state(false);
	const offering = $derived(focused && !text);

	// Follow the URL, so Back restores the box, and leaving search empties it. Not while typing: a
	// navigation finishing mid-word must not undo the keystrokes after it.
	$effect(() => {
		const q = shownQuery;
		if (document.activeElement !== input) text = q;
	});

	/**
	 * Shows the search for `query`. On the search page it takes the place of the one shown, on the
	 * same tab and with the same container offered or kept to (`requirements/search.md` §5), so
	 * Back leaves search in one step; from another page it is a new entry, offered to keep to the
	 * container that page shows, so Back returns to the page.
	 */
	function show(query: string) {
		const params = onSearch ? page.url.searchParams : new URLSearchParams();
		const from = onSearch ? params.get(FROM_PARAM) : containerOf(page.route.id, page.params);
		const search = new URLSearchParams({
			...(query && { q: query }),
			...(query && tabParams(readTab(params))),
			...scopeParams(from, query !== '' && params.has(WITHIN_PARAM))
		});
		const rest = search.size ? `?${search}` : '';
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve() plus a query string
		void goto(`${resolve('/search')}${rest}`, {
			replaceState: onSearch,
			keepFocus: true,
			noScroll: true
		});
	}

	function oninput() {
		if (text.trim()) show(text);
		else clear();
	}

	/**
	 * Empties the box, which stays, offering the recent searches; on the search page, or with the
	 * first keystroke's navigation to it still loading, it stays there, so the page never lands on
	 * results for a query the box no longer holds.
	 */
	function clear() {
		// Emptying the box leaves the search it held, now and not once the page has followed, which
		// may keep it under a new ID: the recent searches offered meanwhile are read again for that
		// change, and one read after the page followed would name the old ID, which removes nothing.
		settler.leave();
		text = '';
		if (onSearch || navigating.to?.route.id === '/search') show('');
	}

	function onkeydown(e: KeyboardEvent) {
		if (e.key === 'Enter' && text.trim()) settler.settle();
		else if (e.key === 'Escape') {
			e.preventDefault();
			if (text) clear();
			else input.blur();
		} else if (e.key === 'ArrowDown' && offering) {
			e.preventDefault();
			list?.querySelector<HTMLElement>('.query')?.focus();
		}
	}

	/** Up and down move between the offered searches, and up from the first returns to the box. */
	function onlistkeydown(e: KeyboardEvent) {
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
		e.preventDefault();
		const queries = [...(list?.querySelectorAll<HTMLElement>('.query') ?? [])];
		const at = queries.indexOf(document.activeElement as HTMLElement);
		const next = at + (e.key === 'ArrowDown' ? 1 : -1);
		if (next < 0) input.focus();
		else queries[Math.min(next, queries.length - 1)]?.focus();
	}

	function onfocusin() {
		if (focused) return;
		focused = true;
	}

	function onfocusout(e: FocusEvent) {
		const within = (e.currentTarget as Element).contains(e.relatedTarget as Node | null);
		if (!within) focused = false;
	}

	function choose(query: string) {
		text = query;
		show(query);
	}
</script>

<div class="wrap" {onfocusin} {onfocusout}>
	<div class="search">
		<Icon name="search" size={16} />
		<input
			bind:this={input}
			bind:value={text}
			{oninput}
			{onkeydown}
			type="search"
			placeholder="Search"
			aria-label="Search the library"
			aria-keyshortcuts="/ Control+K Meta+K"
			autocomplete="off"
			spellcheck="false"
		/>
		{#if text}
			<button type="button" class="icon" aria-label="Clear search" onclick={clear}>
				<Icon name="close" size={14} />
			</button>
		{/if}
	</div>
	{#if offering}
		<!-- Pressing here must not take focus from the box first, or the list would close
		     before the press lands; a press or choice in it returns focus to the box, and arrow
		     keys move between the searches. Every action is a button, so no listener is the only
		     way to reach one. -->
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="offer"
			bind:this={list}
			onmousedown={(e) => e.preventDefault()}
			onclick={() => input.focus()}
			onkeydown={onlistkeydown}
		>
			<RecentSearches {libraryId} onpick={choose} />
		</div>
	{/if}
</div>

<style>
	.wrap {
		position: relative;
	}

	.search {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		height: 36px;
		padding: 0 var(--space-2) 0 var(--space-3);
		border-radius: var(--radius-m);
		background: var(--fill);
		color: var(--muted);
	}

	.search:focus-within {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}

	input {
		flex: 1;
		min-width: 0;
		border: 0;
		outline: 0;
		background: transparent;
		color: var(--text);
		font: inherit;
	}

	input::-webkit-search-cancel-button {
		display: none;
	}

	button {
		border: 0;
		background: transparent;
		font: inherit;
		cursor: pointer;
	}

	.icon {
		display: grid;
		flex: none;
		place-items: center;
		width: 22px;
		height: 22px;
		border-radius: 50%;
		color: var(--muted);
	}

	.icon:hover {
		background: var(--fill-hover);
		color: var(--text);
	}

	.icon:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}

	.offer {
		position: absolute;
		top: calc(100% + var(--space-1));
		left: 0;
		right: 0;
		z-index: 10;
		max-height: min(60vh, 420px);
		overflow-y: auto;
		padding: var(--space-1);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
		background: var(--overlay-solid);
		box-shadow: var(--shadow);
	}

	/* Nothing to offer draws no frame. */
	.offer:not(:has(:global(.query))) {
		display: none;
	}
</style>
