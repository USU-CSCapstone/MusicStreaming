import type { Attachment } from 'svelte/attachments';

export type PointerDragHandlers = {
	/** The pointer went down on the element. */
	onstart?: () => void;
	/** The pointer moved to `dx`, `dy` from where it went down. */
	onmove: (dx: number, dy: number) => void;
	/**
	 * The drag is over: the pointer was released, the browser took it back, or the element went
	 * away mid-drag. `dx`, `dy` is where it last was, from where it went down.
	 */
	onend: (dx: number, dy: number) => void;
};

/**
 * Reports a drag that starts on the element: the pointer is captured, so the drag follows it
 * outside the element, and each report is its distance from where it went down. Only the
 * primary button or touch starts a drag, and one in progress always ends, even if the element
 * is removed first. This is pointer movement; `dragging.ts` is HTML drag-and-drop.
 */
export function pointerDrag({
	onstart,
	onmove,
	onend
}: PointerDragHandlers): Attachment<HTMLElement> {
	return (el) => {
		let from: { id: number; x: number; y: number; dx: number; dy: number } | null = null;

		const offset = (e: PointerEvent): [number, number] => [
			e.clientX - from!.x,
			e.clientY - from!.y
		];
		const finish = () => {
			const { dx, dy } = from!;
			from = null;
			onend(dx, dy);
		};
		const down = (e: PointerEvent) => {
			if (from || !e.isPrimary || e.button !== 0) return;
			e.preventDefault();
			el.setPointerCapture(e.pointerId);
			from = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dy: 0 };
			onstart?.();
		};
		const move = (e: PointerEvent) => {
			if (from?.id !== e.pointerId) return;
			[from.dx, from.dy] = offset(e);
			onmove(from.dx, from.dy);
		};
		const end = (e: PointerEvent) => {
			if (from?.id !== e.pointerId) return;
			[from.dx, from.dy] = offset(e);
			finish();
		};

		el.addEventListener('pointerdown', down);
		el.addEventListener('pointermove', move);
		el.addEventListener('pointerup', end);
		el.addEventListener('pointercancel', end);
		return () => {
			if (from) finish();
			el.removeEventListener('pointerdown', down);
			el.removeEventListener('pointermove', move);
			el.removeEventListener('pointerup', end);
			el.removeEventListener('pointercancel', end);
		};
	};
}
