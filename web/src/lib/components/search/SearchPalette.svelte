<script lang="ts">
	// The search palette: a modal over the app that searches as the user types and acts on a
	// result without leaving the page (`requirements/search.md` §4, §7). The box is a combobox
	// over a listbox of results, so focus stays in the box and the arrows move the active result:
	// Enter opens it (a song has no page, so it plays), Shift+Enter plays it and Alt+Enter queues
	// it next, each the action `actionsFor` offers, with no menu, since a popover cannot open over
	// a modal it is not inside. Empty, it offers the recent searches and the tag types to browse,
	// reached by Tab: they are buttons and links, not results. No key is printed anywhere in it.
	// Results come from the same `search()` the page uses, so offline the device answers them.
	import { beforeNavigate, goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { actionsFor, type ActionId } from '$lib/actions/registry';
	import { cardTarget, trackTarget, type Target } from '$lib/actions/target';
	import { search } from '$lib/api/client';
	import type {
		LyricMatch,
		PlayContext,
		SearchResult,
		SearchSectionType,
		TagType,
		TrackSummary
	} from '$lib/api/types';
	import { resultCard, type Card } from '$lib/cards';
	import { albumTitle, artistName, formatDuration } from '$lib/format';
	import { marks } from '$lib/marks.svelte';
	import { player } from '$lib/player.svelte';
	import { searchRecipe } from '$lib/queue';
	import type { Overlay, Selected } from '$lib/recent';
	import { containerOf, scopeParams } from '$lib/search-scope';
	import { tabHref } from '$lib/search-tabs';
	import { palette } from '$lib/search/palette.svelte';
	import { QuickSearch } from '$lib/search/quick.svelte';
	import { settler } from '$lib/search/settler';
	import { tagTypeName, tagTypePlural } from '$lib/tags';
	import Artwork from '../Artwork.svelte';
	import Icon from '../Icon.svelte';
	import RecentSearches from './RecentSearches.svelte';

	/** How many of each section a search asks for. */
	const SECTION_LIMIT = 4;
	/** How many albums, artists and playlists are shown, together. */
	const OTHERS = 6;
	/** How many lyric matches are shown. */
	const LYRICS = 2;
	/** Where "/" is typed rather than opening search. */
	const FIELD = 'input, textarea, select, [contenteditable]';
	/** What each kind of card is called, but a tag, which is called by its type. */
	const KINDS = { album: 'Album', artist: 'Artist', playlist: 'Playlist', tag: 'Tag' };

	/** One result the arrows reach, with what acting on it acts on. */
	type Entry = {
		/** Its option's element ID. */
		id: string;
		/** What Shift+Enter plays and Alt+Enter queues. */
		target: Target;
		/** What the recent search names, where it is a song, an album or an artist. */
		selected?: Selected;
	} & (
		| { kind: 'card'; card: Card; label: string }
		| { kind: 'song'; track: TrackSummary }
		| { kind: 'lyric'; match: LyricMatch }
	);

	const uid = $props.id();
	const listId = `${uid}-results`;
	const libraryId = $derived(page.data.library?.id ?? '');
	const tagTypes = $derived<TagType[]>(page.data.tagTypes ?? []);
	const quick = new QuickSearch((q) =>
		search(fetch, libraryId, q, { sectionLimit: SECTION_LIMIT })
	);

	let dialog: HTMLDialogElement;
	let input = $state<HTMLInputElement>();

	/** This opening's searches, over the one on screen, from its first search on. */
	let overlay: Overlay | null = null;

	// The dialog follows `palette`, and each opening starts empty.
	$effect(() => {
		if (palette.open) {
			if (!dialog.open) dialog.showModal();
			input?.focus();
			return;
		}
		// Closed by the dialog, so the browser hands focus back to what had it.
		if (dialog.open) dialog.close();
		quick.query = '';
	});

	// The search shown is the one a result acted on keeps, once its results are in. It is shown
	// over the search on screen, such as the search page's under the palette. Emptied, the field
	// leaves the search it held, at once.
	$effect(() => {
		if (!palette.open) return;
		if (!quick.query.trim()) return overlay?.shown(libraryId, '');
		if (quick.busy) return;
		overlay ??= settler.over();
		overlay.shown(libraryId, quick.query);
	});

	// However the palette closes, its search is left, kept if it stood, and the one under it is
	// followed again.
	$effect(() => {
		if (!palette.open) return;
		return () => {
			overlay?.end();
			overlay = null;
		};
	});

	const results = $derived(quick.results);
	const sections = $derived(results?.sections ?? []);
	const found = (type: SearchSectionType) => sections.find((s) => s.type === type);
	const context = (q: string, section: 'tracks' | 'lyrics'): PlayContext => ({
		type: 'search',
		query: q,
		section
	});

	// Songs hidden since the search was read are gone from it, as from the page.
	const songs = $derived.by((): Entry[] => {
		const section = found('tracks');
		if (!results || !section) return [];
		const tracks = marks
			.unhidden(
				libraryId,
				section.items.flatMap((r) => (r.track ? [r.track] : []))
			)
			.slice(0, SECTION_LIMIT);
		// They play as the page's do: from the one chosen, then the rest of the search's songs.
		const from = { recipe: searchRecipe(results.query), total: section.total };
		const played = context(results.query, 'tracks');
		return tracks.map((track, i) => ({
			id: `${uid}-song-${i}`,
			kind: 'song',
			track,
			target: trackTarget(track, () => player.play(tracks, i, played, from)),
			selected: { type: 'track', id: track.id }
		}));
	});

	const lyrics = $derived.by((): Entry[] => {
		const section = found('lyrics');
		if (!results || !section) return [];
		const matches = section.items
			.flatMap((r) => (r.lyric ? [r.lyric] : []))
			.filter((match) => !marks.hidden(libraryId, match.track.id))
			.slice(0, LYRICS);
		const tracks = matches.map((match) => match.track);
		const played = context(results.query, 'lyrics');
		return matches.map((match, i) => ({
			id: `${uid}-lyric-${i}`,
			kind: 'lyric',
			match,
			target: trackTarget(match.track, () => player.play(tracks, i, played)),
			selected: { type: 'track', id: match.track.id }
		}));
	});

	/** Albums, artists and playlists, taken in turn from each section so that each is seen. */
	const others = $derived.by((): Entry[] => {
		const each = (['albums', 'artists', 'playlists'] as const).map((t) => found(t)?.items ?? []);
		const taken: SearchResult[] = [];
		for (let i = 0; taken.length < OTHERS && each.some((items) => i < items.length); i++) {
			for (const items of each) if (i < items.length) taken.push(items[i]);
		}
		return taken.slice(0, OTHERS).flatMap((r, i) => cardEntry(r, `${uid}-other-${i}`) ?? []);
	});

	/** The search's best match, the first of its first section, as that section's entry is. */
	const top = $derived.by((): Entry | null => {
		const best = results?.top;
		if (!best) return null;
		const id = `${uid}-top`;
		const track = best.track ?? best.lyric?.track;
		if (!track) return cardEntry(best, id);
		// A song hidden since is gone from its section, and so from here.
		const entry = (best.track ? songs : lyrics).find((e) => e.selected?.id === track.id);
		return entry ? { ...entry, id } : null;
	});

	/** Every result, in the order the arrows walk them. */
	const options = $derived([...(top ? [top] : []), ...songs, ...others, ...lyrics]);
	/** The result Enter acts on: the first of each new answer, until the arrows move it. */
	let active = $derived.by(() => (options.length ? 0 : -1));

	const total = $derived(sections.reduce((n, s) => n + s.total, 0));
	// Everything found, on the search page, offered to keep to the page the palette was opened
	// over, as the page's own box offers (`requirements/search.md` §5).
	const allHref = $derived(
		tabHref(quick.query.trim(), null, scopeParams(containerOf(page.route.id, page.params), false))
	);

	function cardEntry(r: SearchResult, id: string): Entry | null {
		const card = resultCard(r);
		if (!card) return null;
		const { type } = card;
		return {
			id,
			kind: 'card',
			card,
			label: r.tag ? tagTypeName(r.tag.type, tagTypes) : KINDS[type],
			target: cardTarget(card),
			selected: type === 'album' || type === 'artist' ? { type, id: card.id } : undefined
		};
	}

	// Any navigation closes it as it starts: a result opened, a link followed, Back.
	beforeNavigate(() => {
		if (palette.open) palette.hide();
	});

	/**
	 * Acts on `entry` as `how` says, which keeps the search with it. Opening or playing is done
	 * with the palette; queueing leaves it open for more.
	 */
	function act(entry: Entry, how: 'open' | 'play' | 'queueNext') {
		overlay?.settle(entry.selected);
		if (how === 'queueNext') return run(entry.target, 'queueNext');
		if (how === 'open' && entry.kind === 'card') {
			// Closed as the navigation starts (above).
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in cards.ts
			void goto(entry.card.href);
			return;
		}
		palette.hide();
		run(entry.target, 'play');
	}

	function run(target: Target, id: ActionId) {
		const ctx = { fetch, libraryId, path: page.url.pathname };
		void actionsFor(target, ctx)
			.find((action) => action.id === id)
			?.run?.();
	}

	/** Closes onto the search page showing this search, which goes on there as the same one. */
	function handOn() {
		overlay?.handOn();
		overlay = null;
		palette.hide();
	}

	function showAll() {
		handOn();
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in search-tabs.ts
		void goto(allHref);
	}

	function onkeydown(e: KeyboardEvent) {
		if (e.isComposing) return;
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			if (!options.length) return;
			e.preventDefault();
			const step = e.key === 'ArrowDown' ? 1 : -1;
			active = Math.min(Math.max(active + step, 0), options.length - 1);
			document.getElementById(options[active].id)?.scrollIntoView({ block: 'nearest' });
		} else if (e.key === 'Enter') {
			e.preventDefault();
			const entry = options[active];
			// Nothing to act on yet: the search page shows what there is.
			if (!entry) {
				if (quick.query.trim()) showAll();
				return;
			}
			act(entry, e.shiftKey ? 'play' : e.altKey ? 'queueNext' : 'open');
		}
	}

	/** "/" and Ctrl or Cmd+K open the palette; "/" typed in a field is typed. */
	function openOnKey(e: KeyboardEvent) {
		if (e.defaultPrevented || palette.open) return;
		const command = e.ctrlKey || e.metaKey;
		const k = e.key.toLowerCase() === 'k' && command && !e.altKey && !e.shiftKey;
		const inField = e.target instanceof Element && e.target.closest(FIELD);
		const slash = e.key === '/' && !command && !e.altKey && !inField;
		if (!k && !slash) return;
		e.preventDefault();
		palette.show();
	}

	/** Picking a recent search runs it again here. */
	function pick(query: string) {
		quick.query = query;
		input?.focus();
	}

	function clear() {
		quick.query = '';
		input?.focus();
	}

	/** A song's artists, then its album. */
	const songLine = (track: TrackSummary) =>
		[track.artists.map((a) => artistName(a.name)).join(', '), albumTitle(track.album.title)]
			.filter(Boolean)
			.join(' · ');
