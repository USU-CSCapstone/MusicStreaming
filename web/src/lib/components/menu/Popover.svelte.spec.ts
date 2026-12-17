import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { cdp, page, userEvent } from 'vitest/browser';
import { createRawSnippet } from 'svelte';
import { render } from 'vitest-browser-svelte';
import '../../../app.css';
import Panel from '../Panel.svelte';
import Fixture from './Menu.fixture.svelte';
import Popover from './Popover.svelte';

const content = (height = 120, text = 'Content') =>
	createRawSnippet(() => ({
		render: () => `<p style="margin:0;width:180px;height:${height}px">${text}</p>`
	}));

const added: Element[] = [];

/** A button fixed in the window, which a popover can sit beside. */
function anchorAt(css: Record<string, string> = {}) {
	const button = document.createElement('button');
	button.textContent = 'Anchor';
	Object.assign(button.style, { position: 'fixed', width: '80px', height: '32px', ...css });
	document.body.append(button);
	added.push(button);
	return button;
}

/** Waits out the opening animation, which scales the box. */
const settled = () =>
	Promise.all(
		surface()
			.getAnimations({ subtree: true })
			.map((a) => a.finished)
	);

const surface = () => document.querySelector<HTMLElement>('[popover]')!;
const box = (e: Element) => e.getBoundingClientRect();

/** Opens a popover and waits until it has been put in place. */
async function open(
	anchor: Element | { x: number; y: number },
	props: { height?: number; onclose?: () => void } = {}
) {
	const view = render(Popover, {
		props: {
			anchor,
			label: 'Test',
			onclose: props.onclose ?? (() => {}),
			children: content(props.height)
		}
	});
	await expect.element(page.getByText('Content')).toBeVisible();
	await vi.waitFor(() => expect(surface().style.opacity).toBe(''));
	await settled();
	return view;
}

beforeEach(async () => {
	await page.viewport(1280, 800);
});

afterEach(async () => {
	await cdp().send('Emulation.setEmulatedMedia', { features: [] });
	await cdp().send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 0 } });
	added.splice(0).forEach((e) => e.remove());
});

describe('Popover.svelte placement', () => {
	it('opens under its anchor, lined up with its left edge', async () => {
		const anchor = anchorAt({ left: '300px', top: '100px' });
		await open(anchor);
		expect(box(surface()).left).toBe(box(anchor).left);
		expect(box(surface()).top).toBe(box(anchor).bottom + 4);
	});

	it('flips to the anchor’s right edge at the window’s right, and above it at the bottom', async () => {
		const anchor = anchorAt({ right: '20px', bottom: '20px' });
		await open(anchor);
		expect(box(surface()).right).toBe(box(anchor).right);
		expect(box(surface()).bottom).toBe(box(anchor).top - 4);
	});

	it('opens at a point, flipping as an anchor does', async () => {
		const view = await open({ x: 300, y: 200 });
		expect([box(surface()).left, box(surface()).top]).toEqual([300, 200]);
		view.unmount();

		await open({ x: 1270, y: 790 });
		expect([box(surface()).right, box(surface()).bottom]).toEqual([1270, 790]);
	});

	it('stays inside the window for an anchor in each corner and a point in each, at each size', async () => {
		const sizes = [
			[768, 1024],
			[1440, 900]
		];
		for (const [width, height] of sizes) {
			await page.viewport(width, height);
			const corners: Record<string, string>[] = [
				{ left: '0', top: '0' },
				{ right: '0', top: '0' },
				{ left: '0', bottom: '0' },
				{ right: '0', bottom: '0' }
			];
			const anchors = [
				...corners.map((corner) => anchorAt(corner)),
				{ x: 0, y: 0 },
				{ x: width, y: 0 },
				{ x: 0, y: height },
				{ x: width, y: height }
			];
			// Tall enough that only its cap keeps it in the window.
			for (const height of [120, 3000]) {
				for (const anchor of anchors) {
					const view = await open(anchor, { height });
					const r = box(surface());
					const inside =
						r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
					expect(inside, `${width}x${innerHeight}: ${JSON.stringify(anchor)} ${height}`).toBe(true);
					view.unmount();
				}
			}
		}
	});

	it('a phone shows a sheet, and anything wider an anchored surface', async () => {
		const anchor = anchorAt({ left: '100px', top: '100px' });
		await page.viewport(360, 640);
		await cdp().send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 34 } });
		const view = await open(anchor, { height: 3000 });
		// The surface is the scrim over the whole screen, and the panel lies at its bottom, over the
		// tab bar, in the top layer, leaving the home indicator clear.
		expect(box(surface())).toMatchObject({ left: 0, top: 0, right: 360, bottom: 640 });
		expect(getComputedStyle(surface()).backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
		const panel = surface().querySelector('.panel')!;
		const r = box(panel);
		expect([r.left, r.right, r.bottom]).toEqual([0, 360, 640]);
		expect(r.height).toBeLessThan(640);
		expect(parseFloat(getComputedStyle(panel).paddingBottom)).toBe(8 + 34);
		view.unmount();

		await page.viewport(768, 1024);
		await open(anchor);
		expect(box(surface()).width).toBeLessThan(400);
	});
});

