import type { Attachment } from 'svelte/attachments';

export type PointerDragHandlers = {
	/** The pointer went down on the element. */
	onstart?: () => void;
	/** The pointer moved to `dx`, `dy` from where it went down. */
	onmove: (dx: number, dy: number) => void;
	/** The pointer was released (or the browser took it back) at `dx`, `dy` from where it went down. */
	onend: (dx: number, dy: number) => void;
};

/**
 * Reports a drag that starts on the element: the pointer is captured, so the drag follows it
 * outside the element, and each report is its distance from where it went down. Only the
 * primary button or touch starts a drag. This is pointer movement; `dragging.ts` is HTML
 * drag-and-drop.
 */
export function pointerDrag({
	onstart,
	onmove,
	onend
}: PointerDragHandlers): Attachment<HTMLElement> {
	return (el) => {
		let from: { id: number; x: number; y: number } | null = null;

		const offset = (e: PointerEvent): [number, number] => [
			e.clientX - from!.x,
			e.clientY - from!.y
		];
		const down = (e: PointerEvent) => {
			if (from || !e.isPrimary || e.button !== 0) return;
			e.preventDefault();
			el.setPointerCapture(e.pointerId);
			from = { id: e.pointerId, x: e.clientX, y: e.clientY };
			onstart?.();
		};
		const move = (e: PointerEvent) => {
			if (from?.id === e.pointerId) onmove(...offset(e));
		};
		const end = (e: PointerEvent) => {
			if (from?.id !== e.pointerId) return;
			const [dx, dy] = offset(e);
			from = null;
			onend(dx, dy);
		};

		el.addEventListener('pointerdown', down);
		el.addEventListener('pointermove', move);
		el.addEventListener('pointerup', end);
		el.addEventListener('pointercancel', end);
		return () => {
			el.removeEventListener('pointerdown', down);
			el.removeEventListener('pointermove', move);
			el.removeEventListener('pointerup', end);
			el.removeEventListener('pointercancel', end);
		};
	};
}
