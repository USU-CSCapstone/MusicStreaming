import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TrackSummary } from '$lib/api/types';
import { contextMenu, contextMenuWithoutHold } from './context-menu';
import { actionMenu } from './menu.svelte';
import { trackTarget, type Target } from './target';

const target = trackTarget({ id: '1', title: 'Signal Part 1' } as TrackSummary);

let el: HTMLElement;
let detach: () => void;
/** What the element offers: its target, or nothing. */
let offered: Target | null;

/** Puts an element on the page with `attach` attached. */
function attached(attach: typeof contextMenu) {
	el = document.createElement('div');
	el.tabIndex = 0;
	document.body.append(el);
	detach = attach(() => offered)(el) as () => void;
}

beforeEach(() => {
	offered = target;
});

afterEach(() => {
	detach();
	el.remove();
	actionMenu.close();
	vi.useRealTimers();
});

/** Sends `event` to the element and says whether the browser's own handling was stopped. */
function send(event: Event) {
	el.dispatchEvent(event);
	return event.defaultPrevented;
}

const rightClick = (buttons: number) =>
	new MouseEvent('contextmenu', {
		clientX: 40,
		clientY: 50,
		buttons,
		bubbles: true,
		cancelable: true
	});

const finger = (type: string) =>
	new PointerEvent(type, { pointerId: 3, pointerType: 'touch', isPrimary: true, bubbles: true });

describe.each([
	['contextMenu', contextMenu],
	['contextMenuWithoutHold', contextMenuWithoutHold]
])('%s', (_, attach) => {
	beforeEach(() => attached(attach));

	it('opens on a right-click at the pointer once the button is let go, and stops the browser’s', () => {
		expect(send(rightClick(2))).toBe(true);
		expect(actionMenu.current).toBeNull();
		dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }));
		expect(actionMenu.current).toEqual({ target, at: { x: 40, y: 50 } });
	});

	it('opens at once for a right-click that comes after the button is let go', () => {
		expect(send(rightClick(0))).toBe(true);
		expect(actionMenu.current).toEqual({ target, at: { x: 40, y: 50 } });
	});

	it('opens nothing for a right-click the browser takes back before release', () => {
		send(rightClick(2));
		dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1 }));
		dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }));
		expect(actionMenu.current).toBeNull();
	});

	it.each([
		['the menu key', { key: 'ContextMenu' }],
		['Shift+F10', { key: 'F10', shiftKey: true }]
	])('opens beside the element for %s', (_, key) => {
		const pressed = new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true });
		expect(send(pressed)).toBe(true);
		expect(actionMenu.current).toEqual({ target, at: el });
	});

	it('leaves F10 alone, and every way to the browser while there is nothing to offer', () => {
		const f10 = new KeyboardEvent('keydown', { key: 'F10', bubbles: true, cancelable: true });
		expect(send(f10)).toBe(false);
		offered = null;
		const key = new KeyboardEvent('keydown', {
			key: 'ContextMenu',
			bubbles: true,
			cancelable: true
		});
		expect(send(key)).toBe(false);
		expect(send(rightClick(0))).toBe(false);
		expect(actionMenu.current).toBeNull();
	});
});

describe('a long press', () => {
	beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));

	function hold() {
		el.dispatchEvent(
			new PointerEvent('pointerdown', {
				pointerId: 3,
				pointerType: 'touch',
				isPrimary: true,
				clientX: 12,
				clientY: 14,
				bubbles: true
			})
		);
		vi.advanceTimersByTime(450);
	}

	it('opens the menu at the finger as the hold completes, held, so its lift leaves it open', () => {
		attached(contextMenu);
		hold();
		expect(actionMenu.current).toEqual({ target, at: { x: 12, y: 14 }, held: true });
		el.dispatchEvent(finger('pointerup'));
		expect(actionMenu.current).toEqual({ target, at: { x: 12, y: 14 }, held: true });
	});

	it('opens nothing for a hold the browser takes over before it completes', () => {
		attached(contextMenu);
		el.dispatchEvent(
			new PointerEvent('pointerdown', {
				pointerId: 3,
				pointerType: 'touch',
				isPrimary: true,
				clientX: 12,
				clientY: 14,
				bubbles: true
			})
		);
		vi.advanceTimersByTime(300);
		el.dispatchEvent(finger('pointercancel'));
		vi.advanceTimersByTime(300);
		expect(actionMenu.current).toBeNull();
	});

	it('opens nothing where the hold means something else, and leaves its browser menu to it', () => {
		attached(contextMenuWithoutHold);
		el.dispatchEvent(finger('pointerdown'));
		vi.advanceTimersByTime(450);
		expect(send(rightClick(0))).toBe(false);
		expect(actionMenu.current).toBeNull();
	});
});