describe('Popover.svelte closing', () => {
	it('a sheet is closed by a tap on its scrim, which hits nothing beneath, and ignores scrolling', async () => {
		await page.viewport(360, 640);
		const under = anchorAt({ left: '100px', top: '40px' });
		const hit = vi.fn();
		under.addEventListener('click', hit);
		const scroller = document.createElement('div');
		Object.assign(scroller.style, { height: '100px', overflow: 'auto' });
		scroller.innerHTML = '<div style="height:1000px"></div>';
		document.body.append(scroller);
		added.push(scroller);
		const onclose = vi.fn();
		const anchor = anchorAt({ left: '100px', top: '500px' });
		scroller.append(anchor);
		await open(anchor, { onclose });

		scroller.scrollTop = 50;
		await new Promise((r) => setTimeout(r, 100));
		expect(onclose).not.toHaveBeenCalled();

		// A press at its place, which the scrim over it takes.
		const { x, y } = box(under);
		await page.elementLocator(surface()).click({ position: { x: x + 10, y: y + 10 }, force: true });
		await vi.waitFor(() => expect(onclose).toHaveBeenCalledTimes(1));
		expect(hit).not.toHaveBeenCalled();
	});

	it('closes on Escape, and focus goes back to what had it', async () => {
		const anchor = anchorAt({ left: '300px', top: '100px' });
		anchor.focus();
		const view = await open(anchor, { onclose: () => view.unmount() });
		expect(surface().contains(document.activeElement)).toBe(true);
		await userEvent.keyboard('{Escape}');
		expect(document.querySelector('[popover]')).toBeNull();
		expect(document.activeElement).toBe(anchor);
	});

	it('closes on a press outside it', async () => {
		anchorAt({ left: '300px', top: '100px' });
		const onclose = vi.fn();
		await open(anchorAt({ left: '300px', top: '100px' }), { onclose });
		await page.getByText('Content').click();
		expect(onclose).not.toHaveBeenCalled();
		const elsewhere = anchorAt({ left: '900px', top: '600px' });
		elsewhere.textContent = 'Elsewhere';
		await page.getByRole('button', { name: 'Elsewhere' }).click();
		await vi.waitFor(() => expect(onclose).toHaveBeenCalledTimes(1));
	});

	it.each([
		[true, 'stays open, focused'],
		[false, 'closes']
	])('opened under a finger still down (held: %s), its lift %s', async (held) => {
		const target = anchorAt({ left: '300px', top: '100px' });
		const { x, y } = box(target);
		const at = { x: x + 10, y: y + 10 };
		// As a hold does, the lift's `touchend` is cancelled, so no mouse events or click follow it.
		target.addEventListener('touchend', (e) => e.preventDefault(), { passive: false });
		await cdp().send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
		const onclose = vi.fn();
		render(Popover, { props: { anchor: at, held, label: 'Test', onclose, children: content() } });
		await expect.element(page.getByText('Content')).toBeVisible();
		await cdp().send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await new Promise((r) => setTimeout(r, 100));
		if (held) {
			// Shown again on the browser's next frame, which a busy machine may take a while to draw.
			await vi.waitFor(() => expect(surface().matches(':popover-open')).toBe(true));
			expect(onclose).not.toHaveBeenCalled();
			// Focus comes back after the browser's next frame.
			await vi.waitFor(() => expect(surface().contains(document.activeElement)).toBe(true));
		} else {
			await vi.waitFor(() => expect(onclose).toHaveBeenCalledTimes(1));
		}
	});

	it('takes focus back when the browser lets go of it after the frame that follows the lift', async () => {
		const onclose = await openHeld();
		// A busy device: the frame after the lift is drawn before the browser lets go of the focus
		// its light dismiss hid, which it does after.
		const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementationOnce((callback) => {
			callback(performance.now());
			return 0;
		});
		onTestFinished(() => frame.mockRestore());
		await cdp().send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await vi.waitFor(() => expect(surface().matches(':popover-open')).toBe(true));
		await new Promise((r) => setTimeout(r, 200));
		expect(surface().contains(document.activeElement)).toBe(true);
		expect(onclose).not.toHaveBeenCalled();
	});

	/** Opens a popover under a finger that is still down; its lift is a `touchEnd`. */
	async function openHeld() {
		const target = anchorAt({ left: '300px', top: '100px' });
		const { x, y } = box(target);
		const at = { x: x + 10, y: y + 10 };
		target.addEventListener('touchend', (e) => e.preventDefault(), { passive: false });
		await cdp().send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
		const onclose = vi.fn();
		render(Popover, {
			props: { anchor: at, held: true, label: 'Test', onclose, children: content() }
		});
		await expect.element(page.getByText('Content')).toBeVisible();
		return onclose;
	}

	it('stays open for the held finger\u2019s lift after another pointer lifted', async () => {
		const onclose = await openHeld();
		dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, isPrimary: false }));
		await cdp().send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await new Promise((r) => setTimeout(r, 100));
		expect(onclose).not.toHaveBeenCalled();
		expect(surface().matches(':popover-open')).toBe(true);
	});

	it('lets a press outside close it once the hold was cancelled', async () => {
		const onclose = await openHeld();
		dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, isPrimary: true }));
		await cdp().send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await new Promise((r) => setTimeout(r, 100));
		expect(surface().matches(':popover-open')).toBe(false);
		await vi.waitFor(() => expect(onclose).toHaveBeenCalledTimes(1));
	});

	it('leaves focus on the control that was pressed outside it', async () => {
		const field = document.createElement('input');
		Object.assign(field.style, { position: 'fixed', left: '900px', top: '600px' });
		document.body.append(field);
		added.push(field);
		const anchor = anchorAt({ left: '300px', top: '100px' });
		anchor.focus();
		const view = await open(anchor, { onclose: () => view.unmount() });
		await userEvent.click(field);
		await vi.waitFor(() => expect(document.querySelector('[popover]')).toBeNull());
		expect(document.activeElement).toBe(field);
	});

	it('closes when what holds its anchor scrolls, but not for another scroller', async () => {
		const scroller = document.createElement('div');
		Object.assign(scroller.style, { height: '100px', overflow: 'auto' });
		scroller.innerHTML = '<div style="height:1000px"></div>';
		const other = scroller.cloneNode(true) as HTMLElement;
		document.body.append(scroller, other);
		added.push(scroller, other);
		const anchor = anchorAt({ left: '300px', top: '300px' });
		scroller.append(anchor);
		const onclose = vi.fn();
		await open(anchor, { height: 100, onclose });

		other.scrollTop = 50;
		await new Promise((r) => setTimeout(r, 100));
		expect(onclose).not.toHaveBeenCalled();

		scroller.scrollTop = 50;
		await vi.waitFor(() => expect(onclose).toHaveBeenCalled());
	});

	it('closes when what lies under a point scrolls, but not for another scroller or itself', async () => {
		const scroller = document.createElement('div');
		Object.assign(scroller.style, { height: '100px', overflow: 'auto' });
		scroller.innerHTML = '<div style="height:1000px"></div>';
		const other = scroller.cloneNode(true) as HTMLElement;
		document.body.append(scroller, other);
		added.push(scroller, other);
		const box = scroller.getBoundingClientRect();
		const onclose = vi.fn();
		await open({ x: box.left + 20, y: box.top + 20 }, { onclose });

		// Its own scrolling is not the page's.
		surface().style.maxHeight = '60px';
		surface().querySelector('p')!.style.flex = 'none';
		surface().scrollTop = 20;
		expect(surface().scrollTop).toBe(20);
		// Nor is another scroller's, as the lyrics follow the song.
		other.scrollTop = 50;
		await new Promise((r) => setTimeout(r, 100));
		expect(onclose).not.toHaveBeenCalled();

		scroller.scrollTop = 50;
		await vi.waitFor(() => expect(onclose).toHaveBeenCalled());
	});

	it('closes when Tab leaves a menu, and the same press moves on past it', async () => {
		render(Fixture);
		await page.getByRole('button', { name: 'Anchor' }).click();
		await expect.element(page.getByRole('menu')).toBeVisible();
		await userEvent.keyboard('{Tab}');
		await expect.element(page.getByRole('button', { name: 'After' })).toHaveFocus();
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
	});

	it('stays open while Tab walks its buttons, and closes when Tab leaves the last', async () => {
		const buttons = createRawSnippet(() => ({
			render: () => `<div><button>One</button><button>Two</button><button>Three</button></div>`
		}));
		const onclose = vi.fn();
		const anchor = anchorAt({ left: '300px', top: '100px' });
		anchor.focus();
		render(Popover, { props: { anchor, label: 'Test', onclose, children: buttons } });
		const after = document.createElement('button');
		after.textContent = 'After';
		document.body.append(after);
		added.push(after);
		await page.getByRole('button', { name: 'One' }).click();

		await userEvent.keyboard('{Tab}');
		await expect.element(page.getByRole('button', { name: 'Two' })).toHaveFocus();
		await userEvent.keyboard('{Tab}');
		await expect.element(page.getByRole('button', { name: 'Three' })).toHaveFocus();
		await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
		await expect.element(page.getByRole('button', { name: 'Two' })).toHaveFocus();
		expect(onclose).not.toHaveBeenCalled();

		await userEvent.keyboard('{Tab}{Tab}');
		expect(onclose).toHaveBeenCalledTimes(1);
		// The popover sits last in the page, so the browser goes on from it to the start.
		expect(surface().contains(document.activeElement)).toBe(false);
	});
});

