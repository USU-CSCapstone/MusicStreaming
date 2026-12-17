import { tick } from 'svelte';
import { page } from 'vitest/browser';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { TrackSummary } from '$lib/api/types';
import { HOLD_MS, SLOP } from '$lib/long-press';
import { addToQueue } from '$lib/queueing.svelte';
import TrackList from './TrackList.svelte';

// A finger on an editable list's row: a hold selects it, a swipe queues it, and one gesture never
// does both, nor neither, whatever the hold's time.

vi.mock('$lib/queueing.svelte', async (actual) => ({
	...(await actual<typeof import('$lib/queueing.svelte')>()),
	addToQueue: vi.fn(async () => {})
}));

const track = (id: string, title: string): TrackSummary => ({
	id,
	title,
	artists: [{ id: '21', name: 'Aurora Lane' }],
	album: { id: '31', title: 'Signal', artists: [], image: null },
	discNumber: 1,
	trackNumber: Number(id),
	durationUs: 2_000_000,
	releaseDate: '2023',
	tags: {},
	explicit: false,
	audio: { codec: 'flac', lossless: true },
	availability: 'available',
	sortKeys: { title: title.toLowerCase(), artist: 'aurora lane', album: 'signal' },
	liked: false
});
const tracks = [track('1', 'Signal Part 1'), track('2', 'Signal Part 2')];

beforeEach(async () => {
	await page.viewport(390, 844);
	render(TrackList, { list: 'songs', tracks, editable: true, onmove: () => {}, onsort: () => {} });
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
	vi.useRealTimers();
	vi.mocked(addToQueue).mockClear();
});

/** A finger on the first row that rests `rest` ms, then moves `by` px across in steps and lifts. */
async function gesture(rest: number, by: number) {
	const row = document.querySelector('li .row')!;
	const box = row.getBoundingClientRect();
	const at = (dx: number) =>
		({
			clientX: box.x + 60 + dx,
			clientY: box.y + box.height / 2,
			pointerId: 1,
			pointerType: 'touch',
			isPrimary: true,
			button: 0,
			bubbles: true,
			cancelable: true
		}) as const;
	row.dispatchEvent(new PointerEvent('pointerdown', at(0)));
	vi.advanceTimersByTime(rest);
	for (const dx of [by / 4, by / 2, by]) row.dispatchEvent(new PointerEvent('pointermove', at(dx)));
	row.dispatchEvent(new PointerEvent('pointerup', at(by)));
	await tick();
	return { selected: row.closest('li')!.classList.contains('selected') };
}

it('selects a row a finger rested on for a hold’s time, and a move across after it queues nothing', async () => {
	expect(await gesture(HOLD_MS, 120)).toEqual({ selected: true });
	expect(addToQueue).not.toHaveBeenCalled();
});

it('queues a row swiped across before a hold’s time, and selects nothing', async () => {
	expect(await gesture(HOLD_MS - 1, 120)).toEqual({ selected: false });
	expect(addToQueue).toHaveBeenCalledOnce();
});

it('leaves a row a finger moved off before a hold’s time unselected, as scrolling', async () => {
	const row = document.querySelector('li .row')!;
	const box = row.getBoundingClientRect();
	const at = (dy: number) =>
		({
			clientX: box.x + 60,
			clientY: box.y + box.height / 2 + dy,
			pointerId: 1,
			pointerType: 'touch',
			isPrimary: true,
			button: 0,
			bubbles: true,
			cancelable: true
		}) as const;
	row.dispatchEvent(new PointerEvent('pointerdown', at(0)));
	row.dispatchEvent(new PointerEvent('pointermove', at(SLOP + 1)));
	vi.advanceTimersByTime(HOLD_MS * 2);
	row.dispatchEvent(new PointerEvent('pointerup', at(SLOP + 1)));
	await tick();
	expect(row.closest('li')!.classList.contains('selected')).toBe(false);
	expect(addToQueue).not.toHaveBeenCalled();
});

it('draws a held row’s drag ghost beside the finger, over a bar the list’s stacking context sits under', async () => {
	const host = document.querySelector<HTMLElement>('.list')!.parentElement!;
	host.style.cssText = 'position: relative; z-index: 6';
	const bar = document.createElement('div');
	bar.style.cssText = 'position: fixed; inset: auto 0 0 0; height: 200px; z-index: 12';
	document.body.append(bar);
	onTestFinished(() => bar.remove());
	const row = document.querySelector('li .row')!;
	const box = row.getBoundingClientRect();
	const at = (x: number, y: number) =>
		({
			clientX: x,
			clientY: y,
			pointerId: 1,
			pointerType: 'touch',
			isPrimary: true,
			button: 0,
			bubbles: true
		}) as const;
	row.dispatchEvent(new PointerEvent('pointerdown', at(box.x + 60, box.y + 10)));
	vi.advanceTimersByTime(HOLD_MS);
	row.dispatchEvent(new PointerEvent('pointermove', at(100, window.innerHeight - 50)));
	await tick();
	const ghost = document.querySelector<HTMLElement>('.ghost')!;
	const drawn = ghost.getBoundingClientRect();
	expect([drawn.left, drawn.top]).toEqual([100 + 14, window.innerHeight - 50 + 14]);
	ghost.style.pointerEvents = 'auto';
	expect(document.elementFromPoint(drawn.left + 2, drawn.top + 2)).toBe(ghost);
	row.dispatchEvent(new PointerEvent('pointercancel', at(100, window.innerHeight - 50)));
});
