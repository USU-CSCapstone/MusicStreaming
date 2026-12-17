import { page } from 'vitest/browser';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { TrackSummary } from '$lib/api/types';
import '../../app.css';
import TrackList from './TrackList.svelte';

vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	listPlaylists: async () => ({ items: [], nextCursor: null, total: 0 })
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

const many = (n: number) => Array.from({ length: n }, (_, i) => track(`${i + 1}`, `Song ${i + 1}`));
const drawn = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));

afterEach(() => document.documentElement.style.removeProperty('--accent-wash'));

it('skips rows off screen a chunk at a time, and draws a selected row inside the row', async () => {
	// A modal, `inert`, a theme or a class on the list restyles every row at once. With
	// `content-visibility` on each row that costs Chromium time that grows with the square of the
	// rows: about 100 ms for 2,000 on a desktop, against 5 ms in chunks. Checked by its style, since
	// timing it differs by machine.
	document.documentElement.style.setProperty('--accent-wash', 'rgb(1, 2, 3)');
	render(TrackList, { list: 'songs', tracks: many(120), editable: true });
	const chunks = [...document.querySelectorAll('.chunk')];
	expect(chunks.map((chunk) => chunk.querySelectorAll('.track').length)).toEqual([50, 50, 20]);
	await page.getByRole('button', { name: 'Song 2', exact: true }).click();
	const item = page.getByRole('button', { name: 'Song 2', exact: true }).element().closest('li')!;
	await expect.poll(() => item.classList.contains('selected')).toBe(true);
	expect(getComputedStyle(item).contentVisibility).toBe('visible');
	expect(getComputedStyle(item.closest('.chunk')!).contentVisibility).toBe('auto');
	expect(getComputedStyle(item).backgroundColor).not.toBe('rgb(1, 2, 3)');
	expect(getComputedStyle(item.querySelector('.row')!).backgroundColor).toBe('rgb(1, 2, 3)');
});

it('draws the drop line, and drops, at the row the pointer is over in a later chunk', async () => {
	await page.viewport(1280, 800);
	const onmove = vi.fn();
	render(TrackList, { list: 'songs', tracks: many(150), editable: true, onmove });
	const rows = [...document.querySelectorAll<HTMLElement>('.track')];
	rows[120].scrollIntoView({ block: 'center' });
	await drawn();
	// A mouse drags with the browser's own drag events.
	const data = new DataTransfer();
	const drag = (type: string, y: number) =>
		new DragEvent(type, {
			bubbles: true,
			cancelable: true,
			dataTransfer: data,
			clientX: rows[118].getBoundingClientRect().left + 300,
			clientY: y
		});
	const from = rows[118].getBoundingClientRect();
	rows[118].dispatchEvent(drag('dragstart', from.top + from.height / 2));
	// The rows are marked once the browser has drawn its picture of them.
	await new Promise((resolve) => setTimeout(resolve, 20));
	// Into the upper half of row 120: the gap before it.
	const target = rows[120].getBoundingClientRect();
	rows[120].dispatchEvent(drag('dragover', target.top + 5));
	await drawn();

	const list = document.querySelector('ol')!.getBoundingClientRect();
	const line = document.querySelector<HTMLElement>('.drop')!.getBoundingClientRect();
	expect(Math.abs(line.top + 1 - target.top)).toBeLessThan(2);
	expect(line.top).toBeGreaterThan(list.top + 100 * 40);

	rows[120].dispatchEvent(drag('drop', target.top + 5));
	rows[118].dispatchEvent(drag('dragend', target.top + 5));
	expect(onmove).toHaveBeenCalledWith([{ indexes: [118], to: 119 }]);
});

/** Sends a mouse's drag event of `type` at (`x`, `y`) to `target`, carrying `data`. */
function dragAt(target: Element, type: string, x: number, y: number, data: DataTransfer) {
	target.dispatchEvent(
		new DragEvent(type, {
			bubbles: true,
			cancelable: true,
			dataTransfer: data,
			clientX: x,
			clientY: y
		})
	);
}