describe('Popover.svelte keys', () => {
	it('Escape goes no further: an open panel stays open and the page’s own handlers do not see it', async () => {
		const closePanel = vi.fn();
		render(Panel, {
			props: { title: 'Queue', onclose: closePanel, children: content(20, 'Songs') }
		});
		const seen = vi.fn();
		addEventListener('keydown', seen);
		const onclose = vi.fn();
		const anchor = anchorAt({ left: '300px', top: '100px' });
		anchor.focus();
		await open(anchor, { onclose });

		await userEvent.keyboard('{Escape}');
		expect(onclose).toHaveBeenCalledTimes(1);
		expect(closePanel).not.toHaveBeenCalled();
		expect(seen).not.toHaveBeenCalled();
		removeEventListener('keydown', seen);

		// With nothing open, the same key does reach the panel.
		document.querySelector('[popover]')?.remove();
		anchor.focus();
		await userEvent.keyboard('{Escape}');
		expect(closePanel).toHaveBeenCalledTimes(1);
	});
});

describe('Popover.svelte dialogs', () => {
	it('keeps the popover mounted while a dialog it hosts is open, and leaves with it', async () => {
		const onclose = vi.fn();
		render(Fixture, { onclose });
		await page.getByRole('button', { name: 'Anchor' }).click();
		await page.getByRole('menuitem', { name: 'Fig…' }).click();

		const dialog = page.getByRole('dialog', { name: 'Fig' });
		await expect.element(dialog).toBeVisible();
		expect(dialog.element().matches(':modal')).toBe(true);
		expect(surface().matches(':popover-open')).toBe(true);
		expect(onclose).not.toHaveBeenCalled();

		await page.getByRole('button', { name: 'Done' }).click();
		await expect.element(page.getByRole('group', { name: 'Fruit' })).not.toBeInTheDocument();
		expect(onclose).toHaveBeenCalledTimes(1);
	});

	it('stays while the page scrolls under a dialog it hosts', async () => {
		const scroller = document.createElement('div');
		Object.assign(scroller.style, { height: '100px', overflow: 'auto' });
		scroller.innerHTML = '<div style="height:1000px"></div>';
		document.body.append(scroller);
		added.push(scroller);
		const onclose = vi.fn();
		render(Fixture, { onclose });
		await page.getByRole('button', { name: 'Anchor' }).click();
		await page.getByRole('menuitem', { name: 'Fig…' }).click();
		await expect.element(page.getByRole('dialog', { name: 'Fig' })).toBeVisible();

		scroller.scrollTop = 50;
		await new Promise((r) => setTimeout(r, 100));
		expect(onclose).not.toHaveBeenCalled();
	});

	it('leaves the popover as it is when Escape closes the dialog', async () => {
		const onclose = vi.fn();
		render(Fixture, { onclose });
		await page.getByRole('button', { name: 'Anchor' }).click();
		await page.getByRole('menuitem', { name: 'Fig…' }).click();
		await expect.element(page.getByRole('dialog', { name: 'Fig' })).toBeVisible();

		await userEvent.keyboard('{Escape}');
		await expect.element(page.getByRole('dialog', { name: 'Fig' })).not.toBeInTheDocument();
		expect(onclose).not.toHaveBeenCalled();
		expect(surface().matches(':popover-open')).toBe(true);
	});
});