</script>

<svelte:window onkeydown={openOnKey} />

<!-- Keys typed here are the palette's: none reaches the page's handlers below it, which would
     play or pause on Space or clear a list's selection on Escape. A press on the backdrop, which
     is the dialog element itself, closes it. -->
<dialog
	bind:this={dialog}
	aria-label="Search"
	onkeydown={(e) => e.stopPropagation()}
	onclose={(e) => {
		// Escape closed it. Not a close asked for here, whose event may come after it has opened
		// again, or after the palette has gone.
		const closed = e.currentTarget;
		if (palette.open && closed.isConnected && !closed.open) palette.hide();
	}}
	onclick={(e) => {
		if (e.target === dialog) palette.hide();
	}}
>
	<div class="box">
		<Icon name="search" size={20} />
		<input
			bind:this={input}
			value={quick.query}
			oninput={(e) => (quick.query = e.currentTarget.value)}
			{onkeydown}
			type="text"
			role="combobox"
			aria-label="Search the library"
			aria-autocomplete="list"
			aria-expanded={options.length > 0}
			aria-controls={options.length ? listId : undefined}
			aria-activedescendant={options[active]?.id}
			placeholder="Search songs, albums, artists, lyrics"
			autocomplete="off"
			spellcheck="false"
		/>
		{#if quick.query}
			<button type="button" class="clear" aria-label="Clear search" onclick={clear}>
				<Icon name="close" size={16} />
			</button>
		{/if}
	</div>

	{#if !quick.query.trim()}
		<div class="empty">
			<!-- A choice here returns focus to the box, as the row chosen or removed goes. Every
			     choice is a button, whose keys already click it, so the wrapper needs none. -->
			<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
			<div class="recent" onclick={() => input?.focus()}>
				{#if palette.open}<RecentSearches {libraryId} onpick={pick} />{/if}
			</div>
			{#if tagTypes.length}
				<nav aria-labelledby="{uid}-browse">
					<h2 id="{uid}-browse" class="label">Browse</h2>
					<ul class="tiles">
						{#each tagTypes as type, i (type.key)}
							<li>
								<a
									class="tile"
									style:--hue={(i * 67 + 250) % 360}
									href="{resolve('/tags')}?{new URLSearchParams({ type: type.key })}"
									onclick={() => palette.hide()}
								>
									<Icon name="tag" size={18} />
									{tagTypePlural(type.key, tagTypes)}
								</a>
							</li>
						{/each}
					</ul>
				</nav>
			{/if}
		</div>
	{:else if results && !options.length && !quick.busy}
		<p class="none">
			{results.libraryEmpty ? 'You have no music yet.' : `No music matches “${results.query}”.`}
		</p>
	{:else if options.length}
		<!-- Focus stays in the box: the active result is `aria-activedescendant`, and a press here
		     must not take focus first. A click is Enter, which the box handles for the keyboard. -->
		<!-- svelte-ignore a11y_interactive_supports_focus -->
		<div
			class="results"
			id={listId}
			role="listbox"
			aria-label="Results"
			onmousedown={(e) => e.preventDefault()}
		>
			<div class="columns">
				{#if top}
					<div class="group top" role="group" aria-labelledby="{uid}-top-label">
						<div class="label" id="{uid}-top-label" role="presentation">Top result</div>
						<div class="tile-top">
							{@render option(top, 'top')}
							<!-- The pointer's way to what Shift and Alt Enter do; the keyboard's is those. -->
							<div class="buttons" aria-hidden="true">
								<button type="button" class="play" tabindex="-1" onclick={() => act(top, 'play')}>
									<Icon name="play" size={16} />Play
								</button>
								<button
									type="button"
									class="round"
									tabindex="-1"
									title="Queue next"
									onclick={() => act(top, 'queueNext')}
								>
									<Icon name="queueNext" size={16} />
								</button>
							</div>
						</div>
					</div>
				{/if}
				{#if songs.length}
					<div class="group" role="group" aria-labelledby="{uid}-songs-label">
						<div class="label" id="{uid}-songs-label" role="presentation">Songs</div>
						{#each songs as entry (entry.id)}{@render option(entry, 'row')}{/each}
					</div>
				{/if}
			</div>
			{#if others.length}
				<div class="group" role="group" aria-labelledby="{uid}-others-label">
					<div class="label" id="{uid}-others-label" role="presentation">
						Albums, artists and playlists
					</div>
					<div class="grid">
						{#each others as entry (entry.id)}{@render option(entry, 'row')}{/each}
					</div>
				</div>
			{/if}
			{#if lyrics.length}
				<div class="group" role="group" aria-labelledby="{uid}-lyrics-label">
					<div class="label" id="{uid}-lyrics-label" role="presentation">In the lyrics</div>
					{#each lyrics as entry (entry.id)}{@render option(entry, 'row')}{/each}
				</div>
			{/if}
		</div>
		<footer>
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in search-tabs.ts -->
			<a class="all" href={allHref} onclick={handOn}>
				All {total} results <Icon name="forward" size={16} />
			</a>
		</footer>
	{/if}
</dialog>

{#snippet option(entry: Entry, look: 'top' | 'row')}
	{@const size = look === 'top' ? 112 : entry.kind === 'card' ? 44 : 40}
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_interactive_supports_focus -->
	<div
		id={entry.id}
		class="option {look}"
		class:active={options[active]?.id === entry.id}
		style:--art="{size}px"
		role="option"
		aria-selected={options[active]?.id === entry.id}
		onclick={() => act(entry, 'open')}
	>
		{#if entry.kind === 'card'}
			<Artwork
				image={entry.card.image}
				seed={entry.card.id}
				{size}
				icon={entry.card.icon}
				shape={entry.card.shape}
				hue={entry.card.hue}
			/>
			<span class="text">
				<span class="title">{entry.card.title}</span>
				<span class="sub">{[entry.label, entry.card.subtitle].filter(Boolean).join(' · ')}</span>
			</span>
		{:else}
			{@const track = entry.kind === 'song' ? entry.track : entry.match.track}
			<Artwork image={track.album.image} seed={track.album.id} {size} icon="song" />
			<span class="text">
				<span class="title">{track.title}</span>
				{#if entry.kind === 'lyric'}
					<span class="sub">“{entry.match.line.text}”</span>
				{:else}
					<span class="sub">{look === 'top' ? `Song · ${songLine(track)}` : songLine(track)}</span>
				{/if}
			</span>
			{#if entry.kind === 'song' && look === 'row'}
				<span class="duration">{formatDuration(track.durationUs)}</span>
			{/if}
		{/if}
	</div>
{/snippet}

<style>
	dialog {
		width: min(760px, calc(100vw - 2 * var(--space-4)));
		max-width: none;
		max-height: calc(100dvh - 80px);
		margin: 40px auto auto;
		padding: 0;
		overflow: hidden;
		border: 1px solid var(--material-edge);
		border-radius: 24px;
		background: var(--material-overlay);
		-webkit-backdrop-filter: var(--overlay-filter);
		backdrop-filter: var(--overlay-filter);
		box-shadow: var(--shadow);
		color: var(--text);
	}

	dialog[open] {
		display: flex;
		flex-direction: column;
	}

	dialog::backdrop {
		background: var(--material-scrim);
	}

	@media (prefers-reduced-motion: no-preference) {
		dialog[open] {
			transition:
				opacity 0.12s ease-out,
				transform 0.12s ease-out;
		}

		@starting-style {
			dialog[open] {
				opacity: 0;
				transform: scale(0.98);
			}
		}
	}

	button {
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}

	.box {
		display: flex;
		flex: none;
		align-items: center;
		gap: 12px;
		height: 60px;
		padding: 0 16px 0 20px;
		border-bottom: 1px solid var(--material-edge);
		color: var(--text-muted);
	}

	input {
		flex: 1;
		min-width: 0;
		border: 0;
		outline: 0;
		background: transparent;
		color: var(--text);
		font: inherit;
		font-size: 18px;
		font-weight: 500;
	}

	input::placeholder {
		color: var(--text-muted);
	}

	.clear {
		display: grid;
		place-items: center;
		width: 32px;
		height: 32px;
		border-radius: 50%;
		color: var(--text-muted);
	}

	.clear:hover,
	.round:hover,
	.all:hover {
		background: var(--surface-hover);
	}

	.clear:focus-visible,
	.all:focus-visible,
	.tile:focus-visible {
		outline: var(--focus-ring);
		outline-offset: -2px;
	}

	.label {
		margin: 0;
		padding: 0 10px 6px;
		color: var(--text-muted);
		font-size: 12px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	.empty,
	.results {
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
	}

	.empty {
		padding: 16px 10px 20px;
	}

	.recent {
		padding-bottom: 14px;
	}

	.tiles {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 10px;
		margin: 0;
		padding: 0 10px;
		list-style: none;
	}

	.tile {
		display: flex;
		align-items: flex-end;
		gap: var(--space-2);
		height: 84px;
		padding: 10px 12px;
		border-radius: 14px;
		background: linear-gradient(
			145deg,
			hsl(var(--hue) 42% 45%),
			hsl(calc(var(--hue) + 45) 38% 28%)
		);
		color: hsl(var(--hue) 40% 97%);
		font-size: 16px;
		font-weight: 700;
		text-decoration: none;
		text-shadow: 0 1px 8px rgb(0 0 0 / 0.55);
	}

	.none {
		margin: 0;
		padding: 24px 20px;
		color: var(--text-muted);
	}

	.results {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 12px 10px 10px;
	}

	.columns {
		display: grid;
		grid-template-columns: 250px minmax(0, 1fr);
		gap: 16px;
		padding-left: 6px;
	}

	/* Only one of the two: it takes the width. */
	.columns > .group:only-child {
		grid-column: 1 / -1;
	}

	.top .label {
		padding-left: 0;
	}

	.tile-top {
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding: 16px;
		border: 1px solid var(--material-edge);
		border-radius: 18px;
		background: var(--material-content);
	}

	.grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 2px 8px;
	}

	.option {
		display: flex;
		align-items: center;
		gap: 12px;
		min-width: 0;
		padding: 6px 10px;
		border-radius: 12px;
		cursor: pointer;
	}

	.option:hover,
	.option.active {
		background: var(--surface-hover);
	}

	/* Artwork fills what it is given: each option gives it the size it asks for. */
	.option :global(.art) {
		flex: none;
		width: var(--art);
	}

	/* The top result is drawn as its tile; the tile shows which is active. */
	.option.top {
		flex-direction: column;
		align-items: flex-start;
		padding: 0;
		border-radius: 0;
	}

	.option.top:hover,
	.option.top.active {
		background: transparent;
	}

	.tile-top:has(.option.active) {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}

	.text {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
		max-width: 100%;
	}

	.title,
	.sub {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.title {
		font-weight: 600;
	}

	.top .title {
		font-size: 20px;
		font-weight: 700;
		letter-spacing: -0.01em;
	}

	.sub {
		color: var(--text-muted);
		font-size: 13px;
	}

	.top .sub {
		font-size: 14px;
	}

	.duration {
		flex: none;
		color: var(--text-muted);
		font-size: 12px;
		font-variant-numeric: tabular-nums;
	}

	.buttons {
		display: flex;
		gap: 8px;
	}

	.play {
		display: flex;
		align-items: center;
		gap: 6px;
		height: 36px;
		padding: 0 16px 0 12px;
		border-radius: 18px;
		background: var(--accent);
		color: var(--accent-text);
		font-weight: 600;
	}

	.round {
		display: grid;
		place-items: center;
		width: 36px;
		height: 36px;
		border: 1px solid var(--material-edge);
		border-radius: 50%;
	}

	footer {
		display: flex;
		flex: none;
		justify-content: flex-end;
		padding: 10px 16px;
		border-top: 1px solid var(--material-edge);
	}

	.all {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 4px 8px;
		border-radius: 8px;
		color: var(--text);
		font-size: 13px;
		font-weight: 600;
		text-decoration: none;
	}

	/* Forced colours drop the active row's fill; the top result's tile has its outline. */
	@media (forced-colors: active) {
		.option.active:not(.top) {
			outline: 2px solid Highlight;
			outline-offset: -2px;
		}
	}

	/* A phone's width: one column, the dialog edge to edge. */
	@media (max-width: 767px) {
		dialog {
			width: calc(100vw - 2 * var(--space-2));
			margin-top: max(var(--space-2), env(safe-area-inset-top));
			border-radius: var(--radius-l);
		}

		.columns,
		.grid {
			grid-template-columns: minmax(0, 1fr);
		}

		.tiles {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
</style>
