import { cdp, page, userEvent } from 'vitest/browser';
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { tick } from 'svelte';
import type { SentEdit, TrackSummary } from '$lib/api/types';
import type { DownloadStatus } from '$lib/catalog/protocol';
import { connectivity } from '$lib/connectivity.svelte';
import { LINE, ROW, Rows } from '$lib/queue/layout';
import type { QueueRow } from '$lib/queue/protocol';
import { realtime } from '$lib/realtime.svelte';
import { ambientTint, contrast, resolved, stacked } from '$lib/test-contrast';
import '../../app.css';

/** Whether the list is told the primary pointer is a finger. */
const pointer = vi.hoisted(() => ({ touch: false }));
vi.mock('$lib/viewport.svelte', async (original) => {
	const { viewport } = await original<typeof import('$lib/viewport.svelte')>();
	return {
		viewport: {
			get size() {
				return viewport.size;
			},
			get phone() {
				return viewport.phone;
			},
			get touch() {
				return pointer.touch;
			}
		}
	};
});

const fake = vi.hoisted(() => ({
	queue: {
		queueId: 'q1' as string | null,
		revision: 1,
		current: 'k.0' as string | null,
		counts: { manual: 0, upNext: 0, history: 0 },
		refusal: null as unknown,
		edit: (() => {}) as (edit: SentEdit) => void,
		rows: (async () => ({ rows: [] })) as (
			section: string,
			offset: number,
			limit: number
		) => Promise<{ rows: QueueRow[] }>
	},
	player: {
		jump: (() => {}) as (item: string) => void,
		rewind: (() => {}) as (play: { play: number; item: string }) => void
	},
	/** The rows of Up Next, in order. */
	upNext: [] as QueueRow[],
	/** The rows of History, newest first. */
	history: [] as QueueRow[],
	/** The tracks the lookup gives, by ID. */
	tracks: new Map<string, unknown>(),
	/** While set, a lookup that starts waits for it. */
	gate: null as Promise<void> | null,
	/** While set, a lookup fails: it gives nothing. */
	failing: false
}));

/** What the device says of each track, by ID, for the downloads' states. */
const said = vi.hoisted(() => ({}) as Record<string, DownloadStatus>);
vi.mock('$lib/catalog/client.svelte', () => ({
	catalog: {
		libraries: {},
		changes: 0,
		progress: null,
		onChanged: () => () => {},
		changedSince: () => false,
		setStreaming: () => {},
		download: async (ask: { ids: string[] }) =>
			JSON.stringify(ask.ids.filter((id) => said[id]).map((id) => said[id]))
	}
}));
vi.mock('$lib/queue/client.svelte', () => ({ queue: fake.queue }));
vi.mock('$lib/player.svelte', () => ({ player: fake.player }));
vi.mock('$lib/queue/summaries', async (original) => ({
	...(await original<typeof import('$lib/queue/summaries')>()),
	lookup: async (refs: { libraryId: string; trackId: string }[]) => {
		await fake.gate;
		if (fake.failing) return new Map();
		return new Map(
			refs.map((r) => [`${r.libraryId}/${r.trackId}`, fake.tracks.get(r.trackId) ?? null])
		);
	}
}));

const queue = $state(fake.queue);
Object.assign(fake, { queue });
queue.rows = async (section, offset, limit) => ({
	rows: (section === 'history' ? fake.history : fake.upNext).slice(offset, offset + limit)
});

const { default: QueueList, forgetShown } = await import('./QueueList.svelte');
const { default: ActionMenu } = await import('./menu/ActionMenu.svelte');
const { carried } = await import('$lib/dragging');
const { placing } = await import('$lib/queueing.svelte');

/** A track summary with the given ID and title. */
const summary = (id: string, title: string) =>
	({
		id,
		title,
		durationUs: 180_000_000,
		artists: [{ id: '1', name: 'Aurora Lane' }],
		album: { id: '9', title: 'Signal', image: null },
		availability: 'available'
	}) as unknown as TrackSummary;

/** A known row of item `k.<n>` whose track is `t<n>`. */
const known = (n: number): QueueRow => ({
	item: `k.${n}`,
	libraryId: '11',
	status: 'known',
	track: `t${n}`
});

/** Sets Up Next to `rows`, the first `manual` of them in the Manual Queue. */
function setUpNext(rows: QueueRow[], manual = 0) {
	fake.upNext = rows;
	fake.queue.counts = { manual, upNext: rows.length, history: 0 };
	fake.queue.revision++;
}

/** A known History row for play `play` of item `k.<n>`. */
const played = (play: number, n: number): QueueRow => ({ ...known(n), play });

/** Sets History to `rows`, newest first. */
function setHistory(rows: QueueRow[]) {
	fake.history = rows;
	fake.queue.counts = { manual: 0, upNext: 0, history: rows.length };
	fake.queue.revision++;
}

/** The History list. */
const historyList = () => page.getByRole('list', { name: 'History' });

/** The Up Next list. */
const list = () => page.getByRole('list', { name: 'Up Next' });
/** The row of `item`, once it is drawn. */
const row = (item: string) =>
	page.elementLocator(document.querySelector(`[data-item="${item}"]`) as Element);

/**
 * Makes the primary pointer a finger, or with `touch` false a mouse, as the list reads it
 * (`viewport.touch`). Not by CDP touch emulation: once set, even to off, it leaves the page with
 * no hover and no fine pointer for every file the worker runs after this one.
 */
const emulateTouch = (touch: boolean) => {
	pointer.touch = touch;
};

beforeEach(async () => {
	// A desktop window with a mouse; touch rows are tested apart.
	await page.viewport(1280, 800);
	emulateTouch(false);
	vi.restoreAllMocks();
	forgetShown();
	fake.tracks = new Map([0, 1, 2, 3].map((n) => [`t${n}`, summary(`t${n}`, `Song ${n}`)]));
	fake.queue.queueId = 'q1';
	fake.queue.refusal = null;
	fake.failing = false;
	realtime.connected = false;
});

afterAll(() => {
	// The files run after this one in the same browser page see the pointer it found.
	expect(matchMedia('(hover: hover) and (pointer: fine)').matches).toBe(true);
});

/** Renders the list of `tab`. */
function mount(tab: 'upNext' | 'history' = 'upNext') {
	return render(QueueList, { tab }, { baseElement: document.body });
}

/** Focuses the title button `name` in `within` and presses Delete on it. */
async function deleteFrom(name: string, within = page.getByRole('list'), nth = 0) {
	within.getByRole('button', { name, exact: true }).nth(nth).element().focus();
	await userEvent.keyboard('{Delete}');
}

/** How far down Up Next's list the gap before row `gap` is, its line short. */
const gapTop = (gap: number) => new Rows(fake.queue.counts.manual, LINE).top(gap);

/**
 * Presses `item`'s row by its `part` (its artwork) with a `pointerType` pointer, moves it to row
 * `gap` of the list's space and lets go there; a press with no `gap` is let go where it began.
 */
function pressRow(item: string, gap?: number, pointerType = 'mouse', part = '.thumb') {
	const body = document.querySelector(`[data-item="${item}"] ${part}`)!;
	const scroller = document.querySelector('.scroll')!;
	const box = body.getBoundingClientRect();
	const at = (clientY: number) =>
		({ clientX: box.x + 4, clientY, pointerId: 1, pointerType, button: 0, bubbles: true }) as const;
	const to = gap === undefined ? box.y + 4 : scroller.getBoundingClientRect().top + gapTop(gap);
	body.dispatchEvent(new PointerEvent('pointerdown', at(box.y + 4)));
	scroller.dispatchEvent(new PointerEvent('pointermove', at(to)));
	scroller.dispatchEvent(new PointerEvent('pointerup', at(to)));
}

/**
 * Presses `part` of a row, moves 100px so the drag has started, then cancels the pointer (the
 * browser taking the gesture over) and lets go; the ghost shows first.
 */
async function dragThenCancel(item: string, pointerType: string, part: string) {
	const body = document.querySelector(`[data-item="${item}"] ${part}`)!;
	const scroller = document.querySelector('.scroll')!;
	const box = body.getBoundingClientRect();
	const at = (clientY: number) =>
		({ clientX: box.x + 4, clientY, pointerId: 1, pointerType, button: 0, bubbles: true }) as const;
	body.dispatchEvent(new PointerEvent('pointerdown', at(box.y + 4)));
	scroller.dispatchEvent(new PointerEvent('pointermove', at(box.y + 104)));
	await expect.poll(() => document.querySelector('.ghost')).not.toBeNull();
	scroller.dispatchEvent(new PointerEvent('pointercancel', at(box.y + 104)));
	scroller.dispatchEvent(new PointerEvent('pointerup', at(box.y + 104)));
}

