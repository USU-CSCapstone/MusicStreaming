<script lang="ts">
	// What can be done with songs — a row's, the selection's, or a whole album's, artist's, or
	// playlist's: put them next or last in the queue, or at a point of Up Next chosen in the
	// queue panel (`requirements/queue.md` §1, §3), or in a playlist (`requirements/playlists.md`
	// §4): one of the user's own, or a new one made on the spot. Songs already in a playlist are
	// warned about first, as adding them again is usually a mistake (§3). One song can also be
	// liked or unliked, or hidden, with Undo (`requirements/conventions.md` §2, §8).
	import { onMount, tick } from 'svelte';
	import { page } from '$app/state';
	import { listPlaylists } from '$lib/api/client';
	import type { Playlist, TrackSummary } from '$lib/api/types';
	import { type Adding, addTo, alreadyIn, newPlaylist } from '$lib/adding.svelte';
	import { catalog } from '$lib/catalog/client.svelte';
	import type { PinKind } from '$lib/catalog/protocol';
	import { downloadsEnabled } from '$lib/downloads/flag';
	import { deleted } from '$lib/deletions.svelte';
	import { marks } from '$lib/marks.svelte';
	import { plural } from '$lib/format';
	import { Paged } from '$lib/paged.svelte';
	import { DEPENDS } from '$lib/live.svelte';
	import { addToQueue, startPlacing } from '$lib/queueing.svelte';
	import { toast } from '$lib/toast.svelte';
	import DownloadButton from './DownloadButton.svelte';
	import Icon from './Icon.svelte';
	import PlaylistDetailsDialog, { type PlaylistDetails } from './PlaylistDetailsDialog.svelte';

	let {
		what,
		song,
		pin,
		anchor,
		onclose
	}: {
		what: Adding;
		/** The one song `what` is, which can be liked and hidden; none for more than one. */
		song?: TrackSummary;
		/** The entity `what` is, which can be downloaded; none for a view or a selection. A song is its own. */
		pin?: { kind: PinKind; id: string };
		/** What opened it, which it sits beside. */
		anchor: Element;
		onclose: () => void;
	} = $props();

	type Step =
		| { kind: 'menu' }
		| { kind: 'checking' }
		| { kind: 'create' }
		| { kind: 'confirm'; playlist: Playlist; repeated: string[] };
	let step = $state<Step>({ kind: 'menu' });
	let playlists = $state<Paged<Playlist> | null>(null);
	let failed = $state('');
	let menu = $state<HTMLElement>();
	let place = $state({ top: 0, left: 0 });
	let confirm = $state<HTMLDialogElement>();
	const libraryId = $derived(page.data.library?.id ?? '');
	const entity = $derived(song ? { kind: 'track' as const, id: song.id } : pin);
	const uid = $props.id();
	const confirmId = `already-${uid}`;
	const shown = $derived(playlists?.items.filter((p) => !deleted.has(p.id)) ?? []);

	onMount(() => {
		void position();
		items()[0]?.focus();
		void load();
		// It belongs beside what opened it, so it goes when that scrolls away, but not when its
		// own list scrolls.
		const scrolled = (e: Event) => {
			if (step.kind === 'menu' && !menu?.contains(e.target as Node)) onclose();
		};
		addEventListener('scroll', scrolled, true);
		return () => removeEventListener('scroll', scrolled, true);
	});

	async function load() {
		try {
			// Every playlist, a page at a time as the list scrolls.
			const since = catalog.changes;
			const first = await listPlaylists(fetch, libraryId);
			marks.note(first.items);
			playlists = new Paged(
				first,
				(cursor, limit) => listPlaylists(fetch, libraryId, { cursor, limit }),
				libraryId,
				DEPENDS.playlists,
				since
			);
		} catch (e) {
			failed = e instanceof Error ? e.message : String(e);
		}
		await position();
	}

	/** Under its anchor, lined up on the right, or above it when there is no room below. */
	async function position() {
		await tick();
		if (!menu) return;
		const a = anchor.getBoundingClientRect();
		const { width, height } = menu.getBoundingClientRect();
		const below = a.bottom + 4;
		const top = below + height > innerHeight - 8 ? Math.max(8, a.top - 4 - height) : below;
		const left = Math.min(Math.max(8, a.right - width), innerWidth - width - 8);
		place = { top, left };
	}

	const items = () => [...(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];

	/** Arrow keys move between items, and Escape or Tab closes, as in any menu. */
	function onkeydown(e: KeyboardEvent) {
		const all = items();
		const at = all.indexOf(document.activeElement as HTMLElement);
		const go = (i: number) => all[(i + all.length) % all.length]?.focus();
		if (e.key === 'ArrowDown') go(at + 1);
		else if (e.key === 'ArrowUp') go(at - 1);
		else if (e.key === 'Home') go(0);
		else if (e.key === 'End') go(all.length - 1);
		else if (e.key === 'Escape' || e.key === 'Tab') onclose();
		else return;
		e.preventDefault();
		e.stopPropagation();
	}

	/** Queue Next or Queue Last. */
	function queueIt(where: 'manualStart' | 'manualEnd') {
		void addToQueue(what, libraryId, { type: where });
		onclose();
	}

	function likeIt(song: TrackSummary, liked: boolean) {
		void marks.like(libraryId, song, liked);
		onclose();
	}

	/** Hides the song at once, gone from every list, and offers Undo. */
	function hideIt(song: TrackSummary) {
		void marks.hide(libraryId, song, true);
		const undo = () => void marks.hide(libraryId, song, false);
		toast(`Hid “${song.title}”`, { action: { label: 'Undo', run: undo } });
		onclose();
	}

	/** Opens the queue panel to pick the point in Up Next. */
	function placeIt() {
		startPlacing(what, libraryId);
		onclose();
	}

	function onpointerdown(e: PointerEvent) {
		const target = e.target as Node;
		if (step.kind === 'menu' && !menu?.contains(target) && !anchor.contains(target)) onclose();
	}

	async function choose(playlist: Playlist) {
		// Adding to Liked Songs likes, and a song liked already is skipped, so nothing to warn of.
		if (playlist.kind === 'liked') return add(playlist);
		step = { kind: 'checking' };
		let repeated: string[];
		try {
			repeated = await alreadyIn(fetch, playlist, what);
		} catch (e) {
			toast(`Couldn’t add to “${playlist.title}”. ${e instanceof Error ? e.message : ''}`.trim());
			onclose();
			return;
		}
		if (repeated.length === 0) return add(playlist);
		step = { kind: 'confirm', playlist, repeated };
		await tick();
		confirm?.showModal();
	}

	/** All of it, or `only` some of its songs. */
	function add(playlist: Playlist, only?: TrackSummary[]) {
		void addTo(fetch, playlist, what, only);
		onclose();
	}

	/** Everything but the songs already there. */
	async function skip(playlist: Playlist, repeated: string[]) {
		try {
			const fresh = (await what.tracks()).filter((t) => !repeated.includes(t.id));
			if (fresh.length) return add(playlist, fresh);
			toast(`Nothing new to add to “${playlist.title}”`);
		} catch (e) {
			toast(`Couldn’t add to “${playlist.title}”. ${e instanceof Error ? e.message : ''}`.trim());
		}
		onclose();
	}

	/** How much of `what` is already in `playlist`, as a sentence. */
	function already(playlist: string, repeated: number) {
		const songs = what.refs[0]?.type === 'track';
		if (what.count === 1) return `${what.label} is already in “${playlist}”. Add it anyway?`;
		const all = repeated >= what.count;
		if (all && songs) return `These songs are already in “${playlist}”. Add them anyway?`;
		if (all) return `All of ${what.label} is already in “${playlist}”. Add it anyway?`;
		const of = songs
			? `of these ${what.count} songs`
			: `of the ${what.count} songs in ${what.label}`;
		const verb = repeated === 1 ? 'is' : 'are';
		return `${repeated} ${of} ${verb} already in “${playlist}”. Add them anyway?`;
	}

	/** Makes a playlist holding `what`, saying so once it can be opened, then closes the menu. */
	async function create(details: PlaylistDetails) {
		const { open } = await newPlaylist(libraryId, details, what);
		if (open) toast(`Added ${what.label} to “${details.title}”`);
		onclose();
	}
</script>

<svelte:window {onpointerdown} />

{#if step.kind === 'menu'}
	<div
		class="menu"
		role="menu"
		tabindex="-1"
		aria-label="Actions for {what.label}"
		bind:this={menu}
		style:top="{place.top}px"
		style:left="{place.left}px"
		{onkeydown}
	>
		<button type="button" role="menuitem" onclick={() => queueIt('manualStart')}>
			<Icon name="next" size={16} /> Queue next
		</button>
		<button type="button" role="menuitem" onclick={() => queueIt('manualEnd')}>
			<Icon name="list" size={16} /> Queue last
		</button>
		<button type="button" role="menuitem" onclick={placeIt}>
			<Icon name="down" size={16} /> Add to Up Next…
		</button>
		{#if song}
			{@const liked = marks.liked(libraryId, song)}
			<hr />
			<button type="button" role="menuitem" onclick={() => likeIt(song, !liked)}>
				<Icon name={liked ? 'liked' : 'heart'} size={16} />
				{liked ? 'Remove from Liked Songs' : 'Add to Liked Songs'}
			</button>
			<button type="button" role="menuitem" onclick={() => hideIt(song)}>
				<Icon name="hide" size={16} /> Hide song
			</button>
		{/if}
		{#if entity && downloadsEnabled()}
			<hr />
			<DownloadButton
				as="item"
				{...entity}
				library={libraryId}
				label={what.label}
				onact={onclose}
			/>
		{/if}
		{#if what.refs.length}
			<hr />
			<p class="heading muted" aria-hidden="true">Add to playlist</p>
			<button type="button" role="menuitem" onclick={() => (step = { kind: 'create' })}>
				<Icon name="plus" size={16} /> New playlist…
			</button>
			{#if shown.length}<hr />{/if}
			<div class="list">
				{#each shown as playlist (playlist.id)}
					<button type="button" role="menuitem" onclick={() => choose(playlist)}>
						<span class="title">{playlist.title}</span>
						<span class="count muted">{plural(playlist.trackCount, 'song')}</span>
					</button>
				{/each}
				{#if playlists}
					<div {@attach (el) => playlists?.sentinel(el, el.parentElement)} aria-hidden="true"></div>
				{/if}
			</div>
			{#if playlists === null && !failed}
				<p class="state muted">Loading your playlists…</p>
			{:else if failed}
				<p class="state error">{failed}</p>
			{/if}
		{/if}
	</div>
{:else if step.kind === 'create'}
	<PlaylistDetailsDialog
		heading="New playlist"
		action="Create"
		busyAction="Creating…"
		onsave={create}
		{onclose}
	/>
{:else if step.kind === 'confirm'}
	{@const { playlist, repeated } = step}
	<dialog
		bind:this={confirm}
		aria-labelledby={confirmId}
		oncancel={(e) => {
			e.preventDefault();
			onclose();
		}}
	>
		<h2 id={confirmId}>Already in this playlist</h2>
		<p>{already(playlist.title, repeated.length)}</p>
		<footer>
			<button type="button" onclick={onclose}>Cancel</button>
			{#if repeated.length < what.count}
				<button type="button" onclick={() => skip(playlist, repeated)}>Skip duplicates</button>
			{/if}
			<button type="button" class="primary" onclick={() => add(playlist)}> Add anyway </button>
		</footer>
	</dialog>
{/if}

<style>
	.menu {
		position: fixed;
		z-index: 40;
		display: flex;
		flex-direction: column;
		width: min(280px, calc(100vw - 16px));
		padding: var(--space-1);
		border: 1px solid var(--border);
		border-radius: var(--radius-m);
		background: var(--surface);
		box-shadow: var(--shadow);
		/* Wherever it opens, such as a header that centres its text on a phone. */
		text-align: left;
	}

	.heading {
		margin: 0;
		padding: var(--space-2) var(--space-3) var(--space-1);
		font-size: 12px;
		font-weight: 600;
	}

	.list {
		display: flex;
		flex-direction: column;
		max-height: min(320px, 50vh);
		overflow-y: auto;
		/* Its end does not scroll the page behind, which would close it. */
		overscroll-behavior: contain;
	}

	.menu :global(button) {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: 36px;
		padding: var(--space-1) var(--space-3);
		border: 0;
		border-radius: var(--radius-s);
		background: transparent;
		color: var(--text);
		text-align: left;
		cursor: pointer;
	}

	.menu :global(button:hover),
	.menu :global(button:focus-visible) {
		background: var(--surface-hover);
		outline: none;
	}

	.title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.count {
		flex-shrink: 0;
		font-size: 12px;
	}

	hr {
		width: 100%;
		margin: var(--space-1) 0;
		border: 0;
		border-top: 1px solid var(--border);
	}

	.state {
		margin: 0;
		padding: var(--space-2) var(--space-3);
	}

	.error {
		color: var(--danger);
	}

	dialog {
		width: min(400px, calc(100vw - 2 * var(--space-4)));
		padding: var(--space-5);
		border: 0;
		border-radius: var(--radius-l);
		background: var(--surface);
		color: var(--text);
		box-shadow: var(--shadow);
	}

	dialog::backdrop {
		background: #0006;
	}

	dialog h2 {
		font-size: 18px;
	}

	dialog p {
		margin: var(--space-3) 0 var(--space-4);
	}

	footer {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
	}

	footer button {
		height: 36px;
		padding: 0 var(--space-4);
		border: 1px solid var(--border);
		border-radius: var(--radius-m);
		background: var(--surface);
		color: var(--text);
		font-weight: 500;
		cursor: pointer;
	}

	footer button.primary {
		border-color: var(--accent);
		background: var(--accent);
		color: var(--accent-text);
	}
</style>