it('leaves the rows where they are when a panel lying over the page takes the drop, or does not', async () => {
	await page.viewport(850, 800);
	const onmove = vi.fn();
	// The page scrolls in its own container, which the panel below lies over.
	const scroller = document.body.appendChild(document.createElement('div'));
	Object.assign(scroller.style, { height: '800px', overflow: 'auto' });
	onTestFinished(() => scroller.remove());
	render(TrackList, {
		target: scroller,
		props: { list: 'songs', tracks: many(6), editable: true, onmove }
	});
	const rows = [...document.querySelectorAll<HTMLElement>('.track')];
	// A panel over the page's right side: its list takes what is dropped on it, as the queue does,
	// and its header does not.
	const aside = document.createElement('aside');
	Object.assign(aside.style, {
		position: 'fixed',
		top: '0',
		right: '0',
		bottom: '0',
		width: '360px'
	});
	aside.innerHTML =
		'<h2 style="height:60px">Queue</h2><div class="list" style="height:300px"></div>';
	const take = (e: Event) => e.preventDefault();
	const list = aside.querySelector('.list')!;
	list.addEventListener('dragover', take);
	list.addEventListener('drop', take);
	document.body.append(aside);
	onTestFinished(() => aside.remove());
	const header = aside.querySelector('h2')!;
	const x = innerWidth - 100;
	for (const [at, y] of [
		[list, 100],
		[header, 20]
	] as const) {
		const data = new DataTransfer();
		const from = rows[0].getBoundingClientRect();
		dragAt(rows[0], 'dragstart', from.left + 20, from.top + from.height / 2, data);
		await new Promise((resolve) => setTimeout(resolve, 20));
		dragAt(at, 'dragover', x, y, data);
		await drawn();
		expect(document.querySelector('.drop')).toBeNull();
		dragAt(at, 'drop', x, y, data);
		dragAt(rows[0], 'dragend', x, y, data);
		expect(onmove).not.toHaveBeenCalled();
	}
});

it("scrolls a mouse's drag near the end of what the page shows, not of what runs under a bar", async () => {
	await page.viewport(1280, 800);
	// A page that runs under a bar covering its last 200px.
	const scroller = document.body.appendChild(document.createElement('div'));
	Object.assign(scroller.style, {
		height: '600px',
		overflow: 'auto',
		scrollPaddingBottom: '200px'
	});
	onTestFinished(() => scroller.remove());
	render(TrackList, {
		target: scroller,
		props: { list: 'songs', tracks: many(150), editable: true, onmove: vi.fn() }
	});
	const rows = [...document.querySelectorAll<HTMLElement>('.track')];
	const data = new DataTransfer();
	const from = rows[0].getBoundingClientRect();
	const x = from.left + 300;
	dragAt(rows[0], 'dragstart', x, from.top + from.height / 2, data);
	await new Promise((resolve) => setTimeout(resolve, 20));
	const shown = scroller.getBoundingClientRect().bottom - 200;
	const over = document.elementFromPoint(x, shown - 10)!;
	dragAt(over, 'dragover', x, shown - 10, data);
	await expect.poll(() => scroller.scrollTop).toBeGreaterThan(0);
	dragAt(rows[0], 'dragend', x, shown - 10, data);
});

it('lets go of the rows when a drag is given up, with no drop', async () => {
	await page.viewport(1280, 800);
	const onmove = vi.fn();
	render(TrackList, { list: 'songs', tracks: many(6), editable: true, onmove });
	const rows = [...document.querySelectorAll<HTMLElement>('.track')];
	const data = new DataTransfer();
	const from = rows[0].getBoundingClientRect();
	const x = from.left + 300;
	dragAt(rows[0], 'dragstart', x, from.top + from.height / 2, data);
	await new Promise((resolve) => setTimeout(resolve, 20));
	const over = rows[4].getBoundingClientRect();
	dragAt(rows[4], 'dragover', x, over.top + 5, data);
	await drawn();
	expect(document.querySelector('.drop'), 'the drag is under way').not.toBeNull();
	// Escape, or a drop outside the window: the browser sends only the drag's end.
	dragAt(rows[0], 'dragend', x, over.top + 5, data);
	await drawn();
	expect(onmove).not.toHaveBeenCalled();
	expect(document.querySelectorAll('.track.dragged')).toHaveLength(0);
	expect(document.querySelector('.drop')).toBeNull();
});