describe('Popover.svelte surface', () => {
	it('is the overlay material, blurred, and animates in unless motion is reduced', async () => {
		await open(anchorAt({ left: '300px', top: '100px' }));
		const style = getComputedStyle(surface());
		expect(style.backdropFilter).toContain('blur');
		expect(style.transitionDuration).toBe('0.12s, 0.12s');
		expect(parseFloat(style.borderTopWidth)).toBe(1);

		await cdp().send('Emulation.setEmulatedMedia', {
			features: [
				{ name: 'prefers-reduced-motion', value: 'reduce' },
				{ name: 'prefers-reduced-transparency', value: 'reduce' }
			]
		});
		await vi.waitFor(() => expect(getComputedStyle(surface()).transitionDuration).toBe('0s'));
		expect(getComputedStyle(surface()).backdropFilter).toBe('none');
	});

	it('keeps a visible border in forced colours', async () => {
		await open(anchorAt({ left: '300px', top: '100px' }));
		await cdp().send('Emulation.setEmulatedMedia', {
			features: [{ name: 'forced-colors', value: 'active' }]
		});
		await vi.waitFor(() => {
			const { borderTopColor, backgroundColor } = getComputedStyle(surface());
			expect(borderTopColor).toMatch(/^rgb\(/);
			expect(borderTopColor).not.toBe(backgroundColor);
		});
	});
});
