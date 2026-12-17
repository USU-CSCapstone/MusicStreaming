<script lang="ts" module>
	/** Rows moving so the first takes index `to`, in the list as the moves before left it. */
	export type RowMove = { indexes: number[]; to: number };
</script>

<script lang="ts">
	import { type Snippet, tick } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import type { PlayContext, TagType, TrackSummary } from '$lib/api/types';
	import { marks } from '$lib/marks.svelte';
	import { fullText } from '$lib/full-text';
	import { albumTitle, formatDate, formatDuration, plural, releaseYear } from '$lib/format';
	import { canDrag, drop, lift, raised } from '$lib/dragging';
	import { scrollParent } from '$lib/scroll-parent';
	import { player } from '$lib/player.svelte';
	import type { PlayFrom } from '$lib/queue';
	import { songs } from '$lib/adding.svelte';
	import { contextMenu, contextMenuWithoutHold } from '$lib/actions/context-menu';
	import { HOLD_MS, SLOP } from '$lib/long-press';
	import { queueActions } from '$lib/actions/registry';
	import { trackTarget, type Target } from '$lib/actions/target';
	import { applyOps } from '$lib/playlist-ops';
	import { holdsCopy, notOnDevice } from '$lib/downloads/availability';
	import {
		columnOptions,
		columnTagType,
		defaultColumns,
		rowGrid,
		shownColumns,
		tagArea,
		tagColumn,
		type ColumnId
	} from '$lib/columns';
	import { chosenTags, isFiltered, shownFilter, UNFILTERED, type TagFilter } from '$lib/filters';
	import { knownTags } from '$lib/known-tags.svelte';
	import { prefs, type ColumnsKey } from '$lib/prefs.svelte';
	import { Selection } from '$lib/selection.svelte';
	import { shownInView } from '$lib/downloads/shown.svelte';
	import { states } from '$lib/downloads/states.svelte';
	import {
		ALBUM_FIELDS,
		FIELD_LABELS as labels,
		FIELDS,
		nextSort,
		PLAYLIST_FIELDS,
		sortSaid,
		type SortField,
		type TrackSort
	} from '$lib/sorting';
	import ArtistLinks from './ArtistLinks.svelte';
	import DownloadState from './DownloadState.svelte';
	import Artwork from './Artwork.svelte';
	import Icon from './Icon.svelte';
	import LikeButton from './LikeButton.svelte';
	import UnavailableBadge from './UnavailableBadge.svelte';
	import ColumnChooser from './collection/ColumnChooser.svelte';
	import SortFilterMenu from './collection/SortFilterMenu.svelte';
	import TagColumnHeading from './collection/TagColumnHeading.svelte';
	import MoreButton from './menu/MoreButton.svelte';
	import SwipeRow, { type SwipeAction, swipeOf } from './SwipeRow.svelte';

	let {
		tracks,
		variant = 'default',
		added,
		list,
		sort = null,
		onsort,
		filter,
		onfilter,
		sentinel,
		empty = 'No songs.',
		context = { type: 'library' },
		from,
		onplay,
		editable = false,
		onremove,
		onmove,
		detail
	}: {
		tracks: TrackSummary[];
		/**
		 * `album`: track numbers and, unsorted, disc headings; no album column and no
		 * artwork.
		 */
		variant?: 'default' | 'album';
		/**
		 * When each row was added to the playlist, by index, for a Date added column. Only
		 * playlists have one (`requirements/playlists.md` §10).
		 */
		added?: readonly string[];
		/** The kind of list this is, whose columns the device keeps as chosen. */
		list: ColumnsKey;
		/** The order `tracks` are in, which the header marks. */
		sort?: TrackSort;
		/**
		 * Asks for the list in another order, from a click on a column's heading
		 * (`requirements/conventions.md` §4.1). Without it the headings only label the columns.
		 */
		onsort?: (sort: TrackSort) => void;
		/**
		 * The tag filter the list is narrowed by, as its controls show it (`shownFilter` is applied
		 * here, so a tag just chosen counts before its load finishes). With `onfilter`, the tag columns'
		 * headings and the narrow list's button filter by tags; without them, the list has no filters.
		 */
		filter?: TagFilter;
		onfilter?: (filter: TagFilter) => void;
		sentinel?: (el: Element) => () => void;
		empty?: string;
		/** Where the tracks are from, which each play records. */
		context?: PlayContext;
		/**
		 * How the server makes the list `tracks` are the first of, if it does: a play then starts a
		 * queue it resolves, and these are the rows already loaded, which play at once.
		 */
		from?: PlayFrom;
		/** Called as the user starts one playing. */
		onplay?: (track: TrackSummary) => void;
		/**
		 * The rows are the user's to edit: on touch a long press selects a row, and lifts it to be
		 * moved, rather than opening its menu.
		 */
		editable?: boolean;
		/** Removes the rows at these indexes, in order. */
		onremove?: (indexes: number[]) => void;
		/**
		 * Makes `moves` as one edit, by dragging or Alt+↑/↓. Not while sorted: a place between
		 * two rows of a sort is no place in the list's own order (`requirements/playlists.md` §4).
		 */
		onmove?: (moves: RowMove[]) => void;
		/**
		 * What row `i` shows under its title, across the rest of the row: the lines of lyrics a
		 * search found it by.
		 */
		detail?: Snippet<[number]>;
	} = $props();

	const shownTags = $derived(filter && shownFilter(filter));
	const filtered = $derived(!!shownTags && isFiltered(shownTags));

	// Filtered, rows are hidden between those shown, so a place among them is no place in the
	// list's own order and none can move.
	const movable = $derived(onmove !== undefined && sort === null && !filtered);

	const libraryId = $derived(page.data.library?.id ?? '');
	$effect(() => {
		if (libraryId && shownTags) knownTags.load(libraryId, chosenTags(shownTags));
	});
	/** What the device holds of each song, asked for the rows in view only. */
	const held = $derived(states('track', libraryId));

	// Rows are known by their place in the list: a playlist may hold the same song twice.
	const selection = new Selection<number>();
	const order = $derived(tracks.map((_, i) => i));
	const uid = $props.id();
	const hintId = `selected-${uid}`;

	/**
	 * Rows are drawn in chunks of this many, each holding the same slice of indexes as the list
	 * grows, and each skipped whole while off screen (see the style).
	 */
	const CHUNK = 50;
	const chunks = $derived(Math.ceil(tracks.length / CHUNK));

	// Moving rows by dragging. A mouse drags them as the browser drags anything (`dragRow`), so
	// the same drag can also leave the list for the queue or a playlist in the sidebar, and only a
	// drop back in the list moves them. A touch, and a mouse where the main pointer is not one,
	// drags them with pointer events. A row dragged is the selection if it is selected, and
	// becomes the selection if not.
	type Drag = {
		indexes: number[];
		/** The browser's own drag, whose image follows the pointer, rather than the pointer's. */
		native: boolean;
		/** Where the pointer is. */
		x: number;
		y: number;
		/** Once it has moved far enough to be a drag rather than a press. */
		started: boolean;
		/** The gap the rows would drop into, counting from the top, and where to draw it. */
		gap: number | null;
		line: number;
	};
	let drag = $state<Drag | null>(null);
	let dragFrom = { x: 0, y: 0 };
	let scroller: Element | null = null;
	let frame = 0;
	/** Where the pointer is captured once a drag starts, so it can leave the row. */
	let dragPointer: { row: Element; id: number } | null = null;

	/** Where the selection is after a move this list made, which it keeps. */
	let kept: number[] | null = null;
	let listEl = $state<HTMLOListElement>();
	/** What the last move was, for screen readers. */
	let moved = $state('');

	let shown: readonly TrackSummary[] = tracks;

	// Indexes shift with every change, so a selection does not outlive the list it was made
	// in, unless the change was a move made here or only more rows were added at the end.
	$effect.pre(() => {
		const before = shown;
		shown = tracks;
		const keep = kept;
		kept = null;
		if (!keep && before.length <= tracks.length && before.every((t, i) => t === tracks[i])) return;
		dragStop();
		clear();
		if (keep) selection.set(keep);
	});

	function clear() {
		selection.clear();
		moved = '';
	}

	/**
	 * Whether a click landed on `el`'s own scrollbar, beyond its client box, which is no click
	 * elsewhere. An element that does not scroll, such as an inline link or an icon's shape, has none.
	 */
	function onScrollbar(e: MouseEvent, el: Element) {
		if (el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth) return false;
		const box = el.getBoundingClientRect();
		const x = e.clientX - box.left - el.clientLeft;
		const y = e.clientY - box.top - el.clientTop;
		return x >= el.clientWidth || y >= el.clientHeight;
	}

	/**
	 * A click anywhere but the list gives the selection up, except in a menu, dialog or popover,
	 * which may be acting on it.
	 */
	function clickAway(e: MouseEvent) {
		if (!selection.size || !listEl) return;
		const at = e.target as Element;
		if (listEl.contains(at) || at.closest('[popover], dialog, [role="menu"]')) return;
		if (onScrollbar(e, at)) return;
		clear();
	}

	/**
	 * Alt+↑/↓: each selected row steps one place, as lines do in an editor, so a scattered
	 * selection stays scattered. A row at the edge, or against one that cannot move, stays.
	 */
	function step(by: -1 | 1) {
		const outward = selection.keys.sort((a, b) => (a - b) * -by);
		let blocked = by === -1 ? -1 : tracks.length;
		const moves: RowMove[] = [];
		for (const i of outward) {
			if (i + by === blocked) blocked = i;
			else moves.push({ indexes: [i], to: i + by });
		}
		if (moves.length)
			void move(moves, `${plural(selection.size, 'song')} moved ${by < 0 ? 'up' : 'down'}`);
	}

	/** Makes `moves`, keeping the moved rows selected and focus on the row it was on. */
	async function move(moves: RowMove[], said: string) {
		// Where each row ends up: the moves, made on the indexes themselves.
		const ops = moves.map((m) => ({ op: 'move' as const, positions: m.indexes, at: m.to }));
		const after = applyOps(order, ops, () => []);
		const titles = () => [...(listEl?.querySelectorAll<HTMLElement>('.title') ?? [])];
		const focused = titles().findIndex((t) => t === document.activeElement);
		kept = after.flatMap((was, now) => (selection.has(was) ? [now] : []));
		try {
			onmove?.(moves);
		} catch (e) {
			kept = null;
			throw e;
		}
		await tick();
		moved = said;
		if (focused >= 0) titles()[after.indexOf(focused)]?.focus();
	}

	/** Selects row `i` as a click or a key with these modifiers does (`Selection.click`). */
	function select(e: MouseEvent | KeyboardEvent, i: number) {
		moved = '';
		selection.click(i, order, { shift: e.shiftKey, toggle: e.metaKey || e.ctrlKey });
	}

	/** Adds row `i` to the selection, or takes it away, as a tap does once something is selected. */
	function toggle(i: number) {
		moved = '';
		selection.click(i, order, { shift: false, toggle: true });
	}

	// A row is dragged from anywhere on it. With a mouse, a press that moves a few pixels is a
	// drag, and one that does not is a click. On touch, where a moving finger scrolls, a long
	// press selects the row and lifts the selection, and the finger then drags it. Its time and
	// slop are a hold's anywhere (`long-press.ts`), which a swipe gives way to, so one gesture is
	// a swipe or a hold and never both or neither.
	let press: { timer: ReturnType<typeof setTimeout>; x: number; y: number } | null = null;
	/** The click that ends a long press, or a drag, is not a click on the row. */
	let longPressed = false;
	let dragged = false;

	function pointerDown(e: PointerEvent, i: number) {
		if (!editable || e.button !== 0 || (e.target as Element).closest('.more, .like, .play')) return;
		longPressed = false;
		dragged = false;
		const row = e.currentTarget as Element;
		const at = { x: e.clientX, y: e.clientY };
		if (e.pointerType === 'touch') {
			const timer = setTimeout(() => {
				press = null;
				longPressed = true;
				if (!selection.has(i)) toggle(i);
				if (movable) arm(i, row, e.pointerId, at);
			}, HOLD_MS);
			press = { timer, ...at };
		} else if (movable && !canDrag && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
			arm(i, row, e.pointerId, at);
		}
	}

	/** Ready to drag row `i`, or the selection if it is in it, once the pointer moves. */
	function arm(i: number, row: Element, id: number, at: { x: number; y: number }) {
		const indexes = rowIndexes(i);
		drag = { indexes, native: false, ...at, started: false, gap: null, line: 0 };
		dragFrom = at;
		dragPointer = { row, id };
	}

	function pointerMove(e: PointerEvent) {
		// A finger that moves before the long press is scrolling.
		if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > SLOP) pressEnd();
		if (!drag) return;
		drag.x = e.clientX;
		drag.y = e.clientY;
		if (!drag.started) {
			if (Math.hypot(e.clientX - dragFrom.x, e.clientY - dragFrom.y) < 4) return;
			drag.started = true;
			try {
				dragPointer?.row.setPointerCapture(dragPointer.id);
			} catch {
				// The pointer is gone already; the drag ends with it.
			}
			if (!selection.has(drag.indexes[0])) {
				moved = '';
				selection.only(drag.indexes[0]);
			}
			scroller = scrollParent(listEl);
			frame = requestAnimationFrame(autoScroll);
		}
		aim();
	}

	function pointerUp() {
		pressEnd();
		if (drag?.started) dragged = true;
		dragEnd();
	}

	function pointerCancel() {
		pressEnd();
		dragStop();
	}

	function pressEnd() {
		if (press) clearTimeout(press.timer);
		press = null;
	}

	/** Once a long press has lifted rows, the finger drags them rather than scrolling the page. */
	function holdTouch(el: HTMLElement) {
		const hold = (e: TouchEvent) => drag && e.preventDefault();
		el.addEventListener('touchmove', hold, { passive: false });
		return () => el.removeEventListener('touchmove', hold);
	}

	/**
	 * Keys on a title: Space selects, as Enter plays; ↑/↓ move to the previous or next row's title,
	 * and with Shift extend the selection from the anchor to it, as a Shift-click would. Alt+↑/↓
	 * moves the selection (`onkeydown`).
	 */
	function titleKey(e: KeyboardEvent, i: number) {
		if (e.type === 'keydown' && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.altKey) {
			if (!e.ctrlKey && !e.metaKey) stepFocus(e, i, e.key === 'ArrowUp' ? -1 : 1);
			return;
		}
		if (e.key !== ' ') return;
		// The browser would click the button on Space too.
		e.preventDefault();
		if (e.type === 'keydown') select(e, i);
	}

	/** Focuses the title `by` rows from row `i`, if there is one, extending the selection on Shift. */
	function stepFocus(e: KeyboardEvent, i: number, by: -1 | 1) {
		e.preventDefault();
		// Rows sit in chunks, so the next one is found by its place, not as a sibling.
		const next = listEl?.querySelectorAll('.track')[i + by]?.querySelector<HTMLElement>('.title');
		if (!next) return;
		if (e.shiftKey) {
			if (selection.size === 0) selection.only(i);
			moved = '';
			selection.click(i + by, order, { shift: true, toggle: false });
		}
		// A row far off screen is not drawn yet (`content-visibility`), which scrolling to it draws.
		next.focus({ preventScroll: true });
		next.scrollIntoView({ block: 'nearest' });
	}

	/** Takes rows `indexes` out of the list, as its menu's Remove or the Delete key asks. */
	function removeRows(indexes: number[]) {
		onremove?.(indexes);
		clear();
	}

	function dragEnd() {
		const done = drag;
		dragStop();
		if (!done?.started || done.gap === null) return;
		const { indexes, gap } = done;
		const to = gap - indexes.filter((k) => k < gap).length;
		// Dropped where they were, together: nothing moved.
		if (indexes.every((k, j) => k === to + j)) return;
		void move([{ indexes, to }], `${plural(indexes.length, 'song')} moved to position ${to + 1}`);
	}

	function dragStop() {
		drag = null;
		dragPointer = null;
		cancelAnimationFrame(frame);
		frame = 0;
	}

	/**
	 * The gap nearest the pointer: before the first row whose middle is below it. Only the rows of
	 * the chunk the pointer is over are measured, as rows in chunks off screen are not laid out.
	 */
	function aim() {
		if (!drag || !listEl) return;
		const y = drag.y;
		const wrappers = [...listEl.querySelectorAll<HTMLElement>('.chunk')];
		// Below every chunk, the pointer is past the last one's rows.
		const over = wrappers.findIndex((chunk) => y < chunk.getBoundingClientRect().bottom);
		const at = over === -1 ? wrappers.length - 1 : over;
		const rows = [...wrappers[at].querySelectorAll<HTMLElement>('.track')];
		const k = rows.findIndex((r) => {
			const box = r.getBoundingClientRect();
			return y < box.top + box.height / 2;
		});
		const top = listEl.getBoundingClientRect().top;
		drag.gap = at * CHUNK + (k === -1 ? rows.length : k);
		drag.line =
			k === -1
				? rows.at(-1)!.getBoundingClientRect().bottom - top
				: rows[k].getBoundingClientRect().top - top;
	}

	/** Near the top or bottom of what scrolls, scrolls toward it, faster the closer it gets. */
	function autoScroll() {
		if (!drag?.started) {
			frame = 0;
			return;
		}
		const edge = 56;
		const box = scroller?.getBoundingClientRect() ?? { top: 0, bottom: innerHeight };
		// What the page lets scroll under chrome (a bar over its foot) is not where it is seen.
		const covered = scroller ? parseFloat(getComputedStyle(scroller).scrollPaddingBottom) || 0 : 0;
		const bottom = box.bottom - covered;
		const into =
			drag.y < box.top + edge
				? drag.y - (box.top + edge)
				: drag.y > bottom - edge
					? drag.y - (bottom - edge)
					: 0;
		if (into) {
			(scroller ?? document.scrollingElement!).scrollTop += Math.max(-20, Math.min(20, into / 3));
			aim();
		}
		frame = requestAnimationFrame(autoScroll);
	}

	/**
	 * Whether a key pressed at `target` is this list's: focus is in it, or in no song list and this
	 * is the page's first.
	 */
	function ours(target: Element) {
		const list = target.closest('[data-song-list]') ?? document.querySelector('[data-song-list]');
		return list === listEl;
	}

	/**
	 * Whether focus at `target` is in this list, or on nothing, as after a click on a row's empty
	 * part, where this is the page's first list: never a control elsewhere.
	 */
	function focusedIn(target: Element) {
		return target === document.body ? ours(target) : target.closest('[data-song-list]') === listEl;
	}

	/**
	 * Ctrl/Cmd+A selects every row, Escape lets go and Delete or Backspace removes them where rows are removed,
	 * unless focus is somewhere they mean more;
	 * Alt+↑/↓ moves the selection.
	 */
	function onkeydown(e: KeyboardEvent) {
		if (e.defaultPrevented) return;
		if (drag && e.key === 'Escape') {
			// Escape drops nothing.
			e.preventDefault();
			dragStop();
			return;
		}
		if ((e.target as Element).closest('input, textarea, select, [contenteditable], dialog')) {
			return;
		}
		if (e.key === 'a' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
			if (!ours(e.target as Element)) return;
			e.preventDefault();
			moved = '';
			selection.all(order);
		} else if (e.key === 'Escape' && selection.size > 0) {
			// Taken, so a panel or the phone's player over the list stays open.
			e.preventDefault();
			clear();
		} else if (
			(e.key === 'Delete' || e.key === 'Backspace') &&
			onremove &&
			selection.size > 0 &&
			focusedIn(e.target as Element)
		) {
			e.preventDefault();
			removeRows(selectedIndexes);
		} else if (
			(e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
			e.altKey &&
			onmove &&
			selection.size > 0
		) {
			e.preventDefault();
			if (movable) step(e.key === 'ArrowUp' ? -1 : 1);
			else moved = `The list is ${sort ? 'sorted' : 'filtered'}, so songs can’t be moved`;
		}
	}

	const isAlbum = $derived(variant === 'album');
	// Multi-disc albums are presented as discs (`requirements/albums.md` §4). Sorted, the
	// tracks are one run: a disc's heading would stand over songs from either disc.
	const multiDisc = $derived(
		isAlbum && sort === null && new Set(tracks.map((t) => t.discNumber)).size > 1
	);

	const fields: readonly SortField[] = $derived(
		isAlbum ? ALBUM_FIELDS : added ? PLAYLIST_FIELDS : FIELDS
	);
	const tagTypes: readonly TagType[] = $derived(page.data.tagTypes ?? []);
	const options = $derived(columnOptions(fields, tagTypes));
	// A tag column with a filter on it stays shown, so the filter has its heading.
	const locked = $derived(
		new Map<ColumnId, string>(
			tagTypes.flatMap((type) =>
				knownTags.ofType(libraryId, shownTags ? chosenTags(shownTags) : [], type.key).length
					? [[tagColumn(type.key), 'Filtered']]
					: []
			)
		)
	);
	const columns = $derived(
		shownColumns(options, prefs.columnsOf(list) ?? defaultColumns(fields), new Set(locked.keys()))
	);
	const shownIds = $derived(columns.map((o) => o.id));
	const grid = $derived(rowGrid(columns, !isAlbum));
	/** The tag columns shown, each with the grid area it sits in. */
	const tagColumns = $derived(
		columns
			.flatMap((o) => {
				const type = tagTypes.find((t) => t.key === columnTagType(o.id));
				return type ? [type] : [];
			})
			.map((type, n) => ({ type, area: tagArea(n) }))
	);
	const has = $derived({
		artist: shownIds.includes('artist'),
		album: !isAlbum && shownIds.includes('album'),
		year: shownIds.includes('year'),
		added: !!added && shownIds.includes('added')
	});
	/** The sorts as the narrow list's menu lists them: a choice steps its field, so each starts ascending. */
	const sortOptions = $derived(
		fields.map((field) => ({ key: field, label: labels[field], first: 'asc' as const }))
	);

	/** What the last click on a heading did, for screen readers. */
	let sorted = $state('');

	function sortBy(field: SortField) {
		const next = nextSort(sort, field);
		onsort?.(next);
		sorted = sortSaid(next);
	}

	/** A heading's name says how the list is sorted by it, if it is. */
	function sortLabel(field: SortField): string {
		if (sort?.field !== field) return labels[field];
		return `${labels[field]}, sorted ${sort.order === 'asc' ? 'ascending' : 'descending'}`;
	}

	/**
	 * Whether the row's song can play: one the library has, unless the device lacks it with no
	 * request to be made (offline, not merely unreachable: the server may be back at any moment);
	 * one the server lost, only from a copy the device holds.
	 */
	function canPlay(track: TrackSummary) {
		const status = held.get(track.id);
		return track.availability === 'available' ? !notOnDevice(status) : holdsCopy(status);
	}

	function play(i: number) {
		if (!canPlay(tracks[i])) return;
		player.play(tracks, i, context, from, tracks[i].availability === 'missing');
		onplay?.(tracks[i]);
	}

	/** The selected rows in the list's order. */
	const selectedIndexes = $derived(selection.keys.sort((a, b) => a - b));

	/** Row `i`, or the selection if the row is in it, as a drag, a ⋯ or a removal takes it. */
	const rowIndexes = (i: number) => (selection.has(i) ? selectedIndexes : [i]);
	const rowTracks = (i: number) => rowIndexes(i).map((k) => tracks[k]);

	/**
	 * What row `i`'s ⋯ and context menu act on: its song, which plays from here in the list, or the
	 * selection it is in.
	 */
	function rowTarget(i: number): Target {
		const chosen = rowTracks(i);
		const indexes = rowIndexes(i);
		const remove = onremove && (() => removeRows(indexes));
		if (chosen.length > 1) return { kind: 'tracks', tracks: chosen, remove };
		return trackTarget(tracks[i], canPlay(tracks[i]) ? () => play(i) : undefined, remove);
	}

	/** What swiping a row by touch does, as its menu does: left queues its song next, right last. */
	function swipes(track: TrackSummary): { left?: SwipeAction; right?: SwipeAction } {
		const queue = queueActions(trackTarget(track), { fetch, libraryId, path: page.url.pathname });
		return { left: swipeOf(queue, 'queueNext'), right: swipeOf(queue, 'queueLast') };
	}

	/** The wait before a mouse's drag marks the rows it lifted, which the browser has drawn by then. */
	let lifting: ReturnType<typeof setTimeout> | undefined;

	/**
	 * A mouse drags the row, or the selection if the row is in it, to the queue or a playlist in
	 * the sidebar, and where rows can be moved, to another place in the list. The rows are marked
	 * once the browser has taken its picture of the row, which would otherwise show them faded.
	 */
	function dragRow(e: DragEvent, i: number) {
		lift(e, songs(rowTracks(i)), libraryId);
		if (!movable) return;
		if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copyMove';
		const indexes = rowIndexes(i);
		const at = { x: e.clientX, y: e.clientY };
		lifting = setTimeout(() => {
			if (!selection.has(i)) {
				moved = '';
				selection.only(i);
			}
			drag = { indexes, native: true, ...at, started: true, gap: null, line: 0 };
		});
	}

	/**
	 * Whether a mouse's drag of this list's rows is over the page that scrolls it, where they
	 * would land somewhere in the list; elsewhere, the queue or a playlist takes them. That is
	 * where the event happened: a panel lying over the page is not the page, whatever it takes.
	 * When the document scrolls, the window's rectangle stands for the page.
	 */
	function overPage(e: DragEvent): boolean {
		if (!drag?.native || e.defaultPrevented) return false;
		if (scroller) return scroller.contains(e.target as Node);
		return e.clientX >= 0 && e.clientX <= innerWidth && e.clientY >= 0 && e.clientY <= innerHeight;
	}

	/** Over the page, shows where the rows would land, and scrolls near its edges. */
	function dragOverPage(e: DragEvent) {
		if (!drag?.native) return;
		scroller ??= scrollParent(listEl);
		if (!overPage(e)) {
			drag.gap = null;
			cancelAnimationFrame(frame);
			frame = 0;
			return;
		}
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
		drag.x = e.clientX;
		drag.y = e.clientY;
		aim();
		if (!frame) frame = requestAnimationFrame(autoScroll);
	}

	/** Dropped on the page, the rows move to where it showed. */
	function dropOnPage(e: DragEvent) {
		if (!overPage(e)) return;
		e.preventDefault();
		dragEnd();
	}

	/** However the drag ended: dropped anywhere, or given up. */
	function dragRowEnd() {
		clearTimeout(lifting);
		drop();
		if (drag?.native) dragStop();
		scroller = null;
	}

	/** Whether a click at `target` is on one of the row's links or buttons, which act on their own. */
	const onControl = (target: EventTarget | null) =>
		!!(target as Element).closest('a, button:not(.title)');

	/**
	 * A click on row `i`, away from its links and buttons: selects it, as Shift and Ctrl or Cmd
	 * say. On touch a tap plays instead, until something is selected; then it adds or takes away
	 * its row.
	 */
	function rowClick(e: MouseEvent, i: number) {
		if (onControl(e.target)) return;
		if (longPressed || dragged) {
			longPressed = dragged = false;
			return;
		}
		if ((e as PointerEvent).pointerType !== 'touch') select(e, i);
		else if (selection.size > 0) toggle(i);
		else play(i);
	}
</script>

<svelte:window {onkeydown} onclick={clickAway} ondragover={dragOverPage} ondrop={dropOnPage} />

<!-- Song `i` of the list, after its disc's heading where it starts one. -->
{#snippet row(track: TrackSummary, i: number)}
	{#if multiDisc && (i === 0 || tracks[i - 1].discNumber !== track.discNumber)}
		<li class="disc">Disc {track.discNumber ?? '—'}</li>
	{/if}
	{@const current = player.current?.id === track.id}
	{@const missing = track.availability === 'missing'}
	{@const status = held.get(track.id)}
	{@const absent = !missing && notOnDevice(status)}
	<!-- A click selects the row and a double click plays it, a pointer's conveniences;
	     the title button is the keyboard's way to both. A right-click, the menu key or
	     (where a hold does not select) a long press opens the row's menu, and a swipe
	     queues its song. -->
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
	<li
		class="track"
		class:current
		class:missing={missing && !canPlay(track)}
		class:absent
		class:selected={selection.has(i)}
		class:dragged={drag?.started && drag.indexes.includes(i)}
		onclick={(e) => rowClick(e, i)}
		ondblclick={(e) => !onControl(e.target) && play(i)}
		onpointerdown={(e) => pointerDown(e, i)}
		onpointermove={pointerMove}
		onpointerup={pointerUp}
		onpointercancel={pointerCancel}
		draggable={canDrag}
		ondragstart={(e) => dragRow(e, i)}
		ondragend={dragRowEnd}
		oncontextmenu={(e) => (press || longPressed) && e.preventDefault()}
		{@attach libraryId ? shownInView(held, track.id) : false}
		{@attach (editable ? contextMenuWithoutHold : contextMenu)(() => rowTarget(i))}
	>
		<SwipeRow {...swipes(track)}>
			<div class="row">
				<span class="num tabular">
					{#if current && player.playing}
						<span class="eq" aria-label="Playing"><i></i><i></i><i></i></span>
					{:else}
						<span class="n">{isAlbum ? (track.trackNumber ?? '–') : i + 1}</span>
						{#if canPlay(track)}
							<!-- The pointer's; the keyboard plays with Enter on the title. -->
							<button
								type="button"
								class="play"
								tabindex="-1"
								aria-label="Play {track.title}"
								onclick={(e) => e.detail <= 1 && play(i)}
							>
								<Icon name="play" size={14} />
							</button>
						{/if}
					{/if}
				</span>
				{#if !isAlbum}
					<span class="thumb">
						<Artwork image={track.album.image} seed={track.album.id} size={40} />
					</span>
				{/if}
				<span class="title-col" {@attach fullText}>
					<!-- A pointer's click on the title reaches the row, which selects; Enter
					     (detail 0) plays, and Space selects. A song that cannot play can still
					     be selected, to remove it or add it elsewhere. -->
					<button
						type="button"
						class="title"
						aria-describedby={selection.has(i) ? hintId : undefined}
						onclick={(e) => {
							if (e.detail !== 0) return;
							e.stopPropagation();
							play(i);
						}}
						onkeydown={(e) => titleKey(e, i)}
						onkeyup={(e) => titleKey(e, i)}
					>
						{track.title}
					</button>
					{#if missing}<UnavailableBadge />{/if}
					{#if absent}<UnavailableBadge absent />{/if}
					<!-- A song gone from the server whose copy the device lacks is not downloaded, though pinned. -->
					<DownloadState status={missing && !holdsCopy(status) ? undefined : status} />
				</span>
				<span class="artist-col muted" {@attach fullText}
					><ArtistLinks artists={track.artists} /></span
				>
				{#if has.album}
					<span class="album-col muted" {@attach fullText}>
						<span class="clip"
							><a href={resolve('/albums/[id]', { id: track.album.id })}
								>{albumTitle(track.album.title)}</a
							></span
						>
					</span>
				{/if}
				{#if has.year}
					<span class="year muted tabular">{releaseYear(track.releaseDate) ?? ''}</span>
				{/if}
				{#if has.added && added}
					<span class="added muted tabular">{added[i] ? formatDate(added[i]) : ''}</span>
				{/if}
				{#each tagColumns as { type, area } (area)}
					<span class="tag-col muted" style:grid-area={area} {@attach fullText}>
						<span class="clip">
							{#each track.tags[type.key] ?? [] as tag, k (tag.id)}
								{#if k > 0}<span class="sep">, </span>{/if}
								<a href={resolve('/tags/[id]', { id: tag.id })}>{tag.name}</a>
							{/each}
						</span>
					</span>
				{/each}
				<span class="like" class:on={marks.liked(libraryId, track)}>
					<LikeButton library={libraryId} {track} />
				</span>
				<span class="duration muted tabular">{formatDuration(track.durationUs)}</span>
				<!-- Named for its song even where it acts on the selection the row is in. -->
				<MoreButton target={rowTarget(i)} label="Actions for {track.title}" />
				{#if detail}<div class="detail">{@render detail(i)}</div>{/if}
			</div>
		</SwipeRow>
	</li>
{/snippet}

{#snippet emptyNote()}
	<p class="empty muted">
		{empty}
		{#if filtered && onfilter}
			<button type="button" class="clear" onclick={() => onfilter({ ...UNFILTERED })}>
				Clear filters
			</button>
		{/if}
	</p>
{/snippet}

<!-- A heading that sorts by `field`, when the list sorts. -->
{#snippet sortHeading(field: SortField)}
	{@const order = sort?.field === field ? sort.order : null}
	{#if onsort}
		<button
			type="button"
			class="sort"
			class:active={order}
			aria-label={sortLabel(field)}
			title="Sort by {labels[field].toLowerCase()}"
			onclick={() => sortBy(field)}
		>
			{#if field === 'duration'}<Icon name="clock" size={15} />{:else}{labels[field]}{/if}
			{#if order}<Icon name={order === 'asc' ? 'up' : 'down'} size={13} />{/if}
		</button>
	{:else if field === 'duration'}
		<span role="img" aria-label="Duration"><Icon name="clock" size={15} /></span>
	{:else}
		{labels[field]}
	{/if}
{/snippet}

<!-- A filter that leaves no songs keeps the headings and says so, with the way to clear it. -->
{#if tracks.length === 0 && !filtered}
	{@render emptyNote()}
{:else}
	<!-- The list's own width, not the window's, decides its columns: the sidebar and the
	     page's padding take some of the window. -->
	<div
		class="list"
		class:album={isAlbum}
		class:bare={!has.artist}
		style:--cols={grid.columns}
		style:--areas={grid.areas}
		style:--head={grid.head}
	>
		<!-- Where the list is too narrow for its headings, the sorts and filters are this button's. -->
		{#if onsort}
			<div class="narrow">
				<SortFilterMenu
					{libraryId}
					options={sortOptions}
					sort={sort && { key: sort.field, order: sort.order }}
					onchoose={(key) => sortBy(key as SortField)}
					filter={shownTags}
					{onfilter}
				/>
			</div>
		{/if}
		<!-- Where every column has its heading; the title's holds the artists' too. -->
		<div class="row head" role="group" aria-label="Song columns">
			<span class="heading" style:grid-area="num" aria-hidden="true">#</span>
			<span class="heading titles" style:grid-area="title">
				{@render sortHeading('title')}
				{#if has.artist}{@render sortHeading('artist')}{/if}
			</span>
			{#each columns as option (option.id)}
				{#if option.id !== 'artist' && columnTagType(option.id) === undefined}
					<span class="heading" class:end={option.id === 'duration'} style:grid-area={option.id}>
						{@render sortHeading(option.id as SortField)}
					</span>
				{/if}
			{/each}
			{#each tagColumns as { type, area } (area)}
				<span class="heading" style:grid-area={area}>
					<TagColumnHeading {libraryId} {type} filter={shownTags} {onfilter} />
				</span>
			{/each}
			<span class="heading chooser" style:grid-area="more">
				<ColumnChooser
					{options}
					shown={shownIds}
					{locked}
					onchange={(columns) => prefs.setColumns(list, columns)}
				/>
			</span>
		</div>
		<span class="visually-hidden" aria-live="polite">{sorted}</span>
		<ol
			class="tracks"
			class:reorderable={editable && movable}
			class:dragging={drag?.started}
			bind:this={listEl}
			data-song-list
			{@attach holdTouch}
			ondragstart={(e) => movable && !canDrag && e.preventDefault()}
		>
			<!-- Keyed by position: a playlist may hold the same track twice. -->
			{#each { length: chunks }, c (c)}
				{@const rows = tracks.slice(c * CHUNK, (c + 1) * CHUNK)}
				<div class="chunk" role="none" style:--rows={rows.length}>
					{#each rows as track, j (j)}
						{@render row(track, c * CHUNK + j)}
					{/each}
				</div>
			{/each}
			{#if drag?.started && drag.gap !== null}
				<li class="drop" style:top="{drag.line}px" aria-hidden="true"></li>
			{/if}
		</ol>
		{#if tracks.length === 0}{@render emptyNote()}{/if}
	</div>
	{#if drag?.started && !drag.native}
		<div
			class="ghost"
			popover="manual"
			use:raised
			style:left="{drag.x + 14}px"
			style:top="{drag.y + 14}px"
			aria-hidden="true"
		>
			{plural(drag.indexes.length, 'song')}
		</div>
	{/if}
	{#if sentinel}
		<div {@attach sentinel} aria-hidden="true"></div>
	{/if}
{/if}

<span id={hintId} hidden>Selected</span>
<span class="visually-hidden" aria-live="polite">
	{moved || (selection.size ? `${plural(selection.size, 'song')} selected` : '')}
</span>

<style>
	.list {
		container: tracks / inline-size;
	}

	.tracks {
		list-style: none;
		margin: 0;
		padding: 0;
	}

	/* Rows and the header share their columns. Each cell has an area: the artists sit under the
	   title, and where the list is wide the album gets a column of its own. */
	.row {
		display: grid;
		grid-template-columns: 32px 40px minmax(0, 1fr) 32px 56px 36px;
		grid-template-areas:
			'num thumb title heart duration more'
			'num thumb artist heart duration more';
		align-items: center;
		column-gap: var(--space-3);
		padding-inline: var(--space-3);
	}

	.album .row {
		grid-template-columns: 32px minmax(0, 1fr) 32px 56px 36px;
		grid-template-areas:
			'num title heart duration more'
			'num artist heart duration more';
	}

	.tracks {
		--row-height: 56px;
	}

	.album .tracks {
		--row-height: 52px;
	}

	/* A chunk off screen is neither laid out nor painted, and holds the height it last had (at
	   first its rows' least), so resizing a long list lays out only the rows in view. Never put
	   `content-visibility` on each row: in Chromium, restyling thousands of such elements at once
	   (a modal, `inert`, a theme, a class on the list) costs time that grows with the square of
	   their count. */
	.chunk {
		content-visibility: auto;
		contain-intrinsic-size: auto calc(var(--rows) * var(--row-height));
	}

	.track {
		border-radius: var(--radius-m);
		cursor: pointer;
	}

	.track .row {
		min-height: var(--row-height);
		padding-block: var(--space-1);
	}

	/* A row's own line below the rest, from the title to the row's end, in every layout. */
	.detail {
		grid-row: 3;
		grid-column: title-start / -1;
		min-width: 0;
		padding-block-end: var(--space-1);
	}

	/* Where the list is too narrow for its headings, the sorts and filters are one button's, at the
	   end of the line above it. */
	.narrow {
		display: flex;
		justify-content: flex-end;
		margin-bottom: var(--space-1);
	}

	/* Only where every column has its heading; narrower lists sort from the button above. */
	.head {
		display: none;
		margin-bottom: var(--space-2);
		padding-block: var(--space-2);
		border-bottom: 1px solid var(--line);
		font-size: 13px;
		color: var(--muted);
	}

	.heading {
		display: flex;
		min-width: 0;
	}

	.heading.end {
		justify-content: flex-end;
	}

	.heading.titles {
		gap: var(--space-4);
	}

	.heading.chooser {
		justify-content: center;
	}

	.sort {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		min-width: 0;
		padding: 0;
		border: 0;
		border-radius: 4px;
		background: none;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}

	.sort:hover,
	.sort.active {
		color: var(--text);
	}

	.sort:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}

	.num {
		grid-area: num;
	}

	.thumb {
		grid-area: thumb;
	}

	.title-col {
		grid-area: title;
		align-self: end;
	}

	.artist-col {
		grid-area: artist;
		align-self: start;
		font-size: 13px;
	}

	.album-col {
		grid-area: album;
	}

	.year {
		grid-area: year;
	}

	.added {
		grid-area: added;
	}

	.duration {
		grid-area: duration;
	}

	.like {
		grid-area: heart;
	}

	/* A liked song's heart always shows. Another's shows, with a mouse, on the row pointed at,
	   focused, or selected; on touch it does not, and the ⋯ menu likes instead. */
	@media (hover: hover) {
		.like:not(.on) {
			opacity: 0;
		}

		.track:hover .like,
		.track:focus-within .like,
		.track.selected .like {
			opacity: 1;
		}
	}

	@media (hover: none) {
		.like:not(.on) {
			visibility: hidden;
		}
	}

	.track :global(.more) {
		grid-area: more;
	}

	/* Shown, as columns of their own, where the list is wide. */
	.year,
	.added,
	.tag-col {
		display: none;
	}

	/* Cells that cut their text off do it in an inner span, so the cell can fill the row and a
	   pointer anywhere in it shows the whole text (`fullText`). */
	.clip {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* With a mouse, ⋯ shows on the row being pointed at, focused, or selected; on touch, always. */
	@media (hover: hover) {
		.track :global(.more:not(.open)) {
			opacity: 0;
		}

		.track:hover :global(.more),
		.track:focus-within :global(.more),
		.track.selected :global(.more) {
			opacity: 1;
		}
	}

	.track:hover {
		background: var(--fill-hover);
	}

	/* A drag that starts on a row's link or artwork drags the row, not the link or the image. */
	.track[draggable='true'] :global(:is(a, img)) {
		-webkit-user-drag: none;
	}

	.track {
		/* Shift-click and a long press select rows, not text. */
		user-select: none;
		-webkit-touch-callout: none;
	}

	.reorderable {
		position: relative;
	}

	.dragging,
	.dragging .track {
		cursor: grabbing;
	}

	.track.dragged .row {
		opacity: 0.4;
	}

	.drop {
		position: absolute;
		left: 0;
		right: 0;
		height: 2px;
		margin-top: -1px;
		border-radius: 1px;
		background: var(--accent);
		pointer-events: none;
	}

	/* In the top layer, so it is drawn over the frosted chrome the page scrolls under. */
	.ghost {
		position: fixed;
		inset: auto;
		margin: 0;
		border: 0;
		overflow: visible;
		padding: var(--space-1) var(--space-3);
		border-radius: var(--radius-m);
		background: var(--accent);
		color: var(--on-accent);
		font-weight: 600;
		pointer-events: none;
	}

	.track.selected .row {
		border-radius: var(--radius-m);
		background: var(--accent-wash);
	}

	/* Forced colours drop the wash: a selected row is outlined, as `app.css` does a state. */
	@media (forced-colors: active) {
		.track.selected .row {
			outline: 2px solid Highlight;
			outline-offset: -2px;
		}
	}

	.track.current .title,
	.track.current .num {
		color: var(--accent);
	}

	.track.missing {
		cursor: default;
		opacity: 0.55;
	}

	.track.absent {
		cursor: default;
		opacity: 0.75;
	}

	.num {
		display: grid;
		place-items: center;
		color: var(--muted);
	}

	/* A row that can play shows Play in place of its number while pointed at. */
	.play {
		display: none;
		place-items: center;
		width: 28px;
		height: 28px;
		padding: 0;
		border: 0;
		border-radius: 50%;
		background: none;
		color: var(--text);
		cursor: pointer;
	}

	.track:hover .play {
		display: grid;
	}

	.track:hover .num:has(.play) .n {
		display: none;
	}

	.title-col {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
	}

	.title {
		all: unset;
		min-width: 0;
		font-weight: 500;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		cursor: inherit;
	}

	.title:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
		border-radius: 2px;
	}

	.artist-col {
		display: flex;
		min-width: 0;
	}

	/* Shown, as a column of its own, where the list is wide. */
	.album-col {
		display: none;
	}

	.year,
	.added {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.duration {
		text-align: right;
	}

	.disc {
		padding: var(--space-4) var(--space-3) var(--space-2);
		font-size: 12px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--muted);
	}

	/* Only the list's first heading; one that starts a later chunk keeps its space. */
	.chunk:first-child > .disc:first-child {
		padding-top: 0;
	}

	.eq {
		display: flex;
		align-items: flex-end;
		gap: 2px;
		height: 14px;
	}

	.eq i {
		width: 3px;
		background: var(--accent);
		border-radius: 1px;
		animation: eq 0.9s ease-in-out infinite;
	}

	.eq i:nth-child(2) {
		animation-delay: -0.3s;
	}

	.eq i:nth-child(3) {
		animation-delay: -0.6s;
	}

	@keyframes eq {
		0%,
		100% {
			height: 30%;
		}
		50% {
			height: 100%;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.eq i {
			animation: none;
			height: 70%;
		}
	}

	.empty {
		padding: var(--space-6) 0;
	}

	.clear {
		margin-left: var(--space-2);
		padding: 0;
		border: 0;
		background: none;
		color: var(--accent);
		font: inherit;
		cursor: pointer;
	}

	@media (max-width: 767px) {
		.row {
			grid-template-columns: 40px minmax(0, 1fr) 32px 48px 36px;
			grid-template-areas:
				'thumb title heart duration more'
				'thumb artist heart duration more';
			padding-inline: var(--space-2);
		}

		.track .num {
			display: none;
		}

		.album .row {
			grid-template-columns: 28px minmax(0, 1fr) 32px 48px 36px;
			grid-template-areas:
				'num title heart duration more'
				'num artist heart duration more';
		}

		.album .track .num {
			display: grid;
		}
	}

	/* Where the list has room for the columns, they are the ones chosen (`rowGrid`), and the headings
	   show. Last, so it wins over the phone layout above where a phone's list is that wide. */
	@container tracks (min-width: 600px) {
		.list .row {
			grid-template-columns: var(--cols);
			grid-template-areas: var(--areas);
			padding-inline: var(--space-3);
		}

		.list .row.head {
			display: grid;
			grid-template-areas: var(--head);
		}

		.narrow {
			display: none;
		}

		/* Without the artists, the title fills its row's height. */
		.bare .title-col {
			align-self: center;
		}

		.bare .artist-col {
			display: none;
		}

		.track .num {
			display: grid;
		}

		/* Each fills its row's height, its text centred, so a pointer anywhere in the cell is over it. */
		.album-col {
			display: flex;
			align-items: center;
			align-self: stretch;
			min-width: 0;
		}

		.year,
		.added {
			display: block;
		}

		.tag-col {
			display: flex;
			align-items: center;
			align-self: stretch;
			min-width: 0;
		}
	}
</style>
