<script module lang="ts">
	import type { TrackSummary } from '$lib/api/types';

	/** Each track shown, by `trackKey`: held beyond one list, so switching tabs does not look them up again. */
	let shown = $state.raw(new Map<string, TrackSummary | null>());

	/** Lets go of every track held, as a new session would; for tests, which share the module. */
	export function forgetShown() {
		shown = new Map();
	}

	/** Puts the ghost in the top layer, over the chrome whatever stacking context the list sits in. */
	function raised(node: HTMLElement) {
		node.showPopover();
	}
</script>

<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import { SvelteSet } from 'svelte/reactivity';
	import type { QueueAnchor } from '$lib/api/types';
	import { contextMenu } from '$lib/actions/context-menu';
	import { queuedActions } from '$lib/actions/registry';
	import type { Target } from '$lib/actions/target';
	import { carried, drop, edgeStep } from '$lib/dragging';
	import { holdsCopy, lostNote, notOnDevice } from '$lib/downloads/availability';
	import { shownInView } from '$lib/downloads/shown.svelte';
	import { states } from '$lib/downloads/states.svelte';
	import { artistName, formatDuration, plural } from '$lib/format';
	import { player } from '$lib/player.svelte';
	import { queue } from '$lib/queue/client.svelte';
	import {
		anchorAt,
		LINE,
		MAX_SPACE,
		ROW,
		Rows,
		upNextPieces,
		upNextRow,
		upNextRows
	} from '$lib/queue/layout';
	import type { QueueRow } from '$lib/queue/protocol';
	import { RowPress, type Selects } from '$lib/queue/row-press.svelte';
	import { realtime } from '$lib/realtime.svelte';
	import { lookup, trackKey } from '$lib/queue/summaries';
	import { addToQueue, placing } from '$lib/queueing.svelte';
	import { viewport } from '$lib/viewport.svelte';
	import Artwork from './Artwork.svelte';
	import Icon from './Icon.svelte';
	import { tabId } from './QueueTabs.svelte';
	import SwipeRow, { type SwipeAction, swipeOf } from './SwipeRow.svelte';

	// A tab of the queue as a list of rows that are all `ROW` tall but Up Next's line, which is
	// short, so only the rows in view, and a few beyond, are read from the queue and drawn however
	// long it is
	// (`requirements/performance.md` §6). Up Next shows the Manual Queue apart from the context, the
	// line where Queue last adds songs between them, and edits both (`requirements/queue.md` §2,
	// §3): anything moves anywhere, by dragging the row (by touch, its grip at the row's end) or with
	// Alt+↑/↓, and to the top from its menu or by a swipe right; any row is removed with Delete, by
	// dragging it out of the panel, from its menu, or by touch with a swipe left. History shows what
	// played, newest first: choosing a row goes back to it,
	// and a row is removed or put at the front of Up Next, from its menu or by touch with its
	// buttons. A row's menu opens on a right-click, a long press or the menu key. Every change is
	// an edit the queue client applies at once and sends on.

	let { tab = 'upNext' }: { tab?: 'upNext' | 'history' } = $props();
	/** Which tab this is; the parent draws a new list for each, so it never changes. */
	// svelte-ignore state_referenced_locally
	const up = tab === 'upNext';

	/** Rows drawn beyond the ones in view, so a scroll shows rows at once. */
	const OVERSCAN = 6;

	const manual = $derived(queue.counts.manual);
	const upNext = $derived(queue.counts.upNext);
	const history = $derived(queue.counts.history);
	const total = $derived(up ? upNextRows(upNext) : history);
	/**
	 * Whether rows carry their touch controls (in Up Next the grip, in History select, queue next
	 * and remove): on a phone, or wherever the primary pointer is a finger. A mouse gets plain rows.
	 */
	const touchRows = $derived(viewport.phone || viewport.touch);

	let scroller = $state<HTMLDivElement>();
	let scrollTop = $state(0);
	let height = $state(0);
	/**
	 * Where the rows are. Up Next's line is short, but while something is being placed it is a
	 * row's height, to hold its Add last button.
	 */
	const rows = $derived(new Rows(up ? manual : null, placing.what ? ROW : LINE));
	/** The whole list's length, in pixels. */
	const length = $derived(rows.top(total));
	/** The height drawn: a list taller than `MAX_SPACE` scrolls through a scaled range. */
	const space = $derived(Math.min(length, MAX_SPACE));
	/** Where in the whole list a scroll position is: past `MAX_SPACE`, a pixel scrolls more than one. */
	const at = (top: number) => (space > height ? (top * (length - height)) / (space - height) : top);
	const offset = $derived(at(scrollTop));
	const first = $derived(Math.max(0, Math.floor(rows.at(offset)) - OVERSCAN));
	const last = $derived(Math.min(total, Math.ceil(rows.at(offset + height)) + OVERSCAN));
	/** Where row `v` is drawn, in the scrolled content. */
	const topOf = (v: number) => rows.top(v) - offset + scrollTop;

	/**
	 * What names a row in this list: an Up Next item, or a History play with its item, as
	 * `<play>:<item>`, since an item can have been played more than once.
	 */
	const idOf = (row: QueueRow) => (up ? row.item : `${row.play}:${row.item}`);
	/** The play an id of a History row names, as edits do. */
	const playOf = (id: string) => ({
		play: Number(id.slice(0, id.indexOf(':'))),
		item: id.slice(id.indexOf(':') + 1)
	});

	/** The queue's row of each row of the list that has one, and each track shown: read for the rows in view. */
	let ids = $state.raw(new Map<number, QueueRow>());
	/** Where each item is, the inverse of `ids`. */
	const rowOf = $derived(new Map([...ids].map(([v, row]) => [idOf(row), v])));

	/** An item's row to draw: `place` is its place in its group, from 1. */
	type Drawn = { key: string; v: number; row: QueueRow; place: number };

	/**
	 * The item rows to draw, once the queue has said which item each is: in Up Next, the Manual
	 * Queue's in `manual` and the context's in `rest`, and whether the line between them is in
	 * view; in History, every play in `rest`.
	 */
	const drawn = $derived.by(() => {
		const out = { manual: [] as Drawn[], rest: [] as Drawn[], line: false };
		for (let v = first; v < last; v++) {
			const at = up ? upNextRow(v, manual) : ({ kind: 'item', at: v } as const);
			if (at.kind === 'line') {
				out.line = true;
				continue;
			}
			const row = ids.get(v);
			if (!row) continue;
			const mine = up && at.at < manual;
			const place = at.at + 1 - (up && !mine ? manual : 0);
			(mine ? out.manual : out.rest).push({ key: idOf(row), v, row, place });
		}
		return out;
	});

	/** The queue revision `ids` was read at, so an action knows whether it sees the queue as it is. */
	let idsRevision = 0;
	/** The revision when the last edit was sent: `ids` is stale until one after it is read. */
	let sentAt = -1;
	/** Whether `ids` was read after the last edit was sent, so it shows the queue as it is. */
	const fresh = () => idsRevision > sentAt;
	/** Actions waiting for `ids` to catch up with an edit, run in order. */
	const held: (() => Promise<void> | void)[] = [];
	let running = false;

	/** Runs held actions one at a time, each once `ids` shows the queue as the one before left it. */
	async function flush() {
		if (running) return;
		running = true;
		try {
			while (held.length > 0 && fresh()) await held.shift()!();
		} finally {
			running = false;
		}
	}

	/** Runs `action` when the rows drawn are the queue as it is, after the actions before it. */
	function act(action: () => Promise<void> | void) {
		held.push(action);
		void flush();
	}

	/** Sends an edit; rows drawn are stale until the queue's answer to it is read. */
	function send(edit: Parameters<typeof queue.edit>[0]) {
		sentAt = queue.revision;
		queue.edit(edit);
	}

	// An edit the queue refused changes nothing, so there is no change to wait for.
	$effect(() => {
		void queue.refusal;
		sentAt = -1;
		untrack(() => void flush());
	});

	// Reads what is in view. A change to the queue, or a scroll, asks again. The rows are known
	// as soon as the queue answers, so a drop can be aimed at them; each is drawn at once, and
	// shows its track once the lookup has it. A lookup that is overtaken by a scroll still lands,
	// since the next view may want the same tracks. A lookup that failed asks again once the
	// connection returns.
	$effect(() => {
		void realtime.connected;
		const revision = queue.revision;
		const [from, to] = [first, last];
		const [m, n] = [manual, upNext];
		const h = history;
		let current = true;
		(async () => {
			// eslint-disable-next-line svelte/prefer-svelte-reactivity -- made whole, then replaces `ids`
			const found = new Map<number, QueueRow>();
			const pieces = up
				? upNextPieces(from, to, m, n)
				: [{ offset: from, limit: Math.min(to, h) - from, row: from }];
			for (const piece of pieces.filter((p) => p.limit > 0)) {
				const window = await queue.rows(tab, piece.offset, piece.limit);
				window.rows.forEach((row, k) => found.set(piece.row + k, row));
			}
			if (!current) return;
			ids = found;
			idsRevision = revision;
			const refs = [...found.values()].flatMap((row) =>
				row.status === 'known' && row.track
					? [{ libraryId: row.libraryId, trackId: row.track }]
					: []
			);
			const missing = refs.filter((ref) => !shown.has(trackKey(ref.libraryId, ref.trackId)));
			if (missing.length > 0) {
				const got = await lookup(missing);
				// Rows scrolled past are let go, so a long scroll through a long queue stays bounded; only the
				// run for the view now showing lets go, so a lookup that lands late never drops its rows.
				const inView = refs.map((r) => trackKey(r.libraryId, r.trackId));
				const kept =
					current && shown.size > 1000
						? new Map(inView.filter((k) => shown.has(k)).map((k) => [k, shown.get(k)!]))
						: shown;
				shown = new Map([...kept, ...got]);
			}
			await tick();
			void flush();
			refocus();
			land();
		})().catch(() => {
			// The queue closed, or the page is going: nothing more to show.
		});
		return () => {
			current = false;
		};
	});

	// A selection belongs to one queue and to the song playing: when either changes, rows have
	// moved to History or gone from it, so what was selected is dropped.
	const selected = new SvelteSet<string>();
	$effect(() => {
		void [queue.queueId, queue.current];
		untrack(() => selected.clear());
	});

	/** What the last edit was, for screen readers. */
	let said = $state('');
	/** The item whose title should have focus once its row is drawn again, after a move. */
	let focusItem: string | null = null;
	/** Focus should go to the first title, as after a jump took the focused row away. */
	let focusFirst = false;

	/** The title button of `item`'s row, if the row is drawn. */
	const titleOf = (item: string) =>
		scroller?.querySelector<HTMLElement>(`[data-item="${CSS.escape(item)}"] .title`) ?? null;

	/** Gives focus back to the row an edit moved, which is drawn again in its new place. */
	function refocus() {
		if (!fresh() || scroller?.contains(document.activeElement)) return;
		const item = focusItem;
		focusItem = null;
		if (item) titleOf(item)?.focus();
		else if (focusFirst) {
			// With no row left, focus stays with the tab rather than falling to the page.
			const first = scroller?.querySelector<HTMLElement>('.title');
			(first ?? document.getElementById(tabId(tab)))?.focus();
		}
		focusFirst = false;
	}

	/**
	 * Moves `items` to just before row `gap` of Up Next, unless that leaves them where they are.
	 * The rows the drop looks at are read first if they are not drawn: after a scroll they may
	 * not be, and an unread row is not the end of a section.
	 */
	async function moveTo(items: string[], gap: number) {
		const where = items.map((item) => rowOf.get(item)).filter((v) => v !== undefined);
		const near = Math.min(...where);
		const far = Math.max(...where);
		if (
			where.length === items.length &&
			far - near + 1 === where.length &&
			gap >= near &&
			gap <= far + 1
		) {
			return;
		}
		send({ type: 'move', items, before: await anchorFor(gap, items) });
	}

	/**
	 * What a drop before row `gap` of Up Next anchors to, with the rows it looks at read first if
	 * they are not drawn. `moving` are the items being moved, which it does not anchor to.
	 */
	async function anchorFor(gap: number, moving: string[]): Promise<QueueAnchor> {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local
		const known = new Map([...ids].map(([v, row]) => [v, row.item]));
		for (const piece of upNextPieces(gap, gap + moving.length + 1, manual, upNext)) {
			if (known.has(piece.row) && known.has(piece.row + piece.limit - 1)) continue;
			const read = await queue.rows('upNext', piece.offset, piece.limit);
			read.rows.forEach((row, k) => known.set(piece.row + k, row.item));
		}
		return anchorAt(gap, manual, upNext, (v) => known.get(v), new Set(moving));
	}

	/** The items an action on `item` applies to: the selection if `item` is in it, else `item`. */
	const targets = (item: string) => (selected.has(item) ? [...selected] : [item]);

	/** Alt+↑/↓: the items step one place, across the Manual Queue's end if they reach it. */
	function step(item: string, by: -1 | 1) {
		focusItem = item;
		// Worked out when the rows show the queue as the press before left it.
		act(() => {
			const items = targets(item);
			const where = items.map((i) => rowOf.get(i)).filter((v) => v !== undefined);
			if (where.length === 0) return;
			const gap = by < 0 ? Math.min(...where) - 1 : Math.max(...where) + 2;
			if (gap < 0 || gap > total) return;
			said = `${plural(items.length, 'song')} moved ${by < 0 ? 'up' : 'down'}`;
			return moveTo(items, gap);
		});
	}

	/** Removes `items`, by default the row's item or the selection it is in, keeping focus in the list. */
	function remove(item: string, items = targets(item)) {
		const v = rowOf.get(item) ?? 0;
		const near = ids.get(v + 1) ?? ids.get(v - 1);
		const next = near && idOf(near);
		if (next && !items.includes(next)) focusItem = next;
		else focusFirst = true;
		send(up ? { type: 'remove', items } : { type: 'removePlays', plays: items.map(playOf) });
		for (const gone of items) selected.delete(gone);
		said = `${plural(items.length, 'song')} removed`;
	}

	/** Plays the row now: from Up Next, everything ahead of it goes to History; from History, the queue goes back to it. */
	function choose(id: string) {
		focusFirst = true;
		if (up) player.jump(id);
		else player.rewind(playOf(id));
	}

	/** Whether row `v` of Up Next is its first song, with nothing above it to move to the top of. */
	const atTop = (v: number) => v === (manual > 0 ? 0 : 1);

	/** The row moved to the top, and where it was on screen, to animate it up from once drawn there. */
	let arriving: { item: string; from: number } | null = null;

	/** The row of `item`, if it is drawn. */
	const rowEl = (item: string) =>
		scroller?.querySelector<HTMLElement>(`[data-item="${CSS.escape(item)}"]`) ?? null;

	/** Moves the Up Next row to the top of the Manual Queue, from where it goes up on screen. */
	function toTop(item: string) {
		const from = rowEl(item)?.getBoundingClientRect().top;
		focusItem = item;
		said = 'Song moved to the top';
		act(async () => {
			await moveTo([item], 0);
			if (from !== undefined) arriving = { item, from };
		});
	}

	/**
	 * Once the row moved to the top is drawn there, animates it up from where it was, unless motion
	 * is reduced.
	 */
	function land() {
		if (!arriving || !fresh()) return;
		const { item, from } = arriving;
		arriving = null;
		const el = rowEl(item);
		const by = el ? from - el.getBoundingClientRect().top : 0;
		if (!el || by === 0 || prefersReducedMotion.current) return;
		el.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }], {
			duration: 250,
			easing: 'ease-out'
		});
	}

	/** Puts the History play at the front of Up Next, and takes it out of History. */
	function requeue(id: string) {
		const v = rowOf.get(id) ?? 0;
		const near = ids.get(v + 1) ?? ids.get(v - 1);
		if (near) focusItem = idOf(near);
		else focusFirst = true;
		send({ type: 'requeue', play: playOf(id), key: crypto.randomUUID() });
		selected.delete(id);
		said = 'Song queued next';
	}

	/** Keys on a row: arrows between rows, Alt+arrows to move, Space to select, Delete to remove. */
	function onrowkey(e: KeyboardEvent, item: string) {
		const key = e.key;
		// Space acts on press and is held back on release; everything else acts once, on press.
		if (e.ctrlKey || e.metaKey || (e.type === 'keyup' && key !== ' ')) return;
		if (key === 'ArrowUp' || key === 'ArrowDown') {
			e.preventDefault();
			const by = key === 'ArrowUp' ? -1 : 1;
			if (e.altKey) {
				if (up) step(item, by);
				return;
			}
			const titles = [...(scroller?.querySelectorAll<HTMLElement>('.title') ?? [])];
			const place = titles.indexOf(e.target as HTMLElement);
			titles[place + by]?.focus();
		} else if (key === 'Delete' || key === 'Backspace') {
			e.preventDefault();
			remove(item);
		} else if (key === ' ' && e.target instanceof HTMLElement && e.target.matches('.title')) {
			// The browser would click the button on Space too.
			e.preventDefault();
			if (e.type === 'keydown') toggle(item);
		}
	}

	/** Selects `item`, or lets it go. */
	function toggle(item: string) {
		if (!selected.delete(item)) selected.add(item);
		said = `${plural(selected.size, 'song')} selected`;
	}

	/** Selects `item` alone, or lets it go if it already is the only one selected. */
	function selectAlone(item: string) {
		const only = selected.size === 1 && selected.has(item);
		selected.clear();
		if (!only) selected.add(item);
		said = `${plural(selected.size, 'song')} selected`;
	}

	/** A click on a row's title: Ctrl/Cmd selects it; otherwise it plays. */
	function titleClick(e: MouseEvent, item: string, ready: boolean) {
		if (e.ctrlKey || e.metaKey) toggle(item);
		else if (up && placing.what) placeHere(rowOf.get(item) ?? 0, item);
		else if (ready) choose(item);
	}

	// A press on a row, with pointer events so a finger drags as a mouse does. On touch rows it
	// is the grab handle that is pressed: it takes no scroll from a finger, so touch drags at once.
	// Otherwise the row itself is pressed: a mouse or pen that moves it drags, while a finger that
	// moves scrolls the list. A press that does not move selects the row, unless it was on one of
	// the row's buttons, which answers the click itself. Once a drag starts, the scroller holds
	// the pointer, since the row it began on may scroll out of existence. A drag let go outside
	// the queue panel removes what it carries.
	const press = new RowPress({
		gapAt,
		outside: outsidePanel,
		nudge,
		capture: (pointer) => scroller?.setPointerCapture(pointer),
		onselect: selectPressed,
		onmove: (items, gap, item) => {
			focusItem = item;
			act(() => moveTo(items, gap));
			said = `${plural(items.length, 'song')} moved`;
		},
		onremove: (items, item) => remove(item, items)
	});
	// A hold that opens a row's menu ends its press (`contextMenu`'s `onhold`), so the finger's
	// lift does not select the row too.
	/** Where focus goes when a place is to be chosen, so the keyboard starts there. */
	let endButton = $state<HTMLButtonElement>();
	$effect(() => {
		if (up && placing.what) endButton?.focus();
	});

	/** Begins a press on a touch row's handle, which a finger drags at once. */
	function gripDown(e: PointerEvent, item: string) {
		if (e.button !== 0 || !scroller) return;
		e.preventDefault();
		scroller.setPointerCapture(e.pointerId);
		press.down(e, item, targets(item), { movable: true, selects: 'toggle' });
	}

	/** Begins a press on a row without touch controls: a mouse or pen moving it in Up Next drags it. */
	function rowDown(e: PointerEvent, item: string) {
		if (touchRows || e.button !== 0 || press.pressing) return;
		const onButton = e.target instanceof Element && e.target.closest('button') !== null;
		const movable = up && !placing.what && e.pointerType !== 'touch';
		const selects = onButton ? 'none' : e.ctrlKey || e.metaKey || e.shiftKey ? 'toggle' : 'alone';
		if (movable || !onButton) press.down(e, item, targets(item), { movable, selects });
	}

	/**
	 * Whether a point is beside the queue panel the list is in, to its left or right. Above and
	 * below it count as inside, like its header and tabs, so a drag overshooting the list's end
	 * keeps scrolling instead of removing. On a phone the panel leaves little beside it but the
	 * player and the tab bar, so nothing there is outside; nor is anything for a list in no panel.
	 */
	function outsidePanel(x: number) {
		const panel = viewport.phone ? null : scroller?.closest('aside');
		if (!panel) return false;
		const box = panel.getBoundingClientRect();
		return x < box.left || x >= box.right;
	}

	/** The gap nearest `clientY`, from the scroll position. */
	function gapAt(clientY: number) {
		const y = clientY - scroller!.getBoundingClientRect().top + at(scroller!.scrollTop);
		return Math.max(0, Math.min(total, Math.round(rows.at(y))));
	}

	/**
	 * Near the top or bottom of the list, scrolls toward it, faster the closer `y`, the pointer's,
	 * gets. Returns whether it scrolled.
	 */
	function nudge(y: number): boolean {
		const by = edgeStep(y, scroller!.getBoundingClientRect());
		if (by) scroller!.scrollTop += by;
		return by !== 0;
	}

	// Songs, or an album, artist or playlist, dragged in from a browse view over Up Next
	// (`requirements/queue.md` §3): the gap they would drop into, as the browser reports the
	// drag, which it does steadily even when the mouse is still.
	let incoming = $state<number | null>(null);
	/** The gap the drop line is drawn at: a drag's in the list, or one dragged in from a view. */
	const dropAt = $derived(press.dragging ? press.gap : incoming);

	/** Aims a drag from a browse view, and scrolls toward an edge it is held at. */
	function dragOver(e: DragEvent) {
		if (!up || !carried.what || !scroller) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
		nudge(e.clientY);
		incoming = gapAt(e.clientY);
	}

	/** Takes the line away when the drag leaves the list. */
	function dragLeave(e: DragEvent) {
		if (!scroller?.contains(e.relatedTarget as Node | null)) incoming = null;
	}

	/** Adds what was dragged in at the gap it was dropped on. */
	function dragIn(e: DragEvent) {
		const { what, libraryId } = carried;
		if (!up || !what || !scroller) return;
		e.preventDefault();
		const gap = gapAt(e.clientY);
		incoming = null;
		drop();
		place(what, libraryId, gap);
	}

	/**
	 * Adds `what` before row `gap` of Up Next, in its turn after earlier edits, once the rows
	 * drawn are the queue as it is. The rows are stale until the queue answers the add.
	 */
	function place(what: NonNullable<typeof placing.what>, libraryId: string, gap: number) {
		act(async () => {
			const before = await anchorFor(gap, []);
			if (await addToQueue(what, libraryId, before)) sentAt = queue.revision;
		});
	}

	/** Puts what waits to be placed before row `gap`, the keyboard and touch way to drop it. */
	function placeHere(gap: number, item?: string) {
		const { what, libraryId } = placing;
		if (!what) return;
		placing.what = null;
		if (item) focusItem = item;
		else focusFirst = true;
		said = `${what.label} added to Up Next`;
		place(what, libraryId, gap);
	}

	/**
	 * Selects the row a press ended on, as `how` says. A mouse or pen press also moves focus to
	 * the row's title, where Delete and the arrows act, as a click on a button would.
	 */
	function selectPressed(item: string, how: Selects, pointerType: string) {
		if (how === 'none') return;
		if (how === 'toggle') toggle(item);
		else selectAlone(item);
		if (!touchRows && pointerType !== 'touch') titleOf(item)?.focus({ preventScroll: true });
	}

	/** Escape in the middle of a drag drops nothing, and while choosing a place adds nothing. */
	function onkeydown(e: KeyboardEvent) {
		if (e.key !== 'Escape') return;
		if (press.pressing) {
			e.preventDefault();
			press.cancel();
		} else if (up && placing.what) {
			e.preventDefault();
			placing.what = null;
		}
	}

	/**
	 * What a row shows of its track: the summary once it is held, whether it can play, and what it
	 * says if not: "not on this device" for one the library has and the device lacks while no
	 * request may be made, and "no longer in the library" for one the server lost, which still
	 * plays from a copy the device holds.
	 */
	function show(row: QueueRow) {
		const track = row.track ? shown.get(trackKey(row.libraryId, row.track)) : undefined;
		const status = row.track ? states('track', row.libraryId).get(row.track) : undefined;
		// A list that could not be read, or a track the account cannot reach: its cause is unknown.
		if (row.status === 'unavailable' || track === null) {
			return { state: 'unavailable', track: null, note: 'Unavailable' } as const;
		}
		if (track?.availability === 'missing') {
			return holdsCopy(status)
				? ({ state: 'ready', track, note: lostNote } as const)
				: ({ state: 'unavailable', track: null, note: lostNote } as const);
		}
		if (track && notOnDevice(status)) {
			return { state: 'absent', track, note: 'Not on this device' } as const;
		}
		return track
			? ({ state: 'ready', track, note: '' } as const)
			: ({ state: 'loading', track: null, note: '' } as const);
	}

	/**
	 * What a row's menu (right-click, long press, the menu key) acts on: its song, removed alone
	 * (a menu is named for one song, even in a selection), in Up Next moved to the top unless it is
	 * there, and in History put next as its button does. A row whose track is not known yet has
	 * none, nor does one held to be moved, so a finger that pauses on its grip still drags.
	 */
	function rowMenu(d: Drawn): Target | null {
		return press.grabbed ? null : rowTarget(d);
	}

	/** The row as its menu and swipes act on it; none while its track is not known. */
	function rowTarget({ key: item, v, row }: Drawn): Extract<Target, { kind: 'queued' }> | null {
		const { track } = show(row);
		if (!track) return null;
		return {
			kind: 'queued',
			track,
			remove: () => remove(item, [item]),
			toTop: up && !atTop(v) ? () => toTop(item) : undefined,
			requeue: up ? undefined : () => requeue(item)
		};
	}

	/**
	 * What swiping an Up Next row whose track is known does, as its menu does: right moves it to
	 * the top unless it is there, left removes it alone.
	 */
	function rowSwipes(d: Drawn): { left?: SwipeAction; right?: SwipeAction } {
		const target = up ? rowTarget(d) : null;
		if (!target) return {};
		const actions = queuedActions(target);
		return { left: swipeOf(actions, 'removeFromQueue'), right: swipeOf(actions, 'moveToTop') };
	}

	/** The words a row's buttons name it by. */
	const named = (s: ReturnType<typeof show>) =>
		s.state === 'unavailable'
			? 'unavailable track'
			: s.state === 'loading'
				? 'song'
				: s.track.title;