describe('QueueList', () => {
	it('moves a row with Alt+Arrow from its title, across the end of the Manual Queue', async () => {
		const edits: SentEdit[] = [];
		fake.queue.edit = (e) => {
			edits.push(e);
			fake.queue.revision++;
		};
		setUpNext([known(0), known(1), known(2)], 1);
		mount();
		/** The title button of `Song n`. */
		const title = (n: number) => list().getByRole('button', { name: `Song ${n}`, exact: true });
		await expect.element(title(2)).toBeVisible();

		// Down from the Manual Queue's last row lands before the context's first.
		title(0).element().focus();
		await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}');
		await expect
			.poll(() => edits.at(-1))
			.toEqual({
				type: 'move',
				items: ['k.0'],
				before: { type: 'before', item: 'k.1' }
			});

		// Up from the context's first row goes to the Manual Queue's end.
		title(1).element().focus();
		await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}');
		await expect
			.poll(() => edits.at(-1))
			.toEqual({
				type: 'move',
				items: ['k.1'],
				before: { type: 'manualEnd' }
			});

		// Up from the very first row has nowhere to go.
		title(0).element().focus();
		const before = edits.length;
		await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}');
		expect(edits).toHaveLength(before);
	});

	it('moves a row with Alt+Arrow to the front of the Manual Queue, and no further than the end', async () => {
		const edits: SentEdit[] = [];
		fake.queue.edit = (e) => {
			edits.push(e);
			fake.queue.revision++;
		};
		setUpNext([known(0), known(1), known(2)], 2);
		mount();
		/** The title button of `Song n`. */
		const title = (n: number) => list().getByRole('button', { name: `Song ${n}`, exact: true });
		await expect.element(title(2)).toBeVisible();
		title(1).element().focus();
		await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}');
		await expect
			.poll(() => edits.at(-1))
			.toEqual({ type: 'move', items: ['k.1'], before: { type: 'manualStart' } });

		const sent = edits.length;
		title(2).element().focus();
		await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}');
		await new Promise((r) => setTimeout(r, 50));
		expect(edits).toHaveLength(sent);
	});

	it('removes a row with Delete or Backspace', async () => {
		const edits: SentEdit[] = [];
		fake.queue.edit = (e) => {
			edits.push(e);
			fake.queue.revision++;
		};
		setUpNext([known(0), known(1)]);
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 1', exact: true })).toBeVisible();
		await deleteFrom('Song 0', list());
		list().getByRole('button', { name: 'Song 1', exact: true }).element().focus();
		await userEvent.keyboard('{Backspace}');
		expect(edits).toEqual([
			{ type: 'remove', items: ['k.0'] },
			{ type: 'remove', items: ['k.1'] }
		]);
	});

	it('draws a row with no grab handle and no remove button', async () => {
		setUpNext([known(0), known(1)], 1);
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 1', exact: true })).toBeVisible();
		for (const item of ['k.0', 'k.1']) {
			const el = row(item).element();
			expect(el.querySelector('.grip'), item).toBeNull();
			expect([...el.querySelectorAll('button')].map((b) => b.className.split(' ')[0])).toEqual([
				'title'
			]);
		}
	});

	it('moves a row dragged by its body, across the line too, and selects one only pressed', async () => {
		const edits: SentEdit[] = [];
		fake.queue.edit = (e) => {
			edits.push(e);
			fake.queue.revision++;
		};
		const jump = vi.spyOn(fake.player, 'jump');
		// Row 0 is the Manual Queue's, row 1 the line, rows 2 and 3 the context's.
		setUpNext([known(0), known(1), known(2)], 1);
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();

		pressRow('k.2', 1);
		await expect
			.poll(() => edits.at(-1))
			.toEqual({ type: 'move', items: ['k.2'], before: { type: 'manualEnd' } });
		// Focus follows the row dropped, so the keys go on from there.
		await expect
			.poll(() => document.activeElement)
			.toBe(list().getByRole('button', { name: 'Song 2', exact: true }).element());
		pressRow('k.0', 4);
		await expect
			.poll(() => edits.at(-1))
			.toEqual({ type: 'move', items: ['k.0'], before: { type: 'contextEnd' } });

		const sent = edits.length;
		pressRow('k.1');
		await expect.element(row('k.1')).toHaveClass('selected');
		// A finger that moves scrolls the list rather than dragging the row.
		pressRow('k.0', 4, 'touch');
		await new Promise((r) => setTimeout(r, 50));
		expect(edits).toHaveLength(sent);
		expect(jump).not.toHaveBeenCalled();
	});

	it('plays a row when it is clicked', async () => {
		const jump = vi.spyOn(fake.player, 'jump');
		setUpNext([known(0), known(1)]);
		mount();
		await list().getByRole('button', { name: 'Song 1', exact: true }).click();
		expect(jump).toHaveBeenCalledWith('k.1');
	});

	it('draws rows the queue is still learning, or cannot learn, without a track', async () => {
		fake.tracks.delete('t2');
		setUpNext([
			known(0),
			{ item: 'k.1', libraryId: '11', status: 'unknown', track: null },
			{ item: 'k.2', libraryId: '11', status: 'unavailable', track: null },
			known(3)
		]);
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 0', exact: true })).toBeVisible();
		await expect
			.element(list().getByRole('group', { name: 'Queued by you, 0 songs' }))
			.toBeInTheDocument();
		await expect.element(list().getByRole('button', { name: 'Song 0', exact: true })).toBeVisible();
		const loading = row('k.1');
		await expect.element(loading).toHaveAttribute('data-state', 'loading');
		await expect.element(loading).toHaveAttribute('aria-busy', 'true');
		await expect
			.element(loading.getByRole('button', { name: 'Loading' }))
			.toHaveAttribute('aria-disabled', 'true');
		const gone = row('k.2');
		await expect.element(gone).toHaveAttribute('data-state', 'unavailable');
		await expect.element(gone).toHaveTextContent('Unavailable');
		await expect
			.element(gone.getByRole('button', { name: 'Unavailable track', exact: true }))
			.toHaveAttribute('aria-disabled', 'true');
		// Either can still be removed.
		const edits: SentEdit[] = [];
		fake.queue.edit = (e) => void edits.push(e);
		await deleteFrom('Unavailable track', gone);
		await deleteFrom('Loading', loading);
		expect(edits).toEqual([
			{ type: 'remove', items: ['k.2'] },
			{ type: 'remove', items: ['k.1'] }
		]);
	});

	it('keeps the arrows, Space and Alt moves working through rows that cannot play', async () => {
		fake.tracks.delete('t1');
		setUpNext([known(0), known(1), known(2)]);
		mount();
		/** The title button of `Song n`. */
		const title = (n: number) => list().getByRole('button', { name: `Song ${n}`, exact: true });
		await expect.element(title(2)).toBeVisible();
		title(0).element().focus();
		await userEvent.keyboard('{ArrowDown}{ArrowDown}');
		expect(document.activeElement).toBe(title(2).element());
		await userEvent.keyboard('{ArrowUp}');
		expect(document.activeElement?.textContent?.trim()).toBe('Unavailable track');
		// Space selects the row that cannot play, and a click on it does not play anything.
		await userEvent.keyboard(' ');
		await expect.element(row('k.1')).toHaveClass('selected');
		const jump = vi.spyOn(fake.player, 'jump');
		(document.activeElement as HTMLElement).click();
		expect(jump).not.toHaveBeenCalled();
	});

	it('outlines a selected row in forced colours, where its wash is dropped', async () => {
		await cdp().send('Emulation.setEmulatedMedia', {
			features: [{ name: 'forced-colors', value: 'active' }]
		});
		onTestFinished(
			async () => void (await cdp().send('Emulation.setEmulatedMedia', { features: [] }))
		);
		setUpNext([known(0), known(1)]);
		mount();
		const title = list().getByRole('button', { name: 'Song 1', exact: true });
		await expect.element(title).toBeVisible();
		title.element().focus();
		await userEvent.keyboard(' ');
		await expect.element(row('k.1')).toHaveClass('selected');
		const outline = (item: string) => getComputedStyle(row(item).element()).outlineStyle;
		expect([outline('k.1'), outline('k.0')]).toEqual(['solid', 'none']);
	});

	it('moves and removes every selected row together', async () => {
		const edits: SentEdit[] = [];
		fake.queue.edit = (e) => {
			edits.push(e);
			fake.queue.revision++;
		};
		setUpNext([known(0), known(1), known(2)]);
		mount();
		/** The title button of `Song n`. */
		const title = (n: number) => list().getByRole('button', { name: `Song ${n}`, exact: true });
		await expect.element(title(2)).toBeVisible();
		title(2).element().focus();
		await userEvent.keyboard(' ');
		title(1).element().focus();
		await userEvent.keyboard(' ');
		await expect.element(row('k.1')).toHaveClass('selected');
		await expect.element(row('k.2')).toHaveClass('selected');
		await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}');
		await expect
			.poll(() => edits.at(-1))
			.toEqual({
				type: 'move',
				items: expect.arrayContaining(['k.1', 'k.2']),
				before: { type: 'before', item: 'k.0' }
			});
		await deleteFrom('Song 1', list());
		expect(edits.at(-1)).toEqual({ type: 'remove', items: expect.arrayContaining(['k.1', 'k.2']) });
		expect((edits.at(-1) as { items: string[] }).items).toHaveLength(2);
		// The selection went with them: a later removal is of its own row only.
		await expect.element(row('k.2')).not.toHaveClass('selected');
		await deleteFrom('Song 0', list());
		expect(edits.at(-1)).toEqual({ type: 'remove', items: ['k.0'] });
	});

	it('removes the rows clicked beside their titles with Delete, as the mouse reaches them', async () => {
		const edits: SentEdit[] = [];
		fake.queue.edit = (e) => {
			edits.push(e);
			fake.queue.revision++;
		};
		setUpNext([known(0), known(1), known(2)]);
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		await row('k.0').getByText('Aurora Lane').click();
		await userEvent.keyboard('{Delete}');
		expect(edits.at(-1)).toEqual({ type: 'remove', items: ['k.0'] });

		await row('k.1').getByText('Aurora Lane').click();
		await row('k.2')
			.getByText('Aurora Lane')
			.click({ modifiers: ['Control'] });
		await userEvent.keyboard('{Delete}');
		const last = edits.at(-1) as { items: string[] };
		expect(last.items.toSorted()).toEqual(['k.1', 'k.2']);
	});

	it('selects only the row clicked beside its title, adding to the selection with Shift', async () => {
		const edits: SentEdit[] = [];
		fake.queue.edit = (e) => {
			edits.push(e);
			fake.queue.revision++;
		};
		setUpNext([known(0), known(1), known(2)], 1);
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		await row('k.0').getByText('Aurora Lane').click();
		await row('k.2').getByText('Aurora Lane').click();
		await expect.element(row('k.0')).not.toHaveClass('selected');
		await userEvent.keyboard('{Delete}');
		expect(edits.at(-1)).toEqual({ type: 'remove', items: ['k.2'] });

		await row('k.0').getByText('Aurora Lane').click();
		await row('k.1')
			.getByText('Aurora Lane')
			.click({ modifiers: ['Shift'] });
		await userEvent.keyboard('{Delete}');
		expect((edits.at(-1) as { items: string[] }).items.toSorted()).toEqual(['k.0', 'k.1']);
	});

	it('ends a press let go of outside the list, so hovering later drags nothing', async () => {
		setUpNext([known(0), known(1), known(2)]);
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		const thumb = row('k.0').element().querySelector('.thumb')!;
		const box = thumb.getBoundingClientRect();
		const at = (clientY: number, buttons: number) =>
			({
				clientX: box.x + 4,
				clientY,
				pointerId: 1,
				pointerType: 'mouse',
				button: 0,
				buttons,
				bubbles: true
			}) as const;
		thumb.dispatchEvent(new PointerEvent('pointerdown', at(box.y + 4, 1)));
		document.body.dispatchEvent(new PointerEvent('pointerup', at(box.y + 4, 0)));
		document
			.querySelector('.scroll')!
			.dispatchEvent(new PointerEvent('pointermove', at(box.y + 64, 0)));
		pressRow('k.1');
		await expect.element(row('k.1')).toHaveClass('selected');
		expect(document.querySelector('.ghost')).toBeNull();
	});

	it('drops a started drag when the browser cancels the pointer, and sends no edit', async () => {
		const edits: SentEdit[] = [];
		fake.queue.edit = (e) => edits.push(e);
		setUpNext([known(0), known(1), known(2)]);
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		await dragThenCancel('k.0', 'mouse', '.thumb');
		await expect.poll(() => document.querySelector('.ghost')).toBeNull();
		expect(document.querySelector('.dragged, .dragging')).toBeNull();
		expect(edits).toEqual([]);
	});

	it('selects with Ctrl-click on the title and with a click beside it', async () => {
		setUpNext([known(0), known(1)]);
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 1', exact: true })).toBeVisible();
		await list()
			.getByRole('button', { name: 'Song 0', exact: true })
			.click({ modifiers: ['Control'] });
		await expect.element(row('k.0')).toHaveClass('selected');
		await row('k.1').getByText('Aurora Lane').click();
		await expect.element(row('k.1')).toHaveClass('selected');
		await row('k.1').getByText('Aurora Lane').click();
		await expect.element(row('k.1')).not.toHaveClass('selected');
	});

	it('shows a track the lookup does not give, or that is missing, as unavailable', async () => {
		fake.tracks.delete('t1');
		fake.tracks.set('t2', { ...summary('t2', 'Song 2'), availability: 'missing' });
		setUpNext([known(0), known(1), known(2)]);
		mount();
		await expect.poll(() => document.querySelector('[data-item="k.2"]')).not.toBeNull();
		await expect.element(row('k.0')).toHaveAttribute('data-state', 'ready');
		await expect.element(row('k.1')).toHaveAttribute('data-state', 'unavailable');
		await expect.element(row('k.2')).toHaveAttribute('data-state', 'unavailable');
	});

	it('looks again for the tracks a failed lookup left out once the connection returns', async () => {
		fake.failing = true;
		setUpNext([known(0), known(1)]);
		mount();
		await expect.poll(() => document.querySelector('[data-item="k.1"]')).not.toBeNull();
		await expect.element(row('k.0')).toHaveAttribute('data-state', 'loading');

		fake.failing = false;
		realtime.connected = true;
		await expect.element(row('k.0')).toHaveAttribute('data-state', 'ready');
		await expect.element(row('k.1')).toHaveAttribute('data-state', 'ready');
	});

	it('sends nothing for a move past either end', async () => {
		const edits: SentEdit[] = [];
		fake.queue.edit = (e) => {
			edits.push(e);
			fake.queue.revision++;
		};
		setUpNext([known(0), known(1)]);
		mount();
		const last = list().getByRole('button', { name: 'Song 1', exact: true });
		await expect.element(last).toBeVisible();
		last.element().focus();
		await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}');
		await new Promise((r) => setTimeout(r, 50));
		expect(edits).toEqual([]);
	});

	it('moves one place per press when pressed faster than the list updates', async () => {
		const edits: SentEdit[] = [];
		fake.queue.edit = (e) => {
			edits.push(e);
			if (e.type === 'remove') {
				fake.upNext = fake.upNext.filter((r) => !e.items.includes(r.item));
				fake.queue.counts = { ...fake.queue.counts, upNext: fake.upNext.length };
			}
			if (e.type === 'move' && e.before.type === 'before') {
				const moved = fake.upNext.filter((r) => e.items.includes(r.item));
				const rest = fake.upNext.filter((r) => !e.items.includes(r.item));
				const at = rest.findIndex((r) => r.item === (e.before as { item: string }).item);
				fake.upNext = [...rest.slice(0, at), ...moved, ...rest.slice(at)];
			}
			fake.queue.revision++;
		};
		setUpNext([known(0), known(1), known(2), known(3)]);
		mount();
		const first = list().getByRole('button', { name: 'Song 0', exact: true });
		await expect.element(first).toBeVisible();
		first.element().focus();
		/** Presses Alt+ArrowDown on Song 0's title. */
		const press = () =>
			first
				.element()
				.dispatchEvent(
					new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true })
				);
		// Both presses in one tick, before the list can have caught up with the first.
		press();
		press();
		await expect.poll(() => edits.length).toBe(2);
		// Song 0 went before Song 2, then, with the list caught up, before Song 3.
		expect(edits[1]).toMatchObject({ items: ['k.0'], before: { type: 'before', item: 'k.3' } });
	});

	it('puts focus on the next row after Delete removes the focused one', async () => {
		const edits: SentEdit[] = [];
		fake.queue.edit = (e) => {
			edits.push(e);
			if (e.type === 'remove') {
				fake.upNext = fake.upNext.filter((r) => !e.items.includes(r.item));
				fake.queue.counts = { ...fake.queue.counts, upNext: fake.upNext.length };
			}
			fake.queue.revision++;
		};
		setUpNext([known(0), known(1), known(2)]);
		mount();
		/** The title button of `Song n`. */
		const title = (n: number) => list().getByRole('button', { name: `Song ${n}`, exact: true });
		await expect.element(title(2)).toBeVisible();
		title(1).element().focus();
		await userEvent.keyboard('{Delete}');
		await expect.poll(() => document.activeElement).toBe(title(2).element());
		// With no row after it, the one before.
		await userEvent.keyboard('{Delete}');
		await expect.poll(() => document.activeElement).toBe(title(0).element());
	});

	it('does not let a lookup that lands late drop the rows now in view', async () => {
		fake.tracks = new Map(
			Array.from({ length: 1300 }, (_, n) => [`t${n}`, summary(`t${n}`, `Song ${n}`)])
		);
		setUpNext(Array.from({ length: 1300 }, (_, n) => known(n)));
		const box = document.createElement('style');
		box.textContent = '.scroll { height: 400px; flex: none; }';
		document.head.append(box);
		onTestFinished(() => {
			box.remove();
			fake.gate = null;
		});
		mount();
		const scroller = document.querySelector('.scroll') as HTMLElement;
		await expect.element(list().getByRole('button', { name: 'Song 0', exact: true })).toBeVisible();
		/** Waits for the list to read and draw what it has been given. */
		const settle = () => new Promise((r) => setTimeout(r, 50));
		for (let row = 18; row < 980; row += 18) {
			scroller.scrollTop = row * 56;
			await settle();
		}
		// A lookup for one view is held while the user scrolls on to another, whose lookup lands
		// first and takes the cache past its limit; then the held one lands.
		let release!: () => void;
		fake.gate = new Promise((r) => (release = r));
		scroller.scrollTop = 1010 * 56;
		await settle();
		fake.gate = null;
		scroller.scrollTop = 1150 * 56;
		await expect
			.poll(() => document.querySelectorAll('[data-state="ready"]').length)
			.toBeGreaterThan(5);
		release();
		await settle();
		await settle();
		expect(document.querySelectorAll('[data-state="loading"]')).toHaveLength(0);
		expect(document.querySelectorAll('[data-state="ready"]').length).toBeGreaterThan(5);
	}, 30_000);

	it('keeps the tracks in view when a long scroll has filled the cache', async () => {
		fake.tracks = new Map(
			Array.from({ length: 1200 }, (_, n) => [`t${n}`, summary(`t${n}`, `Song ${n}`)])
		);
		setUpNext(Array.from({ length: 1200 }, (_, n) => known(n)));
		// A box 400px tall, as the panel gives, so only the rows in view are drawn.
		const box = document.createElement('style');
		box.textContent = '.scroll { height: 400px; flex: none; }';
		document.head.append(box);
		onTestFinished(() => box.remove());
		mount();
		const scroller = document.querySelector('.scroll') as HTMLElement;
		await expect.element(list().getByRole('button', { name: 'Song 0', exact: true })).toBeVisible();
		/** Waits for the list to read and draw what it has been given. */
		const settle = () => new Promise((r) => setTimeout(r, 50));
		// Scrolling on in jumps fills the cache with about a thousand tracks.
		for (let row = 18; row < 940; row += 18) {
			scroller.scrollTop = row * 56;
			await settle();
		}
		// Then a row at a time, as the cache passes its limit: the rows in view keep their tracks.
		for (let k = 0; k < 120; k++) {
			scroller.scrollTop += 56;
			await settle();
			expect(document.querySelectorAll('[data-state="loading"]'), `after ${k} rows`).toHaveLength(
				0
			);
		}
		expect(document.querySelectorAll('[data-state="ready"]').length).toBeGreaterThan(5);
	}, 30_000);

	it('says so when there is no queue', async () => {
		fake.queue.queueId = null;
		mount();
		await expect.element(page.getByText('Play something to start a queue.')).toBeVisible();
	});
});

