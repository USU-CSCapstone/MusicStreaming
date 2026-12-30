import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { cdp, page, userEvent } from 'vitest/browser';
import { createRawSnippet, flushSync } from 'svelte';
import { render } from 'vitest-browser-svelte';
import { mouse } from '$lib/test-mouse';
import { solid } from '$lib/test-thumbhash';
import { toast, toaster } from '$lib/toast.svelte';
import { nowPlaying } from '$lib/now-playing.svelte';
import { player } from '$lib/player.svelte';
import { loggingOut } from '$lib/log-out.svelte';
import { shortcuts } from '$lib/shortcuts.svelte';
import { PANEL, RAIL, SIDEBAR, shell } from '$lib/shell.svelte';
import type { TrackSummary } from '$lib/api/types';
import '../../../app.css';

const history = vi.hoisted(() => ({ state: {} as { nowPlaying?: string } }));

// Opening the phone's player pushes a history entry, whose state the page then carries.
vi.mock('$app/navigation', async (actual) => ({
	...(await actual<typeof import('$app/navigation')>()),
	pushState: (_url: string, state: { nowPlaying?: string }) => Object.assign(history.state, state)
}));

vi.mock('$app/state', () => ({
	navigating: { to: null },
	page: {
		route: { id: '/songs' },
		url: new URL('http://localhost/songs'),
		params: {},
		state: history.state,
		data: { me: null, library: null, tagTypes: [] }
	}
}));

const { default: Shell } = await import('./Shell.svelte');

const children = createRawSnippet(() => ({ render: () => '<p>page</p>' }));

/** Two frames: long enough for a layout change to reach a ResizeObserver. */
const frames = () =>
	new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));

afterEach(async () => {
	await cdp().send('Emulation.setEmulatedMedia', { features: [] });
	shell.close();
	shell.resizePanel(PANEL.start);
	shell.resizeSidebar(SIDEBAR.start);
});

it.each([
	['/', '/'],
	['Ctrl+K', '{Control>}k{/Control}'],
	['Cmd+K', '{Meta>}k{/Meta}']
])('%s on the page focuses the top bar’s search box', async (_, keys) => {
	await page.viewport(1280, 800);
	render(Shell, { children });
	(document.activeElement as HTMLElement | null)?.blur();
	await userEvent.keyboard(keys);
	await expect.element(page.getByRole('searchbox', { name: 'Search the library' })).toHaveFocus();
	// Search is the top bar's box, with no palette over the page.
	expect(document.querySelector('dialog[open]')).toBeNull();
});

it('? on the page opens the keyboard shortcuts', async () => {
	render(Shell, { children });
	onTestFinished(() => {
		shortcuts.help = false;
	});
	(document.activeElement as HTMLElement | null)?.blur();
	await userEvent.keyboard('?');
	await expect.element(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
});

/** The page's inner width: what its content lays out in, which its padding (the rooms) sets. */
function observeContent(main: Element) {
	const widths: number[] = [];
	new ResizeObserver(([entry]) => widths.push(entry.contentBoxSize[0].inlineSize)).observe(main);
	return widths;
}

it('the page reflows when the drag ends', async () => {
	await page.viewport(1280, 800);
	render(Shell, { children });
	shell.open('queue');
	flushSync();
	const main = page.getByRole('main').element();
	const widths = observeContent(main);
	await frames();
	const before = widths.splice(0);

	// The panel has slid in.
	await Promise.all(document.getAnimations().map((a) => a.finished));
	const edge = page.getByRole('separator', { name: 'Resize panel' }).element();
	const box = edge.getBoundingClientRect();
	const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
	await mouse('mousePressed', x, y);
	await mouse('mouseMoved', x - 30, y);
	await mouse('mouseMoved', x - 60, y);
	await frames();
	expect(widths).toEqual([]);
	expect(edge.getBoundingClientRect().x).toBeCloseTo(box.x - 60, 0);

	await mouse('mouseReleased', x - 60, y);
	expect(shell.panelWidth).toBe(PANEL.start + 60);
	await frames();
	expect(widths).toEqual([before.at(-1)! - 60]);
});

it('the page reflows when the sidebar’s drag ends, and the sidebar becomes the rail on the way', async () => {
	await page.viewport(1280, 800);
	render(Shell, { children });
	const main = page.getByRole('main').element();
	const widths = observeContent(main);
	await frames();
	const before = widths.splice(0).at(-1)!;
	const sidebar = document.querySelector('.sidebar')!;
	const edge = page.getByRole('separator', { name: 'Resize sidebar' }).element();
	const box = edge.getBoundingClientRect();
	const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];

	await mouse('mousePressed', x, y);
	await mouse('mouseMoved', x - 40, y);
	await frames();
	expect(sidebar.getBoundingClientRect().width).toBeCloseTo(SIDEBAR.start - 40, 0);
	await mouse('mouseMoved', x - 190, y);
	await frames();
	expect(sidebar.getBoundingClientRect().width).toBe(RAIL);
	expect(sidebar.classList).toContain('rail');
	expect(widths).toEqual([]);

	await mouse('mouseReleased', x - 190, y);
	await frames();
	expect(shell.rail).toBe(true);
	expect(widths).toEqual([before + SIDEBAR.start - RAIL]);
});

