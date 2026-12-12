import { cdp } from 'vitest/browser';

/**
 * Where (`x`, `y`) in the test page's own coordinates, as `getBoundingClientRect` gives them, is
 * to the browser. The test page is an iframe that may be scaled.
 */
function inBrowser(x: number, y: number) {
	const frame = window.frameElement?.getBoundingClientRect();
	const scale = frame ? frame.width / innerWidth : 1;
	return { x: (frame?.x ?? 0) + x * scale, y: (frame?.y ?? 0) + y * scale };
}

/** A real mouse event at (`x`, `y`) in the test page's own coordinates. */
export function mouse(type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', x: number, y: number) {
	return cdp().send('Input.dispatchMouseEvent', {
		type,
		...inBrowser(x, y),
		button: 'left',
		buttons: type === 'mouseReleased' ? 0 : 1,
		clickCount: 1
	});
}

/** A real finger's tap at (`x`, `y`) in the test page's own coordinates. */
export async function tap(x: number, y: number) {
	await cdp().send('Input.dispatchTouchEvent', {
		type: 'touchStart',
		touchPoints: [inBrowser(x, y)]
	});
	await cdp().send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