/**
 * Mounts Up Next in a panel 360px wide at the window's right, under an 80px header, as the shell
 * places the queue; gives the panel.
 */
function mountInPanel() {
	const panel = document.createElement('aside');
	panel.style.cssText =
		'position: fixed; top: 0; right: 0; width: 360px; height: 600px; display: flex; flex-direction: column';
	const header = document.createElement('header');
	header.style.height = '80px';
	panel.append(header);
	document.body.append(panel);
	onTestFinished(() => panel.remove());
	render(QueueList, { target: panel, props: { tab: 'upNext' } });
	return panel;
}

/** A point beside the panel, over the page. */
const beside = (panel: Element) => ({ x: panel.getBoundingClientRect().left / 2, y: 200 });
/** A point in the list, `gap` rows down it. */
const inList = (gap: number) => {
	const box = document.querySelector('.scroll')!.getBoundingClientRect();
	return { x: box.left + 40, y: box.top + gapTop(gap) };
};
/** The ghost that follows a drag. */
const ghost = () => document.querySelector('.ghost');

/**
 * Presses `item`'s row by its `part` with a `pointerType` pointer and drags it through `points`,
 * the drag starting at the first; gives a function that ends it at the last with `end`.
 */
function dragThrough(
	item: string,
	points: { x: number; y: number }[],
	pointerType = 'mouse',
	part = '.thumb'
) {
	const body = document.querySelector(`[data-item="${item}"] ${part}`)!;
	const scroller = document.querySelector('.scroll')!;
	const box = body.getBoundingClientRect();
	const at = ({ x, y }: { x: number; y: number }) =>
		({ clientX: x, clientY: y, pointerId: 1, pointerType, button: 0, bubbles: true }) as const;
	body.dispatchEvent(new PointerEvent('pointerdown', at({ x: box.x + 4, y: box.y + 4 })));
	for (const point of points) scroller.dispatchEvent(new PointerEvent('pointermove', at(point)));
	return (end: 'pointerup' | 'pointercancel' = 'pointerup') =>
		scroller.dispatchEvent(new PointerEvent(end, at(points.at(-1)!)));
}

