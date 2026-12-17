import { page, userEvent } from 'vitest/browser';
import { afterAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { mouse } from '$lib/test-mouse';
import type { ImageRef } from '$lib/api/types';
import { ART, ART_THUMB, shell } from '$lib/shell.svelte';
import '../../../app.css';

vi.mock('$app/state', () => ({ page: { data: { library: { id: '11' } } } }));
// Records the sizes the artwork is asked for at.
const asked = vi.hoisted(() => [] as number[]);
vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	imageUrl: (_library: string, image: { id: string }, size: number) => {
		asked.push(size);
		return `/images/${image.id}?size=${size}`;
	}
}));

const { default: PlayerArt } = await import('./PlayerArt.svelte');

const album = { id: '31', image: null };

beforeEach(async () => {
	await page.viewport(1280, 800);
	shell.limitArt(null);
	localStorage.clear();
	shell.resizeArt(ART.start);
});

// The files run after this one in the same browser page must still have a mouse's hover.
afterAll(() => {
	expect(matchMedia('(hover: hover) and (pointer: fine)').matches).toBe(true);
});

/**
 * Applies the page's `(hover: none)` styles, as on a tablet. Not by CDP touch emulation: once set,
 * even back to off, it leaves the browser page with no hover for every file run in it after this.
 */
function withoutHover() {
	const rules = [...document.styleSheets]
		.flatMap((sheet) => [...sheet.cssRules])
		.filter((rule) => rule instanceof CSSMediaRule && rule.media.mediaText === '(hover: none)');
	for (const rule of rules) (rule as CSSMediaRule).media.mediaText = 'all';
	onTestFinished(() => {
		for (const rule of rules) (rule as CSSMediaRule).media.mediaText = '(hover: none)';
	});
}

const link = () => page.getByRole('link', { name: 'Open album' });
const handle = () => page.getByRole('separator', { name: 'Resize artwork' });

/** Mounts it as a bar's cell: the artwork's foot stands 8px above the bottom of a 64px row. */
function mount() {
	render(PlayerArt, { album });
	document.body.style.cssText = 'margin:0;padding-top:400px';
}