it('closing the panel mid-drag leaves the page keeping to the room the panel left', async () => {
	await page.viewport(1280, 800);
	render(Shell, { children });
	shell.open('queue');
	flushSync();
	await Promise.all(document.getAnimations().map((a) => a.finished));
	const main = page.getByRole('main').element();
	const edge = page
		.getByRole('separator', { name: 'Resize panel' })
		.element()
		.getBoundingClientRect();
	const [x, y] = [edge.x + edge.width / 2, edge.y + edge.height / 2];

	await mouse('mousePressed', x, y);
	await mouse('mouseMoved', x - 60, y);
	await userEvent.keyboard('{Escape}');
	await mouse('mouseReleased', x - 60, y);
	await frames();

	expect(shell.panel).toBeNull();
	expect(main.getBoundingClientRect().width).toBe(window.innerWidth);
	expect(parseFloat(getComputedStyle(main).paddingRight)).toBe(10 + 32);
});

it('the panel appears in place under reduced motion', async () => {
	await cdp().send('Emulation.setEmulatedMedia', {
		features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
	});
	await page.viewport(1280, 800);
	render(Shell, { children });

	shell.open('queue');
	flushSync();

	const panel = document.querySelector('.panel')!;
	expect(getComputedStyle(panel).animationName).toBe('none');
	expect(document.getAnimations()).toEqual([]);
});

it('a window too narrow to push the page has the panel lie over it, solid', async () => {
	await page.viewport(850, 800);
	render(Shell, { children });
	const main = page.getByRole('main').element();
	const before = main.getBoundingClientRect().width;

	shell.open('queue');
	flushSync();
	await Promise.all(document.getAnimations().map((a) => a.finished));

	const panel = document.querySelector('.panel')!;
	const style = getComputedStyle(panel);
	expect(main.getBoundingClientRect().width).toBe(before);
	expect(panel.getBoundingClientRect().left).toBeLessThan(main.getBoundingClientRect().right);
	expect(style.backdropFilter).toBe('none');
	expect(style.backgroundColor).not.toMatch(/\/|transparent/);
});

it("runs the page under the player bar to the window's foot, its end clear of the bar", async () => {
	await page.viewport(1280, 800);
	render(Shell, { children });
	const main = document.querySelector('main')!;
	const bar = document.querySelector('.player')!.getBoundingClientRect();
	await expect.poll(() => main.getBoundingClientRect().bottom).toBe(window.innerHeight);
	const end =
		main.getBoundingClientRect().bottom - parseFloat(getComputedStyle(main).paddingBottom);
	expect(end).toBeLessThanOrEqual(bar.top);
});

it('keeps a row the keys step to clear of the bar the page runs under', async () => {
	await page.viewport(1280, 800);
	const rows = createRawSnippet(() => ({
		render: () =>
			`<div>${Array.from({ length: 60 }, (_, i) => `<button style="display:block;height:40px">Row ${i}</button>`).join('')}</div>`
	}));
	render(Shell, { children: rows });
	const bar = document.querySelector('.player')!.getBoundingClientRect();
	const buttons = [...document.querySelectorAll<HTMLElement>('main button')];
	for (const button of buttons.slice(0, 30)) {
		button.focus({ preventScroll: true });
		button.scrollIntoView({ block: 'nearest' });
	}
	expect(buttons[29].getBoundingClientRect().bottom).toBeLessThanOrEqual(bar.top);
	buttons[29].blur();
	buttons[0].focus();
	for (let i = 0; i < 25; i++) await userEvent.tab();
	expect(document.activeElement!.getBoundingClientRect().bottom).toBeLessThanOrEqual(bar.top);
});

it("frosts the player bar the page runs under, but not the phone's mini-player", async () => {
	await page.viewport(1280, 800);
	render(Shell, { children });
	const bar = document.querySelector('.player')!;
	expect(getComputedStyle(bar).backdropFilter).toContain('blur');
	await page.viewport(390, 800);
	await expect.poll(() => getComputedStyle(bar).backdropFilter).toBe('none');
});