describe('QueueList dragging out', () => {
	let edits: SentEdit[];
	beforeEach(() => {
		edits = [];
		fake.queue.edit = (e) => {
			edits.push(e);
			fake.queue.revision++;
		};
		setUpNext([known(0), known(1), known(2)]);
	});

	it('dragging a song out removes it, the ghost saying so while it is outside', async () => {
		const panel = mountInPanel();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		const release = dragThrough('k.1', [inList(3), beside(panel)]);
		await expect.poll(() => ghost()?.textContent?.trim()).toBe('Remove from queue');
		expect(ghost()).toHaveClass('out');
		expect(document.querySelector('.drop')).toBeNull();
		release();
		await expect.poll(() => edits).toEqual([{ type: 'remove', items: ['k.1'] }]);
		await expect.element(page.getByRole('status')).toHaveTextContent('1 song removed');
		expect(ghost()).toBeNull();
	});

	it('draws the ghost beside the pointer, over a bar the panel’s own stacking context sits under', async () => {
		const panel = mountInPanel();
		panel.style.zIndex = '6';
		const bar = document.createElement('div');
		bar.style.cssText = 'position: fixed; inset: auto 0 0 0; height: 200px; z-index: 12';
		document.body.append(bar);
		onTestFinished(() => bar.remove());
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		const release = dragThrough('k.1', [inList(3), { x: 100, y: window.innerHeight - 50 }]);
		await expect.poll(() => ghost()).not.toBeNull();
		const drawn = ghost() as HTMLElement;
		const box = drawn.getBoundingClientRect();
		expect([box.left, box.top]).toEqual([100 + 14, window.innerHeight - 50 + 14]);
		drawn.style.pointerEvents = 'auto';
		expect(document.elementFromPoint(box.left + 2, box.top + 2)).toBe(drawn);
		release();
		await expect.poll(() => ghost()).toBeNull();
	});

	it('moves a song brought back inside, the ghost saying so again', async () => {
		const panel = mountInPanel();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		const release = dragThrough('k.0', [inList(2), beside(panel), inList(4)]);
		await expect.poll(() => ghost()?.textContent?.trim()).toBe('1 song');
		expect(ghost()).not.toHaveClass('out');
		expect(document.querySelector('.drop')).not.toBeNull();
		release();
		await expect
			.poll(() => edits)
			.toEqual([{ type: 'move', items: ['k.0'], before: { type: 'contextEnd' } }]);
	});

	it('takes the panel’s header for inside, not a place to remove', async () => {
		const panel = mountInPanel();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		const top = panel.getBoundingClientRect();
		dragThrough('k.2', [inList(2), { x: top.left + 40, y: top.top + 20 }])();
		await expect.poll(() => edits.map((e) => e.type)).toEqual(['move']);
	});

	it('keeps scrolling below the panel, and removes nothing let go there', async () => {
		setUpNext(
			Array.from({ length: 30 }, (_, n) => known(n % 4)).map((r, n) => ({ ...r, item: `k.${n}` }))
		);
		const panel = mountInPanel();
		await expect
			.element(list().getByRole('button', { name: 'Song 1', exact: true }).first())
			.toBeVisible();
		const box = panel.getBoundingClientRect();
		const release = dragThrough('k.1', [inList(3), { x: box.left + 40, y: box.bottom + 30 }]);
		await expect.poll(() => document.querySelector('.scroll')!.scrollTop).toBeGreaterThan(0);
		expect(ghost()?.textContent?.trim()).not.toBe('Remove from queue');
		release();
		await expect.poll(() => edits.map((e) => e.type)).toEqual(['move']);
	});

	it('removes a dragged selection let go outside in one edit', async () => {
		const panel = mountInPanel();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		for (const n of [0, 2]) {
			list()
				.getByRole('button', { name: `Song ${n}`, exact: true })
				.element()
				.focus();
			await userEvent.keyboard(' ');
		}
		dragThrough('k.2', [inList(2), beside(panel)])();
		await expect.poll(() => edits).toHaveLength(1);
		expect(edits[0]).toEqual({ type: 'remove', items: expect.arrayContaining(['k.0', 'k.2']) });
		expect((edits[0] as { items: string[] }).items).toHaveLength(2);
	});

	it('removes the rows the drag started with, though the song changes before it is let go', async () => {
		const panel = mountInPanel();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		for (const n of [1, 2]) {
			list()
				.getByRole('button', { name: `Song ${n}`, exact: true })
				.element()
				.focus();
			await userEvent.keyboard(' ');
		}
		const release = dragThrough('k.2', [inList(2), beside(panel)]);
		await expect.poll(() => ghost()?.textContent?.trim()).toBe('Remove from queue');
		queue.current = 'k.1';
		await tick();
		release();
		await expect.poll(() => edits).toHaveLength(1);
		expect(edits[0]).toEqual({ type: 'remove', items: expect.arrayContaining(['k.1', 'k.2']) });
		expect((edits[0] as { items: string[] }).items).toHaveLength(2);
	});

	it.each([
		{
			how: 'Escape',
			end: async (release: ReturnType<typeof dragThrough>) => {
				await userEvent.keyboard('{Escape}');
				release();
			}
		},
		{
			how: 'the browser cancelling the pointer',
			end: async (release: ReturnType<typeof dragThrough>) => {
				release('pointercancel');
				release();
			}
		},
		{
			how: 'the window losing focus',
			end: async (release: ReturnType<typeof dragThrough>) => {
				window.dispatchEvent(new FocusEvent('blur'));
				release();
			}
		}
	])('removes nothing when a drag outside ends by $how', async ({ end }) => {
		const panel = mountInPanel();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		const release = dragThrough('k.1', [inList(3), beside(panel)]);
		await expect.poll(() => ghost()?.textContent?.trim()).toBe('Remove from queue');
		await end(release);
		await expect.poll(ghost).toBeNull();
		await new Promise((r) => setTimeout(r, 50));
		expect(edits).toEqual([]);
	});
});

describe('QueueList line', () => {
	/** The line where Queue last adds songs. */
	const line = () => list().getByRole('separator', { name: 'Queue last adds songs here' });
	/** The box of the row that draws the line. */
	const lineBox = () => line().element().closest('li')!.getBoundingClientRect();
	/** The box of item `k.<n>`'s row. */
	const itemBox = (n: number) =>
		document.querySelector(`[data-item="k.${n}"]`)!.getBoundingClientRect();
	/** The items drawn in the group named `name`, in order. */
	const inGroup = (name: string) =>
		[
			...list().getByRole('group', { name, exact: true }).element().querySelectorAll('[data-item]')
		].map((e) => e.getAttribute('data-item'));
	/** Waits for item `k.<n>`'s row to be drawn. */
	const drawn = (n: number) =>
		expect.poll(() => document.querySelector(`[data-item="k.${n}"]`)).not.toBeNull();

	beforeEach(() => {
		// A box 400px tall, as the panel gives, so a long list draws only the rows in view.
		const box = document.createElement('style');
		box.textContent = '.scroll { height: 400px; flex: none; }';
		document.head.append(box);
		return () => box.remove();
	});

	it.each([
		{ queued: 'none', manual: 0, names: ['Queued by you, 0 songs', 'Up next, 4 songs'] },
		{ queued: 'one', manual: 1, names: ['Queued by you, 1 song', 'Up next, 3 songs'] },
		{ queued: 'three', manual: 3, names: ['Queued by you, 3 songs', 'Up next, 1 song'] }
	])(
		'follows the last manual row, and leads the list when none is queued ($queued queued)',
		async ({ manual, names }) => {
			setUpNext([known(0), known(1), known(2), known(3)], manual);
			mount();
			await drawn(3);
			const listTop = list().element().getBoundingClientRect().top;
			expect(lineBox().top).toBe(manual === 0 ? listTop : itemBox(manual - 1).bottom);
			expect(lineBox().bottom).toBe(itemBox(manual).top);
			const items = ['k.0', 'k.1', 'k.2', 'k.3'];
			expect(inGroup(names[0])).toEqual(items.slice(0, manual));
			expect(inGroup(names[1])).toEqual(items.slice(manual));
			// Each group counts its own rows.
			const place = (n: number) =>
				['aria-posinset', 'aria-setsize'].map((a) => row(`k.${n}`).element().getAttribute(a));
			if (manual > 0) expect(place(0)).toEqual(['1', String(manual)]);
			expect(place(manual)).toEqual(['1', String(4 - manual)]);
		}
	);

	it('is short, its rule across the list and the Queue last icon in the padding left of it', async () => {
		setUpNext([known(0), known(1)], 1);
		mount();
		// A host with padding each side, as the queue panel has.
		const panel = document.querySelector('.scroll')!.parentElement!;
		panel.style.setProperty('--queue-gutter', '24px');
		panel.style.paddingInline = '24px';
		await drawn(1);
		const rule = line().element().getBoundingClientRect();
		const icon = line().element().querySelector('svg')!.getBoundingClientRect();
		const drawnRule = getComputedStyle(line().element(), '::after');
		expect(lineBox().height).toBe(LINE);
		expect(icon.width).toBe(16);
		// Centred in the padding, left of the rows, and shown: the scroller reaches into it.
		expect(icon.right).toBeLessThanOrEqual(lineBox().left);
		expect(icon.left).toBeGreaterThanOrEqual(panel.getBoundingClientRect().left);
		// The scroller fills the host to its edges, so its scrollbar is at the host's right edge.
		const scroller = document.querySelector('.scroll')!.getBoundingClientRect();
		expect(icon.left).toBeGreaterThanOrEqual(scroller.left);
		expect(scroller.left).toBe(panel.getBoundingClientRect().left);
		expect(scroller.right).toBe(panel.getBoundingClientRect().right);
		expect(getComputedStyle(line().element(), '::before').content).toBe('none');
		// Something being placed makes it a full row, to hold its Add last button.
		placing.what = { label: '“Signal”', count: 1, refs: [], tracks: async () => [] };
		placing.libraryId = '11';
		await expect.poll(() => lineBox().height).toBe(ROW);
		placing.what = null;
		await expect.poll(() => lineBox().height).toBe(LINE);
		expect(drawnRule.content).toBe('""');
		expect(drawnRule.height).toBe('1px');
		expect(rule.left - lineBox().left).toBeLessThanOrEqual(8);
		expect(lineBox().right - rule.right).toBeLessThanOrEqual(8);
	});

	it('moves when the Manual Queue gains its first row, and when it empties', async () => {
		setUpNext([known(0), known(1)], 0);
		mount();
		await drawn(1);
		const listTop = list().element().getBoundingClientRect().top;
		expect(lineBox().top).toBe(listTop);

		setUpNext([known(0), known(1)], 1);
		await expect.poll(() => lineBox().top - itemBox(0).bottom).toBe(0);
		expect(lineBox().bottom).toBe(itemBox(1).top);
		expect(inGroup('Queued by you, 1 song')).toEqual(['k.0']);

		setUpNext([known(0), known(1)], 0);
		await expect.poll(() => lineBox().top).toBe(listTop);
		expect(lineBox().bottom).toBe(itemBox(0).top);
		expect(inGroup('Queued by you, 0 songs')).toEqual([]);
	});

	it('keeps focus on a row moved across it from the keyboard', async () => {
		// The queue takes a move before the context's first item out of the Manual Queue.
		fake.queue.edit = (e) => {
			if (e.type === 'move') fake.queue.counts = { ...fake.queue.counts, manual: 0 };
			fake.queue.revision++;
		};
		setUpNext([known(0), known(1), known(2)], 1);
		mount();
		const title = () => list().getByRole('button', { name: 'Song 0', exact: true });
		await expect.element(title()).toBeVisible();
		title().element().focus();
		await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}');
		await expect.poll(() => inGroup('Up next, 3 songs')).toEqual(['k.0', 'k.1', 'k.2']);
		await expect.poll(() => document.activeElement).toBe(title().element());
	});

	it.each([0, 1, 40])(
		'draws the rows edge to edge from the top to the end of a long list (%i queued)',
		async (manual) => {
			fake.tracks = new Map(
				Array.from({ length: 200 }, (_, n) => [`t${n}`, summary(`t${n}`, `Song ${n}`)])
			);
			setUpNext(
				Array.from({ length: 200 }, (_, n) => known(n)),
				manual
			);
			mount();
			await drawn(0);
			const scroller = document.querySelector('.scroll') as HTMLElement;
			/**
			 * How the rows drawn sit: the space between each and the next, whether they cover the
			 * box, and how far the last ends from the end of the scrolled content.
			 */
			const fit = () => {
				const box = scroller.getBoundingClientRect();
				const rows = [...scroller.querySelectorAll('li.row')]
					.map((e) => e.getBoundingClientRect())
					.sort((a, b) => a.top - b.top);
				const seams = new Set(rows.slice(1).map((r, k) => r.top - rows[k].bottom));
				return {
					seams: [...seams],
					covers: rows[0].top <= box.top && rows.at(-1)!.bottom >= box.bottom,
					toEnd: box.top - scroller.scrollTop + scroller.scrollHeight - rows.at(-1)!.bottom
				};
			};
			// Every row is a row's height but the line, which is short.
			expect(scroller.scrollHeight).toBe(200 * ROW + LINE);
			for (const top of [0, 37 * 56 + 20, 100 * 56 - 7]) {
				scroller.scrollTop = top;
				await expect.poll(fit).toMatchObject({ seams: [0], covers: true });
			}
			scroller.scrollTop = scroller.scrollHeight;
			await expect.poll(fit).toEqual({ seams: [0], covers: true, toEnd: 0 });
		}
	);
});

