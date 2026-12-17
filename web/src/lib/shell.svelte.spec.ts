import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { mouse } from './test-mouse';
import Resizer from './components/shell/Resizer.svelte';
import { ART, ART_THUMB, PANEL, RAIL, SIDEBAR } from './shell.svelte';
import type { shell as Shell } from './shell.svelte';

afterEach(() => localStorage.clear());

let loads = 0;

/** A fresh `shell`, as a page load reads it from what is stored (the query makes a new module). */
async function load(): Promise<typeof Shell> {
	const module = await import(/* @vite-ignore */ `./shell.svelte.ts?load=${loads++}`);
	return module.shell;
}

/** A `Resizer` wired to the shell as a page wires it, on the edge of a box at a known place. */
function mountResizer(shell: typeof Shell, column: 'panel' | 'sidebar' = 'panel') {
	const panel = column === 'panel';
	const { rerender } = render(Resizer, {
		label: 'Width',
		value: panel ? shell.panelWidth : shell.sidebarWidth,
		min: panel ? PANEL.min : RAIL,
		max: panel ? PANEL.max : SIDEBAR.max,
		side: 'end',
		step: panel ? undefined : shell.stepSidebar,
		onpreview: () => {},
		onresize: (px: number) => {
			if (panel) shell.resizePanel(px);
			else shell.resizeSidebar(px);
			// The page passes the kept size back down.
			void rerender({ value: panel ? shell.panelWidth : shell.sidebarWidth });
		}
	});
	const el = page.getByRole('separator', { name: 'Width' }).element();
	el.parentElement!.style.cssText = 'position:fixed;left:20px;top:100px;width:300px;height:300px';
	return el;
}

const stored = () => Object.fromEntries(Object.entries(localStorage));

describe('panels', () => {
	it('opening one closes another, and toggling the open one closes it', async () => {
		const shell = await load();
		expect(shell.panel).toBeNull();

		shell.open('queue');
		shell.open('lyrics');
		expect(shell.panel).toBe('lyrics');

		shell.toggle('queue');
		expect(shell.panel).toBe('queue');
		shell.toggle('queue');
		expect(shell.panel).toBeNull();

		shell.open('devices');
		shell.close();
		expect(shell.panel).toBeNull();
	});

	it('is not kept across a reload', async () => {
		(await load()).open('queue');
		expect((await load()).panel).toBeNull();
	});
});

describe('sizes', () => {
	it('start at their defaults', async () => {
		const shell = await load();
		expect([shell.sidebarWidth, shell.rail, shell.panelWidth, shell.artSize]).toEqual([
			248,
			false,
			360,
			172
		]);
		expect([shell.artExpanded, shell.playlistsOpen]).toEqual([true, true]);
	});

	it('clamp to their limits', async () => {
		const shell = await load();
		shell.resizeSidebar(1000);
		shell.resizePanel(100);
		shell.resizeArt(1000);
		expect([shell.sidebarWidth, shell.panelWidth, shell.artSize]).toEqual([420, 290, 340]);

		shell.resizeSidebar(150);
		expect(shell.sidebarWidth).toBe(190);
		shell.resizePanel(9000);
		shell.resizeArt(72);
		expect([shell.panelWidth, shell.artSize]).toEqual([600, 96]);
	});

	it('a sidebar dragged under 130 is the rail', async () => {
		const shell = await load();
		expect([shell.snapSidebar(129), shell.snapSidebar(130), shell.snapSidebar(9000)]).toEqual([
			RAIL,
			SIDEBAR.min,
			SIDEBAR.max
		]);
		shell.resizeSidebar(129);
		expect([shell.rail, shell.sidebarWidth]).toEqual([true, 56]);

		shell.resizeSidebar(130);
		expect([shell.rail, shell.sidebarWidth]).toEqual([false, 190]);
	});

	it('are kept', async () => {
		const shell = await load();
		shell.resizeSidebar(300);
		shell.resizePanel(450);
		shell.resizeArt(200);
		shell.resizeArt(ART_THUMB);
		shell.setPlaylistsOpen(false);

		const reloaded = await load();
		expect([reloaded.sidebarWidth, reloaded.panelWidth, reloaded.artSize]).toEqual([300, 450, 200]);
		expect([reloaded.artExpanded, reloaded.playlistsOpen]).toEqual([false, false]);

		reloaded.resizeSidebar(40);
		expect((await load()).rail).toBe(true);
	});

	it('read what is stored within their limits, and ignore junk', async () => {
		localStorage.setItem('jewelcase.shell.sidebar', '9000');
		localStorage.setItem('jewelcase.shell.panel', '"wide"');
		localStorage.setItem('jewelcase.shell.artExpanded', '1');
		const shell = await load();

		expect([shell.sidebarWidth, shell.panelWidth, shell.artExpanded]).toEqual([420, 360, true]);
	});

	it('a drag writes storage once, when it is released', async () => {
		const shell = await load();
		const setItem = vi.spyOn(Storage.prototype, 'setItem');
		const el = mountResizer(shell);
		const box = el.getBoundingClientRect();
		const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];

		await mouse('mousePressed', x, y);
		await mouse('mouseMoved', x + 10, y);
		await mouse('mouseMoved', x + 20, y);
		await mouse('mouseMoved', x + 40, y);
		expect(setItem).not.toHaveBeenCalled();
		await mouse('mouseReleased', x + 40, y);

		expect(setItem).toHaveBeenCalledTimes(1);
		expect(stored()).toEqual({ 'jewelcase.shell.panel': '400' });
		setItem.mockRestore();
	});

	it('the sidebar steps into the rail and out of it by keyboard', async () => {
		const shell = await load();
		shell.resizeSidebar(SIDEBAR.min);
		const el = mountResizer(shell, 'sidebar');
		el.focus();

		await userEvent.keyboard('{ArrowLeft}');
		expect([shell.rail, shell.sidebarWidth]).toEqual([true, RAIL]);

		await userEvent.keyboard('{ArrowLeft}');
		expect([shell.rail, shell.sidebarWidth]).toEqual([true, RAIL]);

		await userEvent.keyboard('{ArrowRight}');
		expect([shell.rail, shell.sidebarWidth]).toEqual([false, SIDEBAR.min]);

		await userEvent.keyboard('{Home}');
		expect(shell.rail).toBe(true);
		await userEvent.keyboard('{End}');
		expect(shell.sidebarWidth).toBe(SIDEBAR.max);
	});
});