it('runs the page under the sidebar and the open panel, its content keeping to the room between', async () => {
	await page.viewport(1280, 800);
	render(Shell, { children });
	const main = document.querySelector('main')!;
	const sidebar = document.querySelector('.sidebar')!.getBoundingClientRect();
	const room = () => {
		const style = getComputedStyle(main);
		const box = main.getBoundingClientRect();
		return [
			box.left + parseFloat(style.paddingLeft) - 32,
			box.right - parseFloat(style.paddingRight) + 32
		];
	};
	expect(main.getBoundingClientRect().left).toBe(0);
	expect(main.getBoundingClientRect().width).toBe(window.innerWidth);
	expect(room()[0]).toBe(sidebar.right + 10);
	expect(room()[1]).toBe(window.innerWidth - 10);

	shell.open('queue');
	flushSync();
	await Promise.all(document.getAnimations().map((a) => a.finished));
	const panel = document.querySelector('.panel')!.getBoundingClientRect();
	expect(main.getBoundingClientRect().width).toBe(window.innerWidth);
	expect(room()[1]).toBe(panel.left - 10 + 0);
	// The page's own scrollbar would lie under the panel.
	expect(getComputedStyle(main).scrollbarWidth).toBe('none');
});

it("frosts the sidebar and the panel the page runs under, over the page, and not an overlaid panel's", async () => {
	await page.viewport(1280, 800);
	render(Shell, { children });
	shell.open('queue');
	flushSync();
	const sidebar = document.querySelector('.sidebar')!;
	const panel = document.querySelector('.panel')!;
	expect(getComputedStyle(sidebar).backdropFilter).toContain('blur');
	expect(getComputedStyle(panel, '::before').backdropFilter).toContain('blur');
	const z = (el: Element) => Number(getComputedStyle(el.closest('.side, .panel')!).zIndex);
	expect(z(sidebar)).toBeGreaterThan(
		Number(getComputedStyle(document.querySelector('main')!).zIndex) || 0
	);
	await page.viewport(850, 800);
	await expect.poll(() => getComputedStyle(panel, '::before').display).toBe('none');
});

it('has the sidebar over the page, but not the empty foot under the rail', async () => {
	await page.viewport(1280, 800);
	render(Shell, { children });
	const sidebar = document.querySelector('.sidebar')!.getBoundingClientRect();
	const inside = document.elementFromPoint(sidebar.x + 20, sidebar.y + 20)!;
	expect(inside.closest('.sidebar'), inside.outerHTML.slice(0, 200)).not.toBeNull();
	shell.resizeSidebar(RAIL);
	await frames();
	const rail = document.querySelector('.sidebar')!.getBoundingClientRect();
	const foot = document.elementFromPoint(rail.x + 20, rail.bottom + 40)!;
	expect(foot.closest('main')).not.toBeNull();
});

it('has a top bar and a sidebar on a desktop and neither on a phone', async () => {
	await page.viewport(1280, 800);
	const desktop = render(Shell, { children });
	await expect.element(page.getByRole('banner')).toBeVisible();
	expect(desktop.container.querySelectorAll('.sidebar.chrome')).toHaveLength(1);
	desktop.unmount();

	await page.viewport(390, 800);
	const phone = render(Shell, { children });
	await expect.element(page.getByRole('main')).toBeVisible();
	expect(page.getByRole('banner').elements()).toHaveLength(0);
	// Not hidden but absent, so its playlists are not read for a list no one can see.
	expect(phone.container.querySelectorAll('.sidebar.chrome')).toHaveLength(0);
});

it("stands a toast above a desktop's player bar, and at a phone's page foot", async () => {
	onTestFinished(() => toaster.dismiss());
	await page.viewport(1280, 800);
	render(Shell, { children });
	toast('Removed 3 songs');
	const el = () => document.querySelector('.toast')!;
	await expect.element(page.getByText('Removed 3 songs')).toBeVisible();
	const bar = document.querySelector('.player')!;
	expect(el().getBoundingClientRect().bottom).toBeLessThanOrEqual(bar.getBoundingClientRect().top);
	await page.viewport(390, 800);
	await expect.poll(() => getComputedStyle(bar).backdropFilter).toBe('none');
	// The phone's page ends above its mini-player, so the toast stands near the page's own foot.
	const main = document.querySelector('main')!.getBoundingClientRect();
	expect(main.bottom - el().getBoundingClientRect().bottom).toBeLessThan(20);
});

it("stands the phone's open player over its mini-player", async () => {
	await page.viewport(390, 800);
	player.current = {
		id: '41',
		title: 'Brain Stew',
		artists: [{ id: '21', name: 'Green Day' }],
		album: { id: '31', title: 'Insomniac', artists: [], image: null },
		liked: false
	} as unknown as TrackSummary;
	onTestFinished(() => {
		player.current = null;
		delete history.state.nowPlaying;
	});
	render(Shell, { children });
	nowPlaying.show();
	await expect.element(page.getByRole('region', { name: 'Now playing' })).toBeVisible();
	// The mini-player is inert and cannot be hit, so what shows is the stacking.
	const z = (selector: string) =>
		Number(getComputedStyle(document.querySelector(selector)!).zIndex) || 0;
	expect(z('.player')).toBeLessThan(z('.now-playing'));
});