describe('QueueList adding', () => {
	/** What a mouse drags from a view: `tracks` of its own, unless it has a `recipe`. */
	const album = {
		label: '“Signal”',
		count: 2,
		refs: [],
		tracks: async () => [summary('t8', 'Eight'), summary('t9', 'Nine')],
		recipe: { type: 'album', albumId: '31', sort: 'album', order: 'asc' } as const
	};
	const two = { ...album, recipe: undefined };
	let edits: SentEdit[];

	beforeEach(() => {
		edits = [];
		// The worker answers a moment after the edit is sent, with the queue as it then is.
		fake.queue.edit = (e) => {
			edits.push(e);
			setTimeout(() => fake.queue.revision++, 0);
		};
		// Up Next: one Manual row (row 0), then the line (1) and the context's two rows.
		setUpNext([known(0), known(1), known(2)], 1);
		placing.what = null;
		carried.what = null;
	});

	/** Drops what is carried on the line before row `gap` of Up Next. */
	async function dropAt(gap: number, type = 'drop') {
		const scroller = document.querySelector('.scroll')!;
		const top = scroller.getBoundingClientRect().top;
		const event = new DragEvent(type, {
			bubbles: true,
			cancelable: true,
			clientY: top + gapTop(gap)
		});
		scroller.dispatchEvent(event);
		return event;
	}

	it('drop inserts at the anchor', async () => {
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		carried.what = two;
		carried.libraryId = '11';

		// Before the context's last row: just ahead of that item.
		await dropAt(3);
		await expect
			.poll(() => edits.at(-1))
			.toMatchObject({
				type: 'add',
				source: { libraryId: '11', tracks: ['t8', 't9'] },
				before: { type: 'before', item: 'k.2' }
			});
		expect(carried.what, 'let go of once dropped').toBeNull();

		// Above the line is the Manual Queue's end, and above all the rows its front.
		carried.what = two;
		await dropAt(1);
		await expect.poll(() => edits.at(-1)).toMatchObject({ before: { type: 'manualEnd' } });
		carried.what = two;
		await dropAt(0);
		await expect.poll(() => edits.at(-1)).toMatchObject({ before: { type: 'manualStart' } });
		// Below the last row is the context's end.
		carried.what = two;
		await dropAt(4);
		await expect.poll(() => edits.at(-1)).toMatchObject({ before: { type: 'contextEnd' } });
	});

	it('drops a collection by its recipe, and draws the line while it is over the list', async () => {
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		carried.what = album;
		carried.libraryId = '11';
		const over = await dropAt(2, 'dragover');
		expect(over.defaultPrevented, 'accepts the drag').toBe(true);
		expect(document.querySelector('.drop')).not.toBeNull();
		await dropAt(2);
		await expect
			.poll(() => edits.at(-1))
			.toEqual({
				type: 'add',
				source: {
					key: expect.any(String),
					libraryId: '11',
					recipe: { type: 'album', albumId: '31', sort: 'album', order: 'asc' }
				},
				before: { type: 'before', item: 'k.1' }
			});
		expect(document.querySelector('.drop')).toBeNull();
	});

	it('says nothing else is queued instead of the line, which a drag over it or choosing a place brings back', async () => {
		setUpNext([]);
		mount();
		const none = page.getByText('Nothing else in the queue.');
		const line = page.getByRole('separator', { name: 'Queue last adds songs here' });
		await expect.element(none).toBeVisible();
		expect(line.query()).toBeNull();

		// Dragged over from a view, the line is back to drop on; leaving takes it away again.
		carried.what = two;
		carried.libraryId = '11';
		const over = await dropAt(0, 'dragover');
		expect(over.defaultPrevented, 'accepts the drag').toBe(true);
		await expect.element(line).toBeVisible();
		await expect.element(none).not.toBeInTheDocument();
		document
			.querySelector('.scroll')!
			.dispatchEvent(new DragEvent('dragleave', { bubbles: true, relatedTarget: null }));
		await expect.element(none).toBeVisible();

		await dropAt(0, 'dragover');
		await dropAt(0);
		await expect
			.poll(() => edits.at(-1))
			.toMatchObject({ type: 'add', before: { type: 'manualEnd' } });

		// Choosing a place by keyboard or touch offers the line's Add last.
		placing.what = two;
		placing.libraryId = '11';
		await expect
			.element(list().getByRole('button', { name: 'Add “Signal” last in Queued by you' }))
			.toBeVisible();
	});

	it('takes nothing dropped on History, or that is not carried from a view', async () => {
		mount('history');
		const dragover = await dropAt(1, 'dragover');
		carried.what = two;
		await dropAt(1);
		expect(dragover.defaultPrevented).toBe(false);
		expect(edits).toEqual([]);
	});

	it('adds at a point chosen with the keyboard, before a row or at either end', async () => {
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		placing.what = two;
		placing.libraryId = '11';
		const group = page.getByRole('group', { name: 'Choose where to add' });
		await expect.element(group).toBeVisible();
		await expect.element(group.getByRole('button', { name: 'Add to the end' })).toHaveFocus();

		// Before the context's first row.
		await list()
			.getByRole('button', { name: /^Add .* before Song 1$/ })
			.click();
		await expect
			.poll(() => edits.at(-1))
			.toMatchObject({
				type: 'add',
				source: { tracks: ['t8', 't9'] },
				before: { type: 'before', item: 'k.1' }
			});
		await expect.element(group).not.toBeInTheDocument();
		expect(placing.what).toBeNull();

		// At the end of the Manual Queue, by the line.
		placing.what = two;
		await list()
			.getByRole('button', { name: /last in Queued by you$/ })
			.click();
		await expect.poll(() => edits.at(-1)).toMatchObject({ before: { type: 'manualEnd' } });
		// At the front of it, from the bar.
		placing.what = two;
		await group.getByRole('button', { name: /first in Queued by you$/ }).click();
		await expect.poll(() => edits.at(-1)).toMatchObject({ before: { type: 'manualStart' } });
		// And at the end of Up Next.
		placing.what = two;
		await page.getByRole('button', { name: 'Add to the end' }).click();
		await expect.poll(() => edits.at(-1)).toMatchObject({ before: { type: 'contextEnd' } });
	});

	it('adds before a row when its title is pressed while choosing, and never jumps', async () => {
		const jumps: string[] = [];
		fake.player.jump = (item) => void jumps.push(item);
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		placing.what = two;
		await list().getByRole('button', { name: 'Song 2', exact: true }).click();
		await expect
			.poll(() => edits.at(-1))
			.toMatchObject({ type: 'add', before: { type: 'before', item: 'k.2' } });
		expect(jumps).toEqual([]);
	});

	it('gives up choosing a place with Escape or Cancel, adding nothing', async () => {
		mount();
		placing.what = two;
		await expect.element(page.getByRole('group', { name: 'Choose where to add' })).toBeVisible();
		await userEvent.keyboard('{Escape}');
		expect(placing.what).toBeNull();
		placing.what = two;
		await page.getByRole('button', { name: 'Cancel' }).click();
		expect(placing.what).toBeNull();
		expect(edits).toEqual([]);
	});
});

