import { cdp } from 'vitest/browser';

/**
 * A real mouse event at (`x`, `y`) in the test page's own coordinates, as `getBoundingClientRect`
 * gives them. The test page is an iframe that may be scaled, so the position is mapped to where
 * the browser sees it.
 */
export function mouse(type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', x: number, y: number) {
	const frame = window.frameElement?.getBoundingClientRect();
	const scale = frame ? frame.width / innerWidth : 1;
	return cdp().send('Input.dispatchMouseEvent', {
		type,
		x: (frame?.x ?? 0) + x * scale,
		y: (frame?.y ?? 0) + y * scale,
		button: 'left',
		buttons: type === 'mouseReleased' ? 0 : 1,
		clickCount: 1
	});
}