it("draws the ambient colour behind the phone's player, only while it is open", async () => {
	await page.viewport(390, 800);
	const placeholder = solid(220, 30, 30);
	player.current = {
		id: '41',
		title: 'Brain Stew',
		artists: [{ id: '21', name: 'Green Day' }],
		album: { id: '31', title: 'Insomniac', artists: [], image: { id: 'i', placeholder } },
		liked: false
	} as unknown as TrackSummary;
	onTestFinished(() => {
		player.current = null;
		// Closed by clearing the pushed state: left open, a wider window closes it with a real Back,
		// which takes the test's page away.
		delete history.state.nowPlaying;
	});
	const phone = render(Shell, { children });
	await expect.poll(() => phone.container.querySelectorAll('[data-ambient]').length).toBe(1);

	nowPlaying.show();
	const region = page.getByRole('region', { name: 'Now playing' });
	await expect.element(region).toBeVisible();
	await expect.poll(() => phone.container.querySelectorAll('[data-ambient]').length).toBe(2);
	const wrapper = document.querySelector('.now-playing')!;
	expect(wrapper.querySelector('[data-ambient]')).not.toBeNull();
	expect(getComputedStyle(region.element()).backgroundColor).toMatch(
		/rgba\(0, 0, 0, 0\)|transparent/
	);
});

it('stands the volume slider above an overlaid panel', async () => {
	await page.viewport(850, 800);
	render(Shell, { children });
	shell.open('queue');
	await expect.element(page.getByRole('tablist', { name: 'Queue' })).toBeVisible();
	await Promise.all(document.getAnimations().map((a) => a.finished));
	const slider = page.getByRole('slider', { name: 'Volume' });
	await page.getByRole('button', { name: /^(Mute|Unmute)$/ }).hover({ force: true });
	await expect.poll(() => slider.element().checkVisibility({ opacityProperty: true })).toBe(true);
	await new Promise((done) => setTimeout(done, 200));
	const box = slider.element().getBoundingClientRect();
	const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
	expect(top).toBe(slider.element());
});

it('asks "Log out anyway?" from the shell, whatever page offered Log out', async () => {
	render(Shell, { children });
	loggingOut.left = { unsent: 2, setAside: 0 };
	onTestFinished(() => loggingOut.cancel());
	await expect
		.element(page.getByText("2 plays and changes haven't reached the server. Log out anyway?"))
		.toBeVisible();
	await page.getByRole('button', { name: 'Cancel' }).click();
	expect(loggingOut.left).toBeNull();
});

it('says "1 play or change hasn\'t" for one unsent change', async () => {
	render(Shell, { children });
	loggingOut.left = { unsent: 1, setAside: 0 };
	onTestFinished(() => loggingOut.cancel());
	await expect
		.element(page.getByText("1 play or change hasn't reached the server. Log out anyway?"))
		.toBeVisible();
});

it.each([
	[{ unsent: 1, setAside: 1 }, "1 play or change hasn't reached the server, and it was set aside."],
	[{ unsent: 3, setAside: 3 }, "3 plays and changes haven't reached the server, all set aside."],
	[
		{ unsent: 3, setAside: 1 },
		"3 plays and changes haven't reached the server, 1 of them set aside."
	]
])('says what was set aside of %o', async (left, sentence) => {
	render(Shell, { children });
	loggingOut.left = left;
	onTestFinished(() => loggingOut.cancel());
	await expect.element(page.getByText(`${sentence} Log out anyway?`)).toBeVisible();
});

it.each([
	['Resize sidebar', '.sidebar', 'borderInlineEndColor'],
	['Resize panel', '.panel', 'borderInlineStartColor']
] as const)(
	'%s, focused from the keyboard, colours its column’s edge',
	async (name, column, side) => {
		await page.viewport(1280, 800);
		shell.open('queue');
		const { container } = render(Shell, { children });
		const edge = page.getByRole('separator', { name });
		await expect.element(edge).toBeInTheDocument();
		const box = container.querySelector(column)!;
		const look = () => [getComputedStyle(box)[side], getComputedStyle(box, '::after').boxShadow];
		const [border, shadow] = look();
		// Focus given while keys are in use shows as focus from the keyboard.
		await userEvent.keyboard('{Shift}');
		(edge.element() as HTMLElement).focus();
		expect(edge.element().matches(':focus-visible')).toBe(true);
		expect(look()[0]).not.toBe(border);
		expect(look()[1]).not.toBe(shadow);
	}
);