describe('QueueList History', () => {
	/** Records the edits sent, as the queue applies them: the rows are read again after each. */
	function record() {
		const edits: SentEdit[] = [];
		fake.queue.edit = (e) => {
			edits.push(e);
			fake.queue.revision++;
		};
		return edits;
	}

	it('lists plays newest first, and rewinds to the one clicked', async () => {
		const rewind = vi.spyOn(fake.player, 'rewind');
		setHistory([played(7, 2), played(5, 1), played(4, 0)]);
		mount('history');
		const titles = () =>
			[...document.querySelectorAll('[data-item] .title')].map((e) => e.textContent?.trim());
		await expect.poll(titles).toEqual(['Song 2', 'Song 1', 'Song 0']);
		await historyList().getByRole('button', { name: 'Song 1', exact: true }).click();
		expect(rewind).toHaveBeenCalledWith({ play: 5, item: 'k.1' });
		// Enter on a title does the same, from the keyboard.
		historyList().getByRole('button', { name: 'Song 0', exact: true }).element().focus();
		await userEvent.keyboard('{Enter}');
		expect(rewind).toHaveBeenLastCalledWith({ play: 4, item: 'k.0' });
	});

	it('keeps two plays of one item apart', async () => {
		const edits = record();
		setHistory([played(9, 0), played(3, 0)]);
		mount('history');
		await expect.element(historyList().getByRole('listitem').nth(1)).toBeVisible();
		await deleteFrom('Song 0', historyList(), 1);
		expect(edits).toEqual([{ type: 'removePlays', plays: [{ play: 3, item: 'k.0' }] }]);
	});

	it('removes a play with Delete, and the selected plays together', async () => {
		const edits = record();
		setHistory([played(7, 3), played(6, 2), played(5, 1), played(4, 0)]);
		mount('history');
		const title = (n: number) =>
			historyList().getByRole('button', { name: `Song ${n}`, exact: true });
		await expect.element(title(0)).toBeVisible();
		title(3).element().focus();
		await userEvent.keyboard('{Delete}');
		// Re-read after the edit: Song 3 is gone from the drawn rows.
		setHistory([played(6, 2), played(5, 1), played(4, 0)]);
		await expect.poll(() => document.activeElement).toBe(title(2).element());
		await userEvent.keyboard('{Delete}');
		expect(edits).toEqual([
			{ type: 'removePlays', plays: [{ play: 7, item: 'k.3' }] },
			{ type: 'removePlays', plays: [{ play: 6, item: 'k.2' }] }
		]);

		// Select two with a click beside the title and with Space, then one press removes both.
		setHistory([played(5, 1), played(4, 0)]);
		await expect.element(title(1)).toBeVisible();
		await row('5:k.1').getByText('Aurora Lane').click();
		title(0).element().focus();
		await userEvent.keyboard(' ');
		await expect.element(row('5:k.1')).toHaveClass('selected');
		await expect.element(row('4:k.0')).toHaveClass('selected');
		await userEvent.keyboard('{Delete}');
		expect(edits.at(-1)).toEqual({
			type: 'removePlays',
			plays: [
				{ play: 5, item: 'k.1' },
				{ play: 4, item: 'k.0' }
			]
		});
	});

	it('removes a play clicked beside its title with Delete', async () => {
		const edits = record();
		setHistory([played(5, 1), played(4, 0)]);
		mount('history');
		await expect
			.element(historyList().getByRole('button', { name: 'Song 1', exact: true }))
			.toBeVisible();
		await row('5:k.1').getByText('Aurora Lane').click();
		await userEvent.keyboard('{Delete}');
		expect(edits).toEqual([{ type: 'removePlays', plays: [{ play: 5, item: 'k.1' }] }]);
	});

	it('draws a play with no select, queue or remove button', async () => {
		setHistory([played(7, 2), played(5, 1)]);
		mount('history');
		await expect.element(historyList().getByRole('button', { name: 'Song 1' })).toBeVisible();
		const el = row('7:k.2').element();
		expect(el.querySelector('.pick, .grip')).toBeNull();
		expect([...el.querySelectorAll('button')].map((b) => b.className.split(' ')[0])).toEqual([
			'title'
		]);
	});

	it('queues a played track next, under a key of its own, on a phone', async () => {
		await page.viewport(390, 800);
		const edits = record();
		setHistory([played(7, 2), played(5, 1)]);
		mount('history');
		const title = (n: number) =>
			historyList().getByRole('button', { name: `Song ${n}`, exact: true });
		await expect.element(title(2)).toBeVisible();
		await expect.element(title(1)).toBeVisible();
		title(1).element().focus();
		await page.getByRole('button', { name: 'Queue Song 1 next' }).click();
		// The edit is applied: the played song leaves History, and focus stays in the list.
		setHistory([played(7, 2)]);
		await expect.poll(() => document.activeElement).toBe(title(2).element());
		expect(edits).toEqual([
			{
				type: 'requeue',
				play: { play: 5, item: 'k.1' },
				key: expect.stringMatching(/^[0-9a-f-]{36}$/)
			}
		]);
	});

	it('draws plays that are unknown or unavailable without a track, and does not rewind to them', async () => {
		const rewind = vi.spyOn(fake.player, 'rewind');
		const edits = record();
		fake.tracks.delete('t2');
		setHistory([
			played(9, 0),
			{ item: 'k.1', libraryId: '11', status: 'unknown', track: null, play: 8 },
			{ item: 'k.2', libraryId: '11', status: 'unavailable', track: null, play: 7 }
		]);
		mount('history');
		await expect.poll(() => document.querySelector('[data-item="7:k.2"]')).not.toBeNull();
		await expect.element(row('9:k.0')).toHaveAttribute('data-state', 'ready');
		await expect.element(row('8:k.1')).toHaveAttribute('data-state', 'loading');
		const gone = row('7:k.2');
		await expect.element(gone).toHaveAttribute('data-state', 'unavailable');
		await expect.element(gone).toHaveTextContent('Unavailable');
		const title = gone.getByRole('button', { name: 'Unavailable track', exact: true });
		await expect.element(title).toHaveAttribute('aria-disabled', 'true');
		(title.element() as HTMLElement).click();
		expect(rewind).not.toHaveBeenCalled();
		// It can be removed.
		await deleteFrom('Unavailable track', gone);
		expect(edits).toEqual([{ type: 'removePlays', plays: [{ play: 7, item: 'k.2' }] }]);
	});

	it('says so when nothing has played', async () => {
		setHistory([]);
		mount('history');
		await expect.element(page.getByText('Nothing has played yet.')).toBeVisible();
	});

	it('puts focus on the History tab when removing the last play leaves no row', async () => {
		fake.queue.edit = (e) => {
			if (e.type === 'removePlays') setHistory([]);
		};
		// The panel's tab, which the list does not draw.
		const tab = document.createElement('button');
		tab.id = 'queue-tab-history';
		document.body.append(tab);
		onTestFinished(() => tab.remove());
		setHistory([played(3, 0)]);
		mount('history');
		await expect.element(historyList().getByRole('button', { name: 'Song 0' })).toBeVisible();
		await deleteFrom('Song 0', historyList());

		await expect.poll(() => document.activeElement).toBe(tab);
		await expect.element(page.getByText('Nothing has played yet.')).toBeVisible();
	});
});

describe.each([
	{ device: 'on a phone', width: 390, touch: false, removesOutside: false },
	{ device: 'by touch on a larger window', width: 1280, touch: true, removesOutside: true }
])('QueueList $device', ({ width, touch, removesOutside }) => {
	beforeEach(async () => {
		await page.viewport(width, 800);
		emulateTouch(touch);
	});
	afterEach(() => emulateTouch(false));

	it('moves a row by its grip at its end, selects with a press on it, and has no Remove button', async () => {
		const edits: SentEdit[] = [];
		fake.queue.edit = (e) => {
			edits.push(e);
			fake.queue.revision++;
		};
		setUpNext([known(0), known(1)]);
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 1', exact: true })).toBeVisible();
		// Dragged by its grip to the gap above the first row, the line being row 0.
		pressRow('k.1', 1, 'touch', '.grip');
		await expect
			.poll(() => edits.at(-1))
			.toEqual({ type: 'move', items: ['k.1'], before: { type: 'before', item: 'k.0' } });
		pressRow('k.1', undefined, 'touch', '.grip');
		await expect.element(row('k.1')).toHaveClass('selected');
		// A press on the row beside the grip does nothing.
		pressRow('k.0');
		await expect.element(row('k.0')).not.toHaveClass('selected');
		// The grip is the row's last cell, at its right; a swipe left or the menu removes it.
		const cells = row('k.0').element().querySelector('.cells')!;
		expect(cells.lastElementChild?.classList.contains('grip')).toBe(true);
		expect(
			cells.querySelector('.grip')!.getBoundingClientRect().right -
				cells.getBoundingClientRect().right
		).toBeGreaterThan(-8);
		expect(page.getByRole('button', { name: 'Remove Song 0' }).query()).toBeNull();
	});

	it(`${removesOutside ? 'removes' : 'keeps'} a row dragged by its grip out of the panel`, async () => {
		const edits: SentEdit[] = [];
		fake.queue.edit = (e) => edits.push(e);
		setUpNext([known(0), known(1)]);
		const panel = mountInPanel();
		await expect.element(list().getByRole('button', { name: 'Song 1', exact: true })).toBeVisible();
		dragThrough('k.1', [inList(1), beside(panel)], 'touch', '.grip')();
		await expect.poll(ghost).toBeNull();
		await new Promise((r) => setTimeout(r, 50));
		expect(edits.filter((e) => e.type === 'remove')).toEqual(
			removesOutside ? [{ type: 'remove', items: ['k.1'] }] : []
		);
	});

	it('drops a started grip drag when the browser cancels the pointer, and sends no edit', async () => {
		const edits: SentEdit[] = [];
		fake.queue.edit = (e) => edits.push(e);
		setUpNext([known(0), known(1), known(2)]);
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		await dragThenCancel('k.0', 'touch', '.grip');
		await expect.poll(() => document.querySelector('.ghost')).toBeNull();
		expect(document.querySelector('.dragged, .dragging')).toBeNull();
		expect(edits).toEqual([]);
	});

	it('offers a play to select, queue next or remove', async () => {
		const sent: SentEdit[] = [];
		fake.queue.edit = (e) => sent.push(e);
		setHistory([
			played(7, 1),
			{ item: 'k.2', libraryId: '11', status: 'unavailable', track: null, play: 6 }
		]);
		mount('history');
		await page.getByRole('button', { name: 'Select Song 1' }).click();
		await expect.element(row('7:k.1')).toHaveClass('selected');
		await expect.element(page.getByRole('button', { name: 'Queue Song 1 next' })).toBeEnabled();
		await expect.element(page.getByRole('button', { name: 'Remove Song 1' })).toBeEnabled();
		await page.getByRole('button', { name: 'Remove Song 1' }).click();
		expect(sent).toEqual([{ type: 'removePlays', plays: [{ play: 7, item: 'k.1' }] }]);
		const gone = row('6:k.2');
		await expect.element(gone.getByRole('button', { name: /Queue .* next/ })).toBeDisabled();
		await expect
			.element(gone.getByRole('button', { name: 'Remove unavailable track' }))
			.toBeEnabled();
	});
});