describe('PlayerArt.svelte', () => {
	it('fetches its image at one size however the bar or a drag changes the size drawn', async () => {
		asked.length = 0;
		render(PlayerArt, { album: { id: '31', image: { id: 'cover' } as ImageRef } });
		document.body.style.cssText = 'margin:0;padding-top:400px';
		shell.resizeArt(ART.max);
		for (const room of [300, 250, 200, 150]) {
			shell.limitArt(room);
			await expect.poll(() => link().element().getBoundingClientRect().width).toBe(room);
		}
		shell.limitArt(null);
		await expect.poll(() => link().element().getBoundingClientRect().width).toBe(ART.max);
		expect(new Set(asked), 'raised, one size whatever is drawn').toEqual(new Set([ART.max]));

		shell.resizeArt(ART_THUMB);
		await expect.poll(() => link().element().getBoundingClientRect().width).toBe(ART_THUMB);
		expect(new Set(asked), 'and one more as the thumb').toEqual(new Set([ART.max, ART_THUMB]));
	});

	it('is raised, a square of the kept size standing above its cell', async () => {
		mount();
		const box = link().element().getBoundingClientRect();
		const slot = link().element().closest('.slot')!.getBoundingClientRect();

		expect(box.width).toBe(ART.start);
		expect(box.height).toBe(ART.start);
		expect(box.bottom).toBeCloseTo(slot.bottom, 0);
		expect(slot.height).toBe(ART_THUMB);
		expect(slot.width).toBe(ART.start);
	});

	it('has no toggle buttons', async () => {
		mount();
		await expect.element(page.getByRole('button', { name: /artwork/ })).not.toBeInTheDocument();
	});

	it('collapses into the bar when dragged small, and is raised again from the thumb', async () => {
		mount();
		let box = handle().element().getBoundingClientRect();
		await mouse('mousePressed', box.x + 11, box.y + 11);
		await mouse('mouseMoved', box.x - 120, box.y + 120);
		expect(link().element().getBoundingClientRect().width, 'the preview').toBe(ART_THUMB);
		await mouse('mouseReleased', box.x - 120, box.y + 120);

		expect(shell.artExpanded).toBe(false);
		expect(shell.artSize).toBe(ART.start);
		expect(localStorage.getItem('jewelcase.shell.artExpanded')).toBe('false');
		await expect.element(handle()).toBeInTheDocument();

		box = handle().element().getBoundingClientRect();
		await mouse('mousePressed', box.x + 11, box.y + 11);
		await mouse('mouseMoved', box.x + 61, box.y - 39);
		expect(link().element().getBoundingClientRect().width, 'raised in the preview').toBe(
			ART_THUMB + 50
		);
		expect(link().element().closest('.slot')!.getBoundingClientRect().width).toBe(ART_THUMB);
		await mouse('mouseReleased', box.x + 61, box.y - 39);

		expect(shell.artExpanded).toBe(true);
		expect(shell.artSize).toBe(ART_THUMB + 50);
	});

	it('steps to the thumb and back by its keys', async () => {
		mount();
		shell.resizeArt(ART.min);
		await expect.element(handle()).toHaveAttribute('aria-valuenow', String(ART.min));
		handle().element().focus();

		await userEvent.keyboard('{ArrowDown}');
		expect([shell.artExpanded, shell.artSize]).toEqual([false, ART.min]);
		await expect.element(handle()).toHaveAttribute('aria-valuenow', String(ART_THUMB));
		await userEvent.keyboard('{ArrowUp}');
		expect(shell.artExpanded).toBe(true);
		await userEvent.keyboard('{Home}');
		expect(shell.artExpanded).toBe(false);
		await userEvent.keyboard('{End}');
		expect([shell.artExpanded, shell.artSize]).toEqual([true, ART.max]);
	});

	it('marks its handle in the corner on hover', async () => {
		mount();
		const mark = () => document.querySelector('.mark')!;
		expect(getComputedStyle(mark()).opacity).toBe('0');
		await link().hover();
		await expect.poll(() => getComputedStyle(mark()).opacity).toBe('1');
	});

	it('marks its handle while the handle has focus, and always where there is no hover', async () => {
		mount();
		const mark = () => getComputedStyle(document.querySelector('.mark')!).opacity;
		// An earlier test may leave the pointer over the artwork, which would show the mark already.
		await userEvent.unhover(link());
		await expect.poll(mark).toBe('0');
		await userEvent.keyboard('{Shift}');
		handle().element().focus();
		await expect.poll(mark).toBe('1');
		await userEvent.unhover(link());
		(document.activeElement as HTMLElement).blur();
		await expect.poll(mark).toBe('0');
		withoutHover();
		await expect.poll(mark).toBe('1');
	});

	it("leaves the thumb's centre the album link where there is no hover", async () => {
		withoutHover();
		shell.resizeArt(ART_THUMB);
		mount();
		const box = link().element().getBoundingClientRect();
		const at = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
		expect(at?.closest('a')).toBe(link().element());
	});

	it('is one link to the album, raised or shrunk', async () => {
		mount();
		await expect.element(link()).toHaveAttribute('href', expect.stringMatching(/\/albums\/31$/));
		shell.resizeArt(ART_THUMB);

		await expect.element(link()).toHaveAttribute('href', expect.stringMatching(/\/albums\/31$/));
		expect(page.getByRole('link', { name: 'Open album' }).elements()).toHaveLength(1);
	});

	it('resizes by its corner: only the artwork follows a drag, and the size is kept on release', async () => {
		mount();
		const box = handle().element().getBoundingClientRect();
		const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];

		await mouse('mousePressed', x, y);
		await mouse('mouseMoved', x + 40, y - 10);
		expect(link().element().getBoundingClientRect().width).toBe(ART.start + 40);
		expect(handle().element().getAttribute('aria-valuenow')).toBe(String(ART.start));
		expect(
			link().element().closest('.slot')!.getBoundingClientRect().width,
			'the bar keeps its cell until the drag is over'
		).toBe(ART.start);
		expect(shell.artSize).toBe(ART.start);

		await mouse('mouseReleased', x + 40, y - 10);

		expect(shell.artSize).toBe(ART.start + 40);
		expect(localStorage.getItem('jewelcase.shell.art')).toBe(String(ART.start + 40));
		expect(link().element().closest('.slot')!.getBoundingClientRect().width).toBe(ART.start + 40);

		await handle().element().focus();
		await userEvent.keyboard('{ArrowDown}');
		expect(link().element().getBoundingClientRect().width, 'the frame follows the kept size').toBe(
			ART.start + 24
		);
	});

	it('resizes by its keys, within its limits', async () => {
		mount();
		handle().element().focus();

		await userEvent.keyboard('{ArrowUp}');
		expect(shell.artSize).toBe(ART.start + 16);
		await expect.element(handle()).toHaveAttribute('aria-valuenow', String(ART.start + 16));

		await userEvent.keyboard('{End}');
		expect(shell.artSize).toBe(ART.max);
	});
});
