<script lang="ts">
	// What can be done with songs — a whole album's, artist's, or playlist's, or a view's: put them
	// next or last in the queue, or at a point of Up Next chosen in the queue panel
	// (`requirements/queue.md` §1, §3), or in a playlist (`PlaylistPicker`). One song can also be
	// liked or unliked, or hidden, with Undo (`requirements/conventions.md` §2, §8).
	import { onMount, tick } from 'svelte';
	import { page } from '$app/state';
	import type { TrackSummary } from '$lib/api/types';
	import type { Adding } from '$lib/adding.svelte';
	import type { PinKind } from '$lib/catalog/protocol';
	import { marks } from '$lib/marks.svelte';
	import { addToQueue, startPlacing } from '$lib/queueing.svelte';
	import { toast } from '$lib/toast.svelte';
	import DownloadButton from './DownloadButton.svelte';
	import Icon from './Icon.svelte';
	import PlaylistPicker from './menu/PlaylistPicker.svelte';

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

	let menu = $state<HTMLElement>();
	let place = $state({ top: 0, left: 0 });
	const libraryId = $derived(page.data.library?.id ?? '');
	const entity = $derived(song ? { kind: 'track' as const, id: song.id } : pin);
	/** Whether a dialog the playlists opened is showing, which the menu stays open under. */
	const inDialog = () => !!menu?.querySelector('dialog[open]');

	onMount(() => {
		void position();
		items()[0]?.focus();
		// It is placed again as it grows, which it does as the playlists arrive.
		const resized = new ResizeObserver(() => void position());
		resized.observe(menu!);
		// It belongs beside what opened it, so it goes when that scrolls away, but not when its
		// own list scrolls.
		const scrolled = (e: Event) => {
			if (!inDialog() && !menu?.contains(e.target as Node)) onclose();
		};
		addEventListener('scroll', scrolled, true);
		return () => {
			resized.disconnect();
			removeEventListener('scroll', scrolled, true);
		};
	});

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
		if ((e.target as Element).closest('dialog')) return;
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
		void startPlacing(what, libraryId);
		onclose();
	}

	function onpointerdown(e: PointerEvent) {
		const target = e.target as Node;
		if (!menu?.contains(target) && !anchor.contains(target)) onclose();
	}
</script>

<svelte:window {onpointerdown} />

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
		<Icon name="queueLast" size={16} /> Queue last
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
	{#if entity}
		<hr />
		<DownloadButton as="item" {...entity} library={libraryId} label={what.label} onact={onclose} />
	{/if}
	{#if what.refs.length}
		<hr />
		<PlaylistPicker {what} {libraryId} ondone={onclose} />
	{/if}
</div>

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

	.menu > button {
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

	.menu > button:hover,
	.menu > button:focus-visible {
		background: var(--surface-hover);
		outline: none;
	}

	hr {
		width: 100%;
		margin: var(--space-1) 0;
		border: 0;
		border-top: 1px solid var(--border);
	}
</style>