describe('QueueList on a device', () => {
	/** What the device says of a track it holds whole, and of one it holds none of. */
	const held = (id: string): DownloadStatus => ({
		id,
		pinned: false,
		total: 1,
		wanted: 1,
		done: 1,
		active: 0,
		unplayable: 0
	});
	const lacking = (id: string): DownloadStatus => ({ ...held(id), wanted: 0, done: 0 });
	/** A known row of item `k.<id>` whose track is `id`. */
	const of = (id: string): QueueRow => ({
		item: `k.${id}`,
		libraryId: '11',
		status: 'known',
		track: id
	});
	/** Tracks `ids` in Up Next, the device saying `states` of them, all drawn. */
	async function shows(states: Record<string, DownloadStatus>, lost: string[] = []) {
		Object.assign(said, states);
		for (const id of Object.keys(states)) {
			const availability = lost.includes(id) ? 'missing' : 'available';
			fake.tracks.set(id, { ...summary(id, `Song ${id}`), availability });
		}
		setUpNext(Object.keys(states).map(of));
		mount();
		await expect
			.poll(() => document.querySelector(`[data-item="k.${Object.keys(states).at(-1)}"]`))
			.not.toBeNull();
	}
	/** The state and words of the row of track `id`, read afresh as they change. */
	const at = (id: string) => document.querySelector(`[data-item="k.${id}"]`);
	const state = (id: string) => at(id)?.getAttribute('data-state');
	const words = (id: string) => at(id)?.textContent ?? '';

	beforeEach(() => {
		connectivity.setWorkOffline(true);
		return () => {
			connectivity.setWorkOffline(false);
			connectivity.reach();
			for (const id of Object.keys(said)) delete said[id];
		};
	});

	it('says offline that a track is not on this device, and that one the server lost is no longer in the library, and plays neither', async () => {
		await shows({ h1: held('h1'), n1: lacking('n1'), g1: lacking('g1') }, ['g1']);
		await expect.poll(() => state('n1')).toBe('absent');
		await expect.poll(() => state('g1')).toBe('unavailable');
		await expect.poll(() => state('h1')).toBe('ready');
		await expect.poll(() => words('n1')).toContain('Not on this device');
		await expect.poll(() => words('g1')).toContain('No longer in the library');
		await expect.poll(() => words('h1')).not.toMatch(/Not on this device|No longer/);

		const jump = vi.spyOn(fake.player, 'jump');
		// aria-disabled buttons cannot be clicked as a user would; the handler is still called.
		(page.getByRole('button', { name: 'Song n1', exact: true }).element() as HTMLElement).click();
		(
			page.getByRole('button', { name: 'Unavailable track', exact: true }).element() as HTMLElement
		).click();
		expect(jump).not.toHaveBeenCalled();
		await page.getByRole('button', { name: 'Song h1', exact: true }).click();
		expect(jump).toHaveBeenCalledExactlyOnceWith('k.h1');
	});

	it('keeps playable a track the server lost whose file the device holds, and says so', async () => {
		await shows({ g2: held('g2') }, ['g2']);
		await expect.poll(() => state('g2')).toBe('ready');
		await expect.poll(() => words('g2')).toContain('No longer in the library');
		const jump = vi.spyOn(fake.player, 'jump');
		await page.getByRole('button', { name: 'Song g2', exact: true }).click();
		expect(jump).toHaveBeenCalledExactlyOnceWith('k.g2');
	});

	it('plays an absent row again once Work offline is turned off, with no reload', async () => {
		await shows({ n3: lacking('n3') });
		await expect.poll(() => state('n3')).toBe('absent');

		connectivity.setWorkOffline(false);
		await expect.poll(() => state('n3')).toBe('ready');
		await expect.poll(() => words('n3')).not.toContain('Not on this device');
		const jump = vi.spyOn(fake.player, 'jump');
		await page.getByRole('button', { name: 'Song n3', exact: true }).click();
		expect(jump).toHaveBeenCalledExactlyOnceWith('k.n3');
	});

	it('does not say a track is not on this device while the server is unreachable and the browser is online, until the player’s third try finds it gone, and again once it answers', async () => {
		connectivity.setWorkOffline(false);
		connectivity.lose();
		connectivity.miss();
		connectivity.miss();
		await shows({ n4: lacking('n4') });
		await expect.poll(() => state('n4')).toBe('ready');
		await expect.poll(() => words('n4')).not.toContain('Not on this device');

		connectivity.miss();
		await expect.poll(() => state('n4')).toBe('absent');
		await expect.poll(() => words('n4')).toContain('Not on this device');

		connectivity.reach();
		await expect.poll(() => state('n4')).toBe('ready');
		await expect.poll(() => words('n4')).not.toContain('Not on this device');
	});

	it('calls a row it cannot read unavailable, not lost from the library, as its cause is unknown', async () => {
		Object.assign(said, { u6: lacking('u6') });
		setUpNext([{ ...of('u6'), status: 'unavailable' }]);
		mount();
		await expect.poll(() => state('u6')).toBe('unavailable');
		await expect.poll(() => words('u6')).toContain('Unavailable');
		expect(words('u6')).not.toContain('No longer in the library');
	});
});

describe('QueueList menus', () => {
	let edits: SentEdit[];
	beforeEach(() => {
		edits = [];
		fake.queue.edit = (e) => {
			edits.push(e);
			fake.queue.revision++;
		};
		render(ActionMenu);
	});

	/** The open menu's items, by name. */
	const items = async () => {
		await expect.element(page.getByRole('menu')).toBeVisible();
		return page
			.getByRole('menuitem')
			.elements()
			.map((e) => e.textContent?.trim());
	};

	/** A finger put down on `part` of `item`'s row and held past a long press, then lifted. */
	async function hold(item: string, part: string) {
		const on = document.querySelector(`[data-item="${item}"] ${part}`)!;
		const box = on.getBoundingClientRect();
		const at = {
			clientX: box.x + 4,
			clientY: box.y + 4,
			pointerId: 1,
			pointerType: 'touch',
			isPrimary: true,
			button: 0,
			bubbles: true
		};
		on.dispatchEvent(new PointerEvent('pointerdown', at));
		await new Promise((r) => setTimeout(r, 500));
		on.dispatchEvent(new PointerEvent('pointerup', at));
	}

	it('offers an Up Next row’s removal from the menu key', async () => {
		setUpNext([known(0), known(1)]);
		mount();
		const title = list().getByRole('button', { name: 'Song 1', exact: true });
		await expect.element(title).toBeVisible();
		title.element().focus();
		await userEvent.keyboard('{ContextMenu}');
		expect(await items()).toEqual(['Move to top', 'Remove from queue']);
		await page.getByRole('menuitem', { name: 'Remove from queue' }).click();
		expect(edits).toEqual([{ type: 'remove', items: ['k.1'] }]);
		await expect.element(page.getByRole('status')).toHaveTextContent('1 song removed');
	});

	it('moves an Up Next row to the top from its menu, and offers the first row no such move', async () => {
		setUpNext([known(0), known(1), known(2)]);
		mount();
		const title = (n: number) => list().getByRole('button', { name: `Song ${n}`, exact: true });
		await expect.element(title(2)).toBeVisible();
		title(0).element().focus();
		await userEvent.keyboard('{ContextMenu}');
		expect(await items()).toEqual(['Remove from queue']);
		await userEvent.keyboard('{Escape}');

		title(2).element().focus();
		await userEvent.keyboard('{ContextMenu}');
		await page.getByRole('menuitem', { name: 'Move to top' }).click();
		await expect
			.poll(() => edits)
			.toEqual([{ type: 'move', items: ['k.2'], before: { type: 'manualEnd' } }]);
		await expect.element(page.getByRole('status')).toHaveTextContent('Song moved to the top');
	});

	it('removes only its own row from a row’s menu, though the row is in a selection', async () => {
		setUpNext([known(0), known(1), known(2)]);
		mount();
		const title = (n: number) => list().getByRole('button', { name: `Song ${n}`, exact: true });
		await expect.element(title(2)).toBeVisible();
		title(1).element().focus();
		await userEvent.keyboard(' ');
		title(2).element().focus();
		await userEvent.keyboard(' ');
		await expect.element(row('k.1')).toHaveClass('selected');
		await expect.element(row('k.2')).toHaveClass('selected');

		await title(1).click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Remove from queue' }).click();
		expect(edits).toEqual([{ type: 'remove', items: ['k.1'] }]);
		await expect.element(page.getByRole('status')).toHaveTextContent('1 song removed');
		await expect.element(row('k.2')).toHaveClass('selected');
		await expect.element(row('k.1')).not.toHaveClass('selected');
	});

	it('offers a History row’s queueing next and removal on a right-click', async () => {
		setHistory([played(7, 2), played(5, 1)]);
		mount('history');
		const title = historyList().getByRole('button', { name: 'Song 1', exact: true });
		await expect.element(title).toBeVisible();
		await title.click({ button: 'right' });
		expect(await items()).toEqual(['Queue next', 'Remove from history']);
		await page.getByRole('menuitem', { name: 'Queue next' }).click();
		expect(edits).toEqual([
			{ type: 'requeue', play: { play: 5, item: 'k.1' }, key: expect.any(String) }
		]);

		await historyList()
			.getByRole('button', { name: 'Song 2', exact: true })
			.click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Remove from history' }).click();
		expect(edits.at(-1)).toEqual({ type: 'removePlays', plays: [{ play: 7, item: 'k.2' }] });
	});

	it('offers nothing for a row whose track is not known', async () => {
		setUpNext([{ item: 'k.9', libraryId: '11', status: 'unavailable', track: null }]);
		mount();
		await expect.element(list().getByRole('button', { name: 'Unavailable track' })).toBeVisible();
		const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
		row('k.9').element().dispatchEvent(menu);
		expect(menu.defaultPrevented).toBe(false);
		expect(document.querySelector('[role="menu"]')).toBeNull();
	});

	it('opens a row’s menu for a finger held on it, and selects nothing as it lifts', async () => {
		setUpNext([known(0), known(1)]);
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 1', exact: true })).toBeVisible();
		await hold('k.1', '.thumb');
		expect(await items()).toEqual(['Move to top', 'Remove from queue']);
		expect(row('k.1').element().classList).not.toContain('selected');
	});

	it('opens no menu for a finger held on a row’s grip, whose press goes on', async () => {
		emulateTouch(true);
		onTestFinished(() => emulateTouch(false));
		setUpNext([known(0), known(1)]);
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 1', exact: true })).toBeVisible();
		await hold('k.1', '.grip');
		// Let go without moving, the press selects as a press on the grip does.
		await expect.element(row('k.1')).toHaveClass('selected');
		expect(document.querySelector('[role="menu"]')).toBeNull();
	});
});

