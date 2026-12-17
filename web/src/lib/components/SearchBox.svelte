<script lang="ts" module>
	/** Where clearing the box returns to: the page the user was on before searching. */
	let returnTo: string | null = null;
</script>

<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { readTab, tabParams } from '$lib/search-tabs';
	import { FROM_PARAM, WITHIN_PARAM, containerOf, scopeParams } from '$lib/search-scope';
	import { settler } from '$lib/search/settler';
	import Icon from './Icon.svelte';
	import RecentSearches from './search/RecentSearches.svelte';

	let input: HTMLInputElement;
	let list = $state<HTMLElement>();
	let text = $state(page.url.searchParams.get('q') ?? '');
	const searching = $derived(page.route.id === '/search');
	const libraryId = $derived(page.data.library?.id ?? '');

	// Recent searches are offered while the box is focused and empty (`requirements/search.md` §6).
	let focused = $state(false);
	const offering = $derived(focused && !text);

	// Follow the URL, so leaving search clears the box and Back restores it. Not while
	// typing: a navigation finishing mid-word must not undo the keystrokes after it.
	$effect(() => {
		const q = searching ? (page.url.searchParams.get('q') ?? '') : '';
		if (document.activeElement !== input) text = q;
	});

	function search() {
		if (!searching) returnTo = page.url.pathname + page.url.search;
		// Results update as the user types, with no submit step (`requirements/search.md` §7).
		// Each keystroke replaces the entry, so Back leaves search in one step. The tab stays, and
		// so does the container the search was started from, offered or kept to
		// (`requirements/search.md` §5).
		const params = page.url.searchParams;
		const tab = searching ? readTab(params) : null;
		const from = searching ? params.get(FROM_PARAM) : containerOf(page.route.id, page.params);
		const within = searching && params.has(WITHIN_PARAM);
		const query = new URLSearchParams({
			q: text,
			...tabParams(tab),
			...scopeParams(from, within)
		});
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve() plus a query string
		void goto(`${resolve('/search')}?${query}`, {
			replaceState: searching,
			keepFocus: true,
			noScroll: true
		});
	}

	function oninput() {
		if (text.trim()) search();
		else clear();
	}

	function clear() {
		// Emptying the box leaves the search it held, now and not once the page has followed, which
		// may keep it under a new ID: the recent searches offered meanwhile are read again for that
		// change, and one read after the page followed would name the old ID, which removes nothing.
		settler.leave();
		text = '';
		if (searching) {
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- a path this app was already on
			void goto(returnTo ?? resolve('/'), { replaceState: true, keepFocus: true });
		}
		returnTo = null;
	}

	function onkeydown(e: KeyboardEvent) {
		if (e.key === 'Enter' && text.trim()) settler.settle();
		else if (e.key === 'Escape') {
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
		search();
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
		background: var(--surface-2);
		color: var(--text-muted);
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
		color: var(--text-muted);
	}

	.icon:hover {
		background: var(--surface-hover);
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
		border: 1px solid var(--border);
		border-radius: var(--radius-m);
		background: var(--surface);
		box-shadow: var(--shadow);
	}

	/* Nothing to offer draws no frame. */
	.offer:not(:has(:global(.query))) {
		display: none;
	}
</style>