describe('the window', () => {
	const resize = async (width: number) => {
		await page.viewport(width, 800);
		await expect.poll(() => innerWidth).toBe(width);
	};

	it('follows 767, 900 and 1100px, without changing the stored width', async () => {
		const shell = await load();
		const { viewport } = await import('./viewport.svelte');
		shell.resizeSidebar(300);

		const seen: [number, string, boolean, boolean, boolean][] = [];
		for (const width of [1100, 1099, 900, 899, 768, 767]) {
			await resize(width);
			await expect.poll(() => viewport.size).toBe(expected(width));
			seen.push([width, viewport.size, viewport.phone, shell.railShown, shell.panelOverlays]);
		}

		expect(seen).toEqual([
			[1100, 'wide', false, false, false],
			[1099, 'medium', false, true, false],
			[900, 'medium', false, true, false],
			[899, 'narrow', false, true, true],
			[768, 'narrow', false, true, true],
			[767, 'phone', true, true, true]
		]);
		expect(shell.sidebarWidth).toBe(300);
		expect(stored()['jewelcase.shell.sidebar']).toBe('300');
		await resize(1280);
	});

	it('shows the rail at any width when the rail is kept', async () => {
		const shell = await load();
		shell.resizeSidebar(10);
		expect(shell.railShown).toBe(true);
	});
});

function expected(width: number) {
	if (width <= 767) return 'phone';
	if (width < 900) return 'narrow';
	return width < 1100 ? 'medium' : 'wide';
}

describe('the artwork\u2019s size', () => {
	it('collapses into the bar below 72px, keeping the size, and is raised again from there', async () => {
		const shell = await load();
		shell.resizeArt(200);

		shell.resizeArt(71);
		expect([shell.artExpanded, shell.artSize, shell.artRaised]).toEqual([false, 200, false]);
		expect(shell.snapArt(72)).toBe(ART.min);
		expect([shell.snapArt(48), shell.snapArt(9000)]).toEqual([ART_THUMB, ART.max]);

		shell.resizeArt(80);
		expect([shell.artExpanded, shell.artSize]).toEqual([true, ART.min]);
	});

	it('steps from the least raised size to the thumb and back', async () => {
		const shell = await load();
		expect([shell.stepArt(ART.min, -16), shell.stepArt(ART_THUMB, 16)]).toEqual([
			ART_THUMB,
			ART.min
		]);
		expect(shell.stepArt(200, -16)).toBe(184);
	});
});

describe('the raised artwork', () => {
	it('clears the bar by what stands above it, and nothing when shrunk or on a phone', async () => {
		const shell = await load();
		shell.resizeArt(340);
		expect(shell.artOverhang).toBe(340 - 56);

		shell.resizeArt(200);
		expect(shell.artOverhang).toBe(200 - 56);

		shell.resizeArt(ART_THUMB);
		expect(shell.artOverhang).toBe(0);

		shell.resizeArt(200);
		await page.viewport(390, 800);
		expect(shell.artOverhang).toBe(0);
		await page.viewport(1280, 800);
	});

	it('is drawn at the kept size limited by the bar, which the limit does not overwrite', async () => {
		const shell = await load();
		shell.resizeArt(340);
		expect([shell.artDrawn, shell.artMax]).toEqual([340, 340]);

		shell.limitArt(155);
		expect([shell.artDrawn, shell.artMax]).toEqual([155, 155]);
		expect(shell.artOverhang).toBe(155 - 56);
		expect(shell.artSize).toBe(340);

		// Below the least size there is no room for it: the thumb, with the choice and size kept.
		shell.limitArt(ART.min - 1);
		expect([shell.artRaised, shell.artDrawn, shell.artOverhang]).toEqual([false, 48, 0]);
		expect([shell.artExpanded, shell.artSize]).toEqual([true, 340]);
		shell.limitArt(ART.min);
		expect([shell.artRaised, shell.artDrawn]).toEqual([true, ART.min]);

		shell.limitArt(2000);
		expect([shell.artDrawn, shell.artMax]).toEqual([340, ART.max]);

		shell.limitArt(155);
		shell.limitArt(null);
		expect([shell.artDrawn, shell.artMax]).toEqual([340, ART.max]);
	});
});