describe('QueueList swipes', () => {
	let edits: SentEdit[];
	beforeEach(async () => {
		await page.viewport(390, 800);
		edits = [];
		// Moves to the top and removals land in Up Next as the queue would make them.
		fake.queue.edit = (e) => {
			edits.push(e);
			const { manual } = fake.queue.counts;
			if (e.type === 'move') {
				const moved = fake.upNext.filter((r) => e.items.includes(r.item));
				const rest = fake.upNext.filter((r) => !e.items.includes(r.item));
				setUpNext([...moved, ...rest], manual + moved.length);
			} else if (e.type === 'remove') {
				setUpNext(
					fake.upNext.filter((r) => !e.items.includes(r.item)),
					manual
				);
			}
		};
		setUpNext([known(0), known(1), known(2)]);
	});

	/**
	 * A finger swiping `item`'s row by its artwork `by` pixels across, then lifting unless `lift`
	 * is false; gives the row's moving part.
	 */
	function swipeRow(item: string, by: number, lift = true) {
		const on = document.querySelector(`[data-item="${item}"] .thumb`)!;
		const box = on.getBoundingClientRect();
		const at = (dx: number) =>
			({
				clientX: box.x + 30 + dx,
				clientY: box.y + 4,
				pointerId: 1,
				pointerType: 'touch',
				isPrimary: true,
				button: 0,
				bubbles: true,
				cancelable: true
			}) as const;
		on.dispatchEvent(new PointerEvent('pointerdown', at(0)));
		for (const dx of [by / 4, by / 2, by])
			on.dispatchEvent(new PointerEvent('pointermove', at(dx)));
		if (lift) on.dispatchEvent(new PointerEvent('pointerup', at(by)));
		return on.closest<HTMLElement>('.front')!;
	}

	const titles = () =>
		[...document.querySelectorAll('[data-item] .title')].map((t) => t.textContent?.trim());

	it('moves a row swiped right to the top, removes one swiped left, and leaves the first where it is', async () => {
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		swipeRow('k.2', 120);
		await expect
			.poll(() => edits)
			.toEqual([{ type: 'move', items: ['k.2'], before: { type: 'manualEnd' } }]);
		await expect.poll(titles).toEqual(['Song 2', 'Song 0', 'Song 1']);
		// Focus follows the moved row, as it does from the menu.
		await expect.poll(() => document.activeElement?.textContent?.trim()).toBe('Song 2');

		// Removed alone, though it is in a selection, as its menu removes it.
		pressRow('k.0', undefined, 'touch', '.grip');
		pressRow('k.1', undefined, 'touch', '.grip');
		await expect.element(row('k.0')).toHaveClass('selected');
		swipeRow('k.0', -120);
		await expect.poll(() => edits.at(-1)).toEqual({ type: 'remove', items: ['k.0'] });
		await expect.poll(titles).toEqual(['Song 2', 'Song 1']);
		await expect.element(page.getByRole('status')).toHaveTextContent('1 song removed');
		await expect.element(row('k.1')).toHaveClass('selected');

		// The first row has nowhere higher to go, so it does not follow the finger right, as
		// another does; a short swipe does nothing either.
		const first = swipeRow('k.2', 120, false);
		await expect.poll(() => first.style.translate).toBe('');
		first.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true }));
		const other = swipeRow('k.1', 60, false);
		await expect.poll(() => other.style.translate).toBe('60px');
		// Named as its menu names it.
		expect(document.querySelector('.behind')?.textContent?.trim()).toBe('Move to top');
		expect(document.querySelector('.behind')?.classList.contains('danger')).toBe(false);
		other.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true }));
		const leftward = swipeRow('k.1', -60, false);
		await expect.poll(() => leftward.style.translate).toBe('-60px');
		expect(document.querySelector('.behind')?.textContent?.trim()).toBe('Remove from queue');
		// Taking a song away is drawn red.
		expect(document.querySelector('.behind')?.classList.contains('danger')).toBe(true);
		leftward.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true }));
		swipeRow('k.2', 120);
		swipeRow('k.1', -40);
		await new Promise((r) => setTimeout(r, 50));
		expect(edits).toHaveLength(2);
	});

	it('brings a row back from where the finger left it once the swipe is done', async () => {
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		// Nothing is behind a row until a swipe uncovers it.
		expect(document.querySelector('.behind')).toBeNull();
		const front = swipeRow('k.2', 120, false);
		await expect.poll(() => front.style.translate).toBe('120px');
		expect(document.querySelectorAll('.behind')).toHaveLength(1);
		front.querySelector('.thumb')!.dispatchEvent(
			new PointerEvent('pointerup', {
				pointerId: 1,
				pointerType: 'touch',
				isPrimary: true,
				bubbles: true,
				cancelable: true
			})
		);
		await expect.poll(() => front.style.translate).toBe('');
	});

	it.each(['light', 'dark'])(
		'reads the removing swipe\u2019s label at 4.5:1 in the %s theme, before and once armed, over the ambient layer too',
		async (theme) => {
			document.documentElement.dataset.theme = theme;
			onTestFinished(() => {
				delete document.documentElement.dataset.theme;
			});
			mount();
			await expect
				.element(list().getByRole('button', { name: 'Song 1', exact: true }))
				.toBeVisible();
			const hues = Array.from({ length: 24 }, (_, i) => i * 15);
			const grounds = [
				[resolved('--material-base')],
				[resolved('--chrome-solid')],
				...hues.map((h) => [
					resolved('--material-base'),
					ambientTint(h),
					resolved('--material-chrome')
				])
			];
			for (const [item, by, armed] of [
				['k.1', -60, false],
				['k.2', -120, true]
			] as const) {
				const front = swipeRow(item, by, false);
				const strip = () => front.parentElement!.querySelector<HTMLElement>('.behind')!;
				await expect.poll(() => strip()?.classList.contains('armed')).toBe(armed);
				const { color, backgroundColor } = getComputedStyle(strip());
				for (const ground of grounds) {
					const ratio = contrast(stacked(color), stacked(...ground, backgroundColor));
					expect(ratio, `${by}px over ${ground.length} layers`).toBeGreaterThanOrEqual(4.5);
				}
				front.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true }));
			}
		}
	);

	it('gives History rows no swipes', async () => {
		setHistory([played(7, 2), played(5, 1)]);
		mount('history');
		await expect
			.element(historyList().getByRole('button', { name: 'Song 1', exact: true }))
			.toBeVisible();
		for (const by of [120, -120]) swipeRow('5:k.1', by);
		await new Promise((r) => setTimeout(r, 50));
		expect(edits).toEqual([]);
	});

	it.each([
		{ motion: 'animates the row up to the top', reduced: false },
		{ motion: 'with reduced motion puts the row at the top at once', reduced: true }
	])('$motion', async ({ reduced }) => {
		await cdp().send('Emulation.setEmulatedMedia', {
			features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }]
		});
		onTestFinished(async () => {
			await cdp().send('Emulation.setEmulatedMedia', { features: [] });
		});
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		swipeRow('k.2', 120);
		await expect.poll(titles).toEqual(['Song 2', 'Song 0', 'Song 1']);
		if (reduced) {
			await new Promise((r) => setTimeout(r, 50));
			expect(document.getAnimations()).toEqual([]);
		} else {
			await expect.poll(() => row('k.2').element().getAnimations()).toHaveLength(1);
		}
	});

	it('drags a row by its grip without swiping it', async () => {
		mount();
		await expect.element(list().getByRole('button', { name: 'Song 2', exact: true })).toBeVisible();
		const grip = document.querySelector('[data-item="k.2"] .grip')!;
		const scroller = document.querySelector('.scroll')!;
		const box = grip.getBoundingClientRect();
		const at = (x: number, y: number) =>
			({
				clientX: x,
				clientY: y,
				pointerId: 1,
				pointerType: 'touch',
				isPrimary: true,
				button: 0,
				bubbles: true,
				cancelable: true
			}) as const;
		grip.dispatchEvent(new PointerEvent('pointerdown', at(box.x + 4, box.y + 4)));
		// Across more than down, as a swipe would go, to the gap above the first row.
		const top = scroller.getBoundingClientRect().top + gapTop(1);
		scroller.dispatchEvent(new PointerEvent('pointermove', at(box.x - 200, box.y)));
		scroller.dispatchEvent(new PointerEvent('pointermove', at(box.x - 200, top)));
		expect(document.querySelector<HTMLElement>('[data-item="k.2"] .front')!.style.translate).toBe(
			''
		);
		scroller.dispatchEvent(new PointerEvent('pointerup', at(box.x - 200, top)));
		await expect
			.poll(() => edits)
			.toEqual([{ type: 'move', items: ['k.2'], before: { type: 'before', item: 'k.0' } }]);
	});
});
