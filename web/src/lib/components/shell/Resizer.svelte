<script lang="ts">
	import { pointerDrag } from '$lib/pointer-drag';

	// The edge of a column that its width is dragged or stepped by. A drag reports the size under
	// the pointer through `onpreview`, for the caller to move only the column's edge, and the final
	// size through `onresize` once the drag is over, even when it ended where it began: that is
	// where the page is meant to reflow and the size kept. Home and End go to `min` and `max`.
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
		/** Which edge of the column this is: its `end` grows when dragged right, its `start` when dragged left. */
		side: 'start' | 'end';
		/** The size a key step of `delta` px leads to from `size`, for a column whose steps are not even. */
		step?: (size: number, delta: number) => number;
		onpreview: (px: number) => void;
		onresize: (px: number) => void;
	} = $props();

	const STEP = 16;
	const direction = $derived(side === 'end' ? 1 : -1);
	const clamp = (px: number) => Math.min(max, Math.max(min, Math.round(px)));

	let from = 0;

	function onkeydown(e: KeyboardEvent) {
		const size = keyTarget(e.key);
		if (size === undefined) return;
		e.preventDefault();
		if (size !== value) onresize(size);
	}

	function keyTarget(key: string): number | undefined {
		if (key === 'Home') return min;
		if (key === 'End') return max;
		if (key !== 'ArrowLeft' && key !== 'ArrowRight') return undefined;
		const grows = (key === 'ArrowRight') === (side === 'end');
		return clamp(step(value, grows ? STEP : -STEP));
	}
</script>

<!-- A separator that can be focused and moved is a widget; Svelte sees only a static role. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
	class="resizer"
	class:start={side === 'start'}
	role="separator"
	aria-orientation="vertical"
	aria-label={label}
	aria-valuenow={value}
	aria-valuemin={min}
	aria-valuemax={max}
	tabindex="0"
	{onkeydown}
	{@attach pointerDrag({
		onstart: () => (from = value),
		onmove: (dx) => onpreview(clamp(from + direction * dx)),
		onend: (dx) => onresize(clamp(from + direction * dx))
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
	.resizer:hover,
	.resizer:focus-visible {
		background: color-mix(in oklch, var(--accent) 40%, transparent);
	}
</style>
