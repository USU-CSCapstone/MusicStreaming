<script lang="ts">
	import { pointerDrag } from '$lib/pointer-drag';

	// The edge of a column, or the corner of a square, that its size is dragged or stepped by. A
	// drag reports the size under the pointer through `onpreview`, for the caller to move only
	// that edge, and the final size through `onresize` once the drag is over, even when it ended
	// where it began: that is where the page is meant to reflow and the size kept. Home and End
	// go to `min` and `max`.
	type Side = 'start' | 'end' | 'corner';

	/** The keys that grow, and those that shrink, what each side is the handle of. */
	const GROW_KEYS: Record<Side, string[]> = {
		end: ['ArrowRight'],
		start: ['ArrowLeft'],
		corner: ['ArrowRight', 'ArrowUp']
	};
	const SHRINK_KEYS: Record<Side, string[]> = {
		end: ['ArrowLeft'],
		start: ['ArrowRight'],
		corner: ['ArrowLeft', 'ArrowDown']
	};
	let {
		label,
		value,
		min,
		max,
		side,
		step = (size, delta) => size + delta,
		onpreview,
		onresize
	}: {
		label: string;
		/** The column's size now, before any drag. */
		value: number;
		min: number;
		max: number;
		/**
		 * Which handle this is: a column's `end` grows when dragged right, its `start` when dragged
		 * left, and a `corner` (a square's top right) by the larger of its rightward and upward drag.
		 */
		side: Side;
		/** The size a key step of `delta` px leads to from `size`, for a column whose steps are not even. */
		step?: (size: number, delta: number) => number;
		onpreview: (px: number) => void;
		onresize: (px: number) => void;
	} = $props();

	const STEP = 16;
	const clamp = (px: number) => Math.min(max, Math.max(min, Math.round(px)));

	let from = 0;

	function onkeydown(e: KeyboardEvent) {
		const size = keyTarget(e.key);
		if (size === undefined) return;
		e.preventDefault();
		if (size !== value) onresize(size);
	}

	/** How far a drag of `dx`, `dy` from where it began makes the size grow. */
	function growth(dx: number, dy: number) {
		if (side === 'corner') return Math.max(dx, -dy);
		return side === 'end' ? dx : -dx;
	}

	function keyTarget(key: string): number | undefined {
		if (key === 'Home') return min;
		if (key === 'End') return max;
		if (GROW_KEYS[side].includes(key)) return clamp(step(value, STEP));
		if (SHRINK_KEYS[side].includes(key)) return clamp(step(value, -STEP));
		return undefined;
	}
</script>

<!-- A separator that can be focused and moved is a widget; Svelte sees only a static role. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
	class="resizer"
	class:start={side === 'start'}
	class:corner={side === 'corner'}
	role="separator"
	aria-orientation={side === 'corner' ? undefined : 'vertical'}
	aria-label={label}
	aria-valuenow={value}
	aria-valuemin={min}
	aria-valuemax={max}
	tabindex="0"
	{onkeydown}
	{@attach pointerDrag({
		onstart: () => (from = value),
		onmove: (dx, dy) => onpreview(clamp(from + growth(dx, dy))),
		onend: (dx, dy) => onresize(clamp(from + growth(dx, dy)))
	})}
></div>

<style>
	.resizer {
		position: absolute;
		inset-block: 0;
		inset-inline-end: -4px;
		inline-size: 8px;
		cursor: col-resize;
		touch-action: none;
	}
	.resizer.start {
		inset-inline-end: auto;
		inset-inline-start: -4px;
	}
	/* The top right corner of the positioned box it is in. */
	.resizer.corner {
		inset-block: 0 auto;
		inset-inline: auto 0;
		inline-size: 22px;
		block-size: 22px;
		cursor: nesw-resize;
	}
	/* A column's edge shows by its own border, which whoever places this draws stronger while it is
	   pointed at, dragged or focused (`Shell`): that follows the column's rounded corners. */
	.resizer:not(.corner):focus-visible {
		outline: none;
	}
	.resizer.corner:hover,
	.resizer.corner:focus-visible {
		background: color-mix(in oklch, var(--accent) 40%, transparent);
	}
</style>