</script>

<svelte:window
	onkeydowncapture={onkeydown}
	onpointerup={(e) => press.lose(e.pointerId)}
	onpointercancel={(e) => press.lose(e.pointerId)}
	onblur={() => press.cancel()}
/>

{#snippet itemRow(entry: Drawn, setsize: number)}
	{@const item = entry.key}
	{@const s = show(entry.row)}
	{@const library = entry.row.libraryId}
	{@const track = entry.row.track}
	<!-- Keys are handled here for the buttons inside the row. -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<li
		class="row"
		class:selected={selected.has(item)}
		class:dragged={press.carries(item)}
		class:fine={!touchRows}
		data-item={item}
		data-state={s.state}
		aria-setsize={setsize}
		aria-posinset={entry.place}
		style:top="{topOf(entry.v)}px"
		onkeydown={(e) => onrowkey(e, item)}
		onkeyup={(e) => onrowkey(e, item)}
		onpointerdown={(e) => rowDown(e, item)}
		ondragstart={(e) => e.preventDefault()}
		aria-busy={s.state === 'loading'}
		{@attach track ? shownInView(states('track', library), track) : false}
		{@attach contextMenu(
			() => rowMenu(entry),
			() => press.cancel()
		)}
	>
		<SwipeRow {...rowSwipes(entry)}>
			<div class="cells">
				{#if up && placing.what}
					<button
						type="button"
						class="action here"
						aria-label="Add {placing.what.label} before {named(s)}"
						title="Add here"
						onclick={() => placeHere(entry.v, item)}
					>
						<Icon name="plus" size={16} />
					</button>
				{:else if !up && touchRows}
					<!-- History's rows do not move, so the handle's place is a way to select by touch. -->
					<button
						type="button"
						class="pick"
						aria-label="Select {named(s)}"
						aria-pressed={selected.has(item)}
						title="Select"
						onclick={() => toggle(item)}
					>
						<Icon name="check" size={16} />
					</button>
				{/if}
				<span class="thumb">
					{#if s.track}
						<Artwork image={s.track.album.image} seed={s.track.album.id} size={40} />
					{:else}
						<Artwork image={null} seed={item} size={40} />
					{/if}
				</span>
				<span class="text">
					<button
						type="button"
						class="title"
						class:unavailable={s.state === 'unavailable'}
						class:absent={s.state === 'absent'}
						aria-disabled={s.state !== 'ready'}
						aria-keyshortcuts={up ? 'Alt+ArrowUp Alt+ArrowDown Delete' : 'Delete'}
						onclick={(e) => titleClick(e, item, s.state === 'ready')}
					>
						{s.state === 'unavailable'
							? 'Unavailable track'
							: s.state === 'loading'
								? 'Loading'
								: s.track.title}
					</button>
					{#if s.state === 'unavailable'}
						<span class="muted sub">{s.note}</span>
					{:else if s.track}
						<span class="muted sub">
							{[s.track.artists.map((a) => artistName(a.name)).join(', '), s.note]
								.filter(Boolean)
								.join(' · ')}
						</span>
					{/if}
				</span>
				{#if s.track}
					<span class="muted tabular duration">{formatDuration(s.track.durationUs)}</span>
				{/if}
				{#if !up && touchRows}
					<button
						type="button"
						class="action"
						aria-label="Queue {named(s)} next"
						title="Queue next"
						disabled={s.state !== 'ready'}
						onclick={() => requeue(item)}
					>
						<Icon name="plus" size={16} />
					</button>
					<button
						type="button"
						class="action"
						aria-label="Remove {named(s)}"
						title="Remove"
						onclick={() => remove(item)}
					>
						<Icon name="close" size={16} />
					</button>
				{/if}
				{#if up && touchRows && !placing.what}
					<!-- A finger's way to move rows, at the row's end; the keyboard moves them with
					     Alt+↑/↓ from the title. A swipe left or the menu removes a row. Its press is
					     claimed on the grip itself, not where Svelte delegates it, so the row's swipe,
					     listening on the way up, sees it claimed and leaves it alone. -->
					<span
						class="grip"
						title="Drag to move"
						aria-hidden="true"
						onpointerdowncapture={(e) => gripDown(e, item)}
					>
						<Icon name="grip" size={18} />
					</span>
				{/if}
			</div>
		</SwipeRow>
	</li>
{/snippet}

{#if up && placing.what}
	<!-- The keyboard and touch way to drop: this bar, each row and the line below offer their places. -->
	<div class="placing" role="group" aria-label="Choose where to add">
		<span>Where should {placing.what.label} go?</span>
		<button
			type="button"
			aria-label="Add {placing.what.label} first in Queued by you"
			onclick={() => placeHere(0)}
		>
			Add first
		</button>
		<button type="button" bind:this={endButton} onclick={() => placeHere(total)}>
			Add to the end
		</button>
		<button type="button" onclick={() => (placing.what = null)}>Cancel</button>
	</div>
{/if}

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="scroll"
	bind:this={scroller}
	bind:clientHeight={height}
	onscroll={(e) => (scrollTop = e.currentTarget.scrollTop)}
	onpointermove={(e) => press.move(e)}
	onpointerup={(e) => press.up(e)}
	ondragover={dragOver}
	ondragleave={dragLeave}
	ondrop={dragIn}
	class:dragging={press.dragging}
>
	{#if !queue.queueId}
		<p class="state muted">Play something to start a queue.</p>
	{:else if !up && history === 0}
		<p class="state muted">Nothing has played yet.</p>
	{:else if up && upNext === 0 && !placing.what && incoming === null}
		<!-- With nothing up next there is no line to queue last at, only this; a drag over it brings
		     the line back to drop on, as choosing a place does. -->
		<p class="state muted">Nothing else in the queue.</p>
	{:else}
		<ol
			class="space"
			style:height="{space}px"
			style:--row="{ROW}px"
			aria-label={up ? 'Up Next' : 'History'}
		>
			{#if up}
				<li class="group">
					<div role="group" aria-label="Queued by you, {plural(manual, 'song')}">
						<ol>
							{#each drawn.manual as entry (entry.key)}
								{@render itemRow(entry, manual)}
							{/each}
						</ol>
					</div>
				</li>
				{#if drawn.line}
					<li
						class="row line"
						style:top="{topOf(manual)}px"
						style:height="{rows.top(manual + 1) - rows.top(manual)}px"
					>
						<span class="rule" role="separator" aria-label="Queue last adds songs here">
							<span class="mark"><Icon name="queueLast" size={16} /></span>
						</span>
						{#if placing.what}
							<button
								type="button"
								class="here-line"
								aria-label="Add {placing.what.label} last in Queued by you"
								onclick={() => placeHere(manual)}
							>
								Add last
							</button>
						{/if}
					</li>
				{/if}
				<li class="group">
					<div role="group" aria-label="Up next, {plural(upNext - manual, 'song')}">
						<ol>
							{#each drawn.rest as entry (entry.key)}
								{@render itemRow(entry, upNext - manual)}
							{/each}
						</ol>
					</div>
				</li>
			{:else}
				{#each drawn.rest as entry (entry.key)}
					{@render itemRow(entry, history)}
				{/each}
			{/if}
			{#if dropAt !== null}
				<li class="drop" style:top="{topOf(dropAt)}px" aria-hidden="true"></li>
			{/if}
		</ol>
	{/if}
</div>
{#if press.ghost}
	{@const ghost = press.ghost}
	<div
		class="ghost"
		class:out={ghost.out}
		popover="manual"
		use:raised
		style:left="{ghost.x + 14}px"
		style:top="{ghost.y + 14}px"
		aria-hidden="true"
	>
		{ghost.out ? 'Remove from queue' : plural(ghost.count, 'song')}
	</div>
{/if}
<span class="visually-hidden" role="status" aria-live="polite">{said}</span>

<style>
	/* Reaches into its host's padding each side (`--queue-gutter`), and pads itself back by as
	   much, so the rows stay where they were, the scrollbar is at the host's edge, and the line's
	   icon has the padding on the left to sit in, inside what scrolls. */
	.scroll {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		position: relative;
		margin-inline: calc(-1 * var(--queue-gutter, 0px));
		padding-inline: var(--queue-gutter, 0px);
	}

	.scroll.dragging {
		user-select: none;
		cursor: grabbing;
	}

	.state {
		margin: var(--space-6) 0 0;
		text-align: center;
	}

	.space,
	.group,
	.group ol {
		list-style: none;
		margin: 0;
		padding: 0;
	}

	/* Every row is placed in the list's space; a group only names its rows. */
	.space {
		position: relative;
	}

	.row {
		position: absolute;
		inset-inline: 0;
		height: var(--row);
		box-sizing: border-box;
		border-radius: var(--radius-m);
	}

	.cells,
	.line {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding-inline: var(--space-1);
	}

	.cells {
		height: 100%;
		box-sizing: border-box;
	}

	.row.selected {
		background: var(--accent-wash);
	}

	/* Forced colours drop the wash: a selected row is outlined, as `app.css` does a state. */
	@media (forced-colors: active) {
		.row.selected {
			outline: 2px solid Highlight;
			outline-offset: -2px;
		}
	}

	.row.dragged {
		opacity: 0.5;
	}

	.row:hover:not(.selected, .line) {
		background: var(--fill-hover);
	}

	/* A press on a row without touch controls selects or drags it, never its text. */
	.row.fine {
		user-select: none;
	}

	/* Spaces the rule from the Add last button. */
	.line {
		gap: var(--space-3);
	}

	/* A rule across the row, with the Queue last icon left of the list, in the padding its host
	   gives it (`--queue-gutter`), which the scroller reaches into. */
	.rule {
		display: flex;
		flex: 1;
		align-items: center;
		color: var(--muted);
	}

	.mark {
		position: absolute;
		inset-block: 0;
		inset-inline-start: calc(-1 * var(--queue-gutter, 0px));
		display: grid;
		place-items: center;
		width: var(--queue-gutter, 0px);
	}

	.rule::after {
		content: '';
		flex: 1;
		height: 1px;
		background: var(--line);
	}

	.grip {
		display: grid;
		place-items: center;
		flex-shrink: 0;
		width: 40px;
		height: 40px;
		color: var(--faint);
		cursor: grab;
		touch-action: none;
		user-select: none;
	}

	.grip:hover {
		color: var(--text);
	}

	.pick {
		display: grid;
		place-items: center;
		flex-shrink: 0;
		width: 24px;
		height: 24px;
		padding: 0;
		border: 1px solid var(--line);
		border-radius: 50%;
		background: transparent;
		color: transparent;
		cursor: pointer;
	}

	.pick[aria-pressed='true'] {
		border-color: var(--accent);
		background: var(--accent);
		color: var(--material-base);
	}

	.pick:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}

	.thumb {
		display: grid;
		flex-shrink: 0;
		width: 40px;
	}

	.text {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-width: 0;
	}

	.title {
		all: unset;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 14px;
		cursor: pointer;
	}

	.title:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
		border-radius: var(--radius-s);
	}

	.title[aria-disabled='true'] {
		cursor: default;
	}

	.title.unavailable {
		color: var(--muted);
	}

	.title.absent {
		color: var(--muted);
		font-style: italic;
	}

	.sub {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 12px;
	}

	.duration {
		flex-shrink: 0;
		font-size: 12px;
	}

	.action {
		display: grid;
		place-items: center;
		flex-shrink: 0;
		width: 32px;
		height: 32px;
		border: 0;
		border-radius: 50%;
		background: transparent;
		color: var(--muted);
		cursor: pointer;
	}

	.action:hover:not(:disabled) {
		background: var(--fill-hover);
		color: var(--text);
	}

	.action:disabled {
		opacity: 0.4;
		cursor: default;
	}

	.drop {
		position: absolute;
		inset-inline: 0;
		height: 2px;
		margin-top: -1px;
		background: var(--accent);
		pointer-events: none;
	}

	.placing {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--accent);
		border-radius: var(--radius-m);
		font-size: 13px;
	}

	.placing span {
		flex: 1 1 100%;
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.placing button,
	.here-line {
		padding: var(--space-1) var(--space-3);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
		background: var(--content-solid);
		color: var(--text);
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}

	.here {
		color: var(--accent);
	}

	/* In the top layer, so the panel's stacking context does not hold it under the bars. */
	.ghost {
		position: fixed;
		inset: auto;
		margin: 0;
		border: 0;
		overflow: visible;
		padding: var(--space-1) var(--space-3);
		border-radius: var(--radius-m);
		background: var(--accent);
		color: var(--material-base);
		font-size: 13px;
		pointer-events: none;
	}

	.ghost.out {
		background: var(--danger);
	}
</style>
