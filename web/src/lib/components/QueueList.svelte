<script module lang="ts">
	import type { TrackSummary } from '$lib/api/types';

	/** Each track shown, by `trackKey`: held beyond one list, so switching tabs does not look them up again. */
	let shown = $state.raw(new Map<string, TrackSummary | null>());

	/** Lets go of every track held, as a new session would; for tests, which share the module. */
	export function forgetShown() {
		shown = new Map();
	}
</script>

<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import type { QueueAnchor } from '$lib/api/types';
	import { carried, drop, edgeStep } from '$lib/dragging';
	import { holdsCopy, lostNote, notOnDevice } from '$lib/downloads/availability';
	import { shownInView } from '$lib/downloads/shown.svelte';
	import { states } from '$lib/downloads/states.svelte';
	import { artistName, formatDuration, plural } from '$lib/format';
	import { player } from '$lib/player.svelte';
	import { queue } from '$lib/queue/client.svelte';
	import { anchorAt, MAX_SPACE, ROW, upNextPieces, upNextRow, upNextRows } from '$lib/queue/layout';
	import type { QueueRow } from '$lib/queue/protocol';
	import { realtime } from '$lib/realtime.svelte';
	import { lookup, trackKey } from '$lib/queue/summaries';
	import { addToQueue, placing } from '$lib/queueing.svelte';
	import Artwork from './Artwork.svelte';
	import Icon from './Icon.svelte';

	// A tab of the queue as a list of rows that are all `ROW` tall, so only the rows in view, and
	// a few beyond, are read from the queue and drawn however long it is
	// (`requirements/performance.md` §6). Up Next shows the Manual Queue apart from the context and
	// edits both (`requirements/queue.md` §2, §3): anything moves anywhere, by dragging the grip or
	// with Alt+↑/↓, and any row is removed with one press. History shows what played, newest
	// first: choosing a row goes back to it, and a row is removed or put at the front of Up Next.
	// Every change is an edit the queue client applies at once and sends on.

	let { tab = 'upNext' }: { tab?: 'upNext' | 'history' } = $props();
	/** Which tab this is; the parent draws a new list for each, so it never changes. */
	// svelte-ignore state_referenced_locally
	const up = tab === 'upNext';

	/** Rows drawn beyond the ones in view, so a scroll shows rows at once. */
	const OVERSCAN = 6;

	const manual = $derived(queue.counts.manual);
	const upNext = $derived(queue.counts.upNext);
	const history = $derived(queue.counts.history);
	const total = $derived(up ? upNextRows(manual, upNext) : history);

	let scroller = $state<HTMLDivElement>();
	let scrollTop = $state(0);
	let height = $state(0);
	/** The height drawn: a list taller than `MAX_SPACE` scrolls through a scaled range. */
	const space = $derived(Math.min(total * ROW, MAX_SPACE));
	/** Where in the whole list a scroll position is: past `MAX_SPACE`, a pixel scrolls more than one. */
	const at = (top: number) =>
		space > height ? (top * (total * ROW - height)) / (space - height) : top;
	const offset = $derived(at(scrollTop));
	const first = $derived(Math.max(0, Math.floor(offset / ROW) - OVERSCAN));
	const last = $derived(Math.min(total, Math.ceil((offset + height) / ROW) + OVERSCAN));
	/** Where row `v` is drawn, in the scrolled content. */
	const topOf = (v: number) => v * ROW - offset + scrollTop;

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

	/** The rows to draw: a heading or hint at once, an item once the queue has said which it is. */
	const drawn = $derived.by(() => {
		const out: {
			key: string;
			v: number;
			kind: 'heading' | 'hint' | 'item';
			text?: string;
			row?: QueueRow;
			/** An item's place among all of Up Next's items, from 1. */
			place?: number;
		}[] = [];
		for (let v = first; v < last; v++) {
			if (!up) {
				const row = ids.get(v);
				if (row) out.push({ key: idOf(row), v, kind: 'item', row, place: v + 1 });
				continue;
			}
			const row = upNextRow(v, manual);
			if (row.kind === 'heading') {
				const text = row.section === 'manual' ? 'Queued by you' : 'Up next';
				out.push({ key: `heading-${row.section}`, v, kind: 'heading', text });
			} else if (row.kind === 'hint') {
				out.push({ key: 'hint', v, kind: 'hint' });
			} else if (ids.has(v)) {
				out.push({ key: ids.get(v)!.item, v, kind: 'item', row: ids.get(v), place: row.at + 1 });
			}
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
			(first ?? document.getElementById(`queue-tab-${tab}`))?.focus();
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
			if (gap < 1 || gap > total) return;
			said = `${plural(items.length, 'song')} moved ${by < 0 ? 'up' : 'down'}`;
			return moveTo(items, gap);
		});
	}

	/** Removes the row's item, or the selection it is in, keeping focus in the list. */
	function remove(item: string) {
		const items = targets(item);
		const v = rowOf.get(item) ?? 0;
		const near = ids.get(v + 1) ?? ids.get(v - 1);
		const next = near && idOf(near);
		if (next && !items.includes(next)) focusItem = next;
		else focusFirst = true;
		send(up ? { type: 'remove', items } : { type: 'removePlays', plays: items.map(playOf) });
		selected.clear();
		said = `${plural(items.length, 'song')} removed`;
	}

	/** Plays the row now: from Up Next, everything ahead of it goes to History; from History, the queue goes back to it. */
	function choose(id: string) {
		focusFirst = true;
		if (up) player.jump(id);
		else player.rewind(playOf(id));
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

	/** A click on a row's title: Ctrl/Cmd selects it; otherwise it plays. */
	function titleClick(e: MouseEvent, item: string, ready: boolean) {
		if (e.ctrlKey || e.metaKey) toggle(item);
		else if (up && placing.what) placeHere(rowOf.get(item) ?? 0, item);
		else if (ready) choose(item);
	}

	// Dragging by the grab handle, with pointer events so a finger drags as a mouse does. The
	// handle takes no scroll from a finger, so touch drags at once. A press on it that does not
	// move selects the row, which is how touch selects. The scroller holds the pointer, since
	// the row it began on may scroll out of existence.
	type Drag = {
		items: string[];
		item: string;
		from: { x: number; y: number };
		/** Where the pointer is. */
		x: number;
		y: number;
		/** Once it has moved far enough to be a drag rather than a press. */
		started: boolean;
		/** The gap the items would drop into: before this row. */
		gap: number;
	};
	let drag = $state<Drag | null>(null);
	let frame = 0;
	/** Where focus goes when a place is to be chosen, so the keyboard starts there. */
	let endButton = $state<HTMLButtonElement>();
	$effect(() => {
		if (up && placing.what) endButton?.focus();
	});

	/** Begins a press on a row's handle; the pointer moving makes it a drag. */
	function gripDown(e: PointerEvent, item: string) {
		if (e.button !== 0 || !scroller) return;
		e.preventDefault();
		scroller.setPointerCapture(e.pointerId);
		const point = { x: e.clientX, y: e.clientY };
		drag = { item, items: targets(item), from: point, ...point, started: false, gap: 0 };
	}

	/** Follows the pointer once a press has moved. */
	function dragMove(e: PointerEvent) {
		if (!drag) return;
		drag.x = e.clientX;
		drag.y = e.clientY;
		if (!drag.started) {
			if (Math.hypot(e.clientX - drag.from.x, e.clientY - drag.from.y) < 4) return;
			drag.started = true;
			frame = requestAnimationFrame(autoScroll);
		}
		aim();
	}

	/** The gap nearest `clientY`, from the scroll position, as every row is the same height. */
	function gapAt(clientY: number) {
		const y = clientY - scroller!.getBoundingClientRect().top + at(scroller!.scrollTop);
		return Math.max(0, Math.min(total, Math.round(y / ROW)));
	}

	/** The gap nearest the pointer. */
	function aim() {
		if (drag && scroller) drag.gap = gapAt(drag.y);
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

	/** Keeps scrolling while a drag is held near an edge. */
	function autoScroll() {
		if (!drag?.started || !scroller) return;
		if (nudge(drag.y)) aim();
		frame = requestAnimationFrame(autoScroll);
	}

	// Songs, or an album, artist or playlist, dragged in from a browse view over Up Next
	// (`requirements/queue.md` §3): the gap they would drop into, as the browser reports the
	// drag, which it does steadily even when the mouse is still.
	let incoming = $state<number | null>(null);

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

	/** Ends a press: a drag drops where the line is; a press that did not move selects the row. */
	function dragUp() {
		const done = drag;
		dragStop();
		if (!done) return;
		if (!done.started) toggle(done.item);
		else {
			// A plain array: the page cannot post a reactive one to the worker.
			const [items, gap] = [[...done.items], done.gap];
			act(() => moveTo(items, gap));
			said = `${plural(done.items.length, 'song')} moved`;
		}
	}

	/** Drops nothing. */
	function dragStop() {
		drag = null;
		cancelAnimationFrame(frame);
	}

	/** Escape in the middle of a drag drops nothing, and while choosing a place adds nothing. */
	function onkeydown(e: KeyboardEvent) {
		if (e.key !== 'Escape') return;
		if (drag) {
			e.preventDefault();
			dragStop();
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
				? ({ state: 'ready', track, note: lostNote() } as const)
				: ({ state: 'unavailable', track: null, note: lostNote() } as const);
		}
		if (track && notOnDevice(status)) {
			return { state: 'absent', track, note: 'Not on this device' } as const;
		}
		return track
			? ({ state: 'ready', track, note: '' } as const)
			: ({ state: 'loading', track: null, note: '' } as const);
	}

	/** The words a row's buttons name it by. */
	const named = (s: ReturnType<typeof show>) =>
		s.state === 'unavailable'
			? 'unavailable track'
			: s.state === 'loading'
				? 'song'
				: s.track.title;
</script>

<svelte:window onkeydowncapture={onkeydown} />

{#if up && placing.what}
	<!-- The keyboard and touch way to drop: each row and heading below offers its place. -->
	<div class="placing" role="group" aria-label="Choose where to add">
		<span>Where should {placing.what.label} go?</span>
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
	onpointermove={dragMove}
	onpointerup={dragUp}
	onpointercancel={dragStop}
	ondragover={dragOver}
	ondragleave={dragLeave}
	ondrop={dragIn}
	class:dragging={drag?.started}
>
	{#if !queue.queueId}
		<p class="state muted">Play something to start a queue.</p>
	{:else if !up && history === 0}
		<p class="state muted">Nothing has played yet.</p>
	{:else}
		<ol class="space" style:height="{space}px" aria-label={up ? 'Up Next' : 'History'}>
			{#each drawn as row (row.key)}
				{#if row.kind === 'item'}
					{@const item = idOf(row.row!)}
					{@const s = show(row.row!)}
					{@const library = row.row!.libraryId}
					{@const track = row.row!.track}
					<!-- Keys are handled here for the buttons inside the row. -->
					<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
					<li
						class="row"
						class:selected={selected.has(item)}
						class:dragged={drag?.started && drag.items.includes(item)}
						data-item={item}
						data-state={s.state}
						aria-setsize={up ? upNext : history}
						aria-posinset={row.place}
						style:top="{topOf(row.v)}px"
						onkeydown={(e) => onrowkey(e, item)}
						onkeyup={(e) => onrowkey(e, item)}
						aria-busy={s.state === 'loading'}
						{@attach track ? shownInView(states('track', library), track) : false}
					>
						{#if up && placing.what}
							<button
								type="button"
								class="action here"
								aria-label="Add {placing.what.label} before {named(s)}"
								title="Add here"
								onclick={() => placeHere(row.v, item)}
							>
								<Icon name="plus" size={16} />
							</button>
						{:else if up}
							<!-- A pointer's way to move rows; the keyboard moves them with Alt+↑/↓ from the title. -->
							<span
								class="grip"
								title="Drag to move; Alt+↑/↓ moves from the keyboard"
								aria-hidden="true"
								onpointerdown={(e) => gripDown(e, item)}
							>
								<Icon name="grip" size={18} />
							</span>
						{:else}
							<!-- History's rows do not move, so the handle's place is a way to select by touch or mouse. -->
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
						{#if !up}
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
						{/if}
						<button
							type="button"
							class="action"
							aria-label="Remove {named(s)}"
							title="Remove"
							onclick={() => remove(item)}
						>
							<Icon name="close" size={16} />
						</button>
					</li>
				{:else}
					<li class="row heading" class:hint={row.kind === 'hint'} style:top="{topOf(row.v)}px">
						{#if row.kind === 'heading'}
							<h3>
								{row.text}
								<span class="muted count tabular">
									{(row.key === 'heading-manual' ? manual : upNext - manual).toLocaleString()}
								</span>
							</h3>
							{#if placing.what}
								{@const first = row.key === 'heading-manual'}
								<button
									type="button"
									class="here-heading"
									aria-label="Add {placing.what.label} {first ? 'first' : 'last'} in Queued by you"
									onclick={() => placeHere(row.v)}
								>
									{first ? 'Add first' : 'Add last'}
								</button>
							{/if}
						{:else}
							<span class="muted">Nothing queued.</span>
						{/if}
					</li>
				{/if}
			{/each}
			{#if drag?.started || incoming !== null}
				<li
					class="drop"
					style:top="{topOf(drag?.started ? drag.gap : incoming!)}px"
					aria-hidden="true"
				></li>
			{/if}
		</ol>
	{/if}
</div>
{#if drag?.started}
	<div class="ghost" style:left="{drag.x + 14}px" style:top="{drag.y + 14}px" aria-hidden="true">
		{plural(drag.items.length, 'song')}
	</div>
{/if}
<span class="visually-hidden" role="status" aria-live="polite">{said}</span>

<style>
	.scroll {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		position: relative;
	}

	.scroll.dragging {
		user-select: none;
		cursor: grabbing;
	}

	.state {
		margin: var(--space-6) 0 0;
		text-align: center;
	}

	.space {
		position: relative;
		list-style: none;
		margin: 0;
		padding: 0;
	}

	.row {
		position: absolute;
		inset-inline: 0;
		height: 56px;
		box-sizing: border-box;
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding-inline: var(--space-1);
		border-radius: var(--radius-m);
	}

	.row.selected {
		background: var(--accent-soft);
	}

	.row.dragged {
		opacity: 0.5;
	}

	.row:hover:not(.selected, .heading) {
		background: var(--surface-hover);
	}

	.heading {
		align-items: end;
		padding-bottom: var(--space-1);
		border-bottom: 1px solid var(--border);
		border-radius: 0;
	}

	.heading.hint {
		align-items: center;
		padding: 0;
		border: 0;
		font-size: 13px;
	}

	h3 {
		margin: 0;
		font-size: 13px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}

	.count {
		margin-left: var(--space-1);
		font-weight: 400;
	}

	.grip {
		display: grid;
		place-items: center;
		flex-shrink: 0;
		width: 24px;
		height: 40px;
		color: var(--text-faint);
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
		border: 1px solid var(--border);
		border-radius: 50%;
		background: transparent;
		color: transparent;
		cursor: pointer;
	}

	.pick[aria-pressed='true'] {
		border-color: var(--accent);
		background: var(--accent);
		color: var(--bg);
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
		color: var(--text-muted);
	}

	.title.absent {
		color: var(--text-muted);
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
		color: var(--text-muted);
		cursor: pointer;
	}

	.action:hover:not(:disabled) {
		background: var(--surface-hover);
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
	.here-heading {
		padding: var(--space-1) var(--space-3);
		border: 1px solid var(--border);
		border-radius: var(--radius-m);
		background: var(--surface);
		color: var(--text);
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}

	.here-heading {
		margin-left: auto;
		text-transform: none;
		letter-spacing: 0;
		font-weight: 400;
	}

	.here {
		color: var(--accent);
	}

	.ghost {
		position: fixed;
		z-index: 30;
		padding: var(--space-1) var(--space-3);
		border-radius: var(--radius-m);
		background: var(--accent);
		color: var(--bg);
		font-size: 13px;
		pointer-events: none;
	}
</style>
