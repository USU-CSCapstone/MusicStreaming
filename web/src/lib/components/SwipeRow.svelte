<script module lang="ts">
	import type { Action, ActionId } from '$lib/actions/registry';
	import type { IconName } from './Icon.svelte';

	/**
	 * What swiping a row one way does, named and drawn behind the row as it moves; one that takes
	 * something away is drawn in the danger colour.
	 */
	export type SwipeAction = { label: string; icon: IconName; run: () => void; danger?: boolean };

	/** The actions that take something away, whose swipe is drawn in the danger colour. */
	const DESTRUCTIVE: ReadonlySet<ActionId> = new Set([
		'removeFromQueue',
		'removeFromHistory',
		'removeFromPlaylist',
		'deletePlaylist'
	]);

	/**
	 * The swipe for action `id` of a row's `actions`, named and drawn as its menu shows it, so
	 * every swipe is also in the menu; none if the row does not offer it.
	 */
	export function swipeOf(actions: Action[], id: ActionId): SwipeAction | undefined {
		const action = actions.find((a) => a.id === id);
		if (!action?.run) return undefined;
		const { label, icon, run } = action;
		return { label, icon, run, ...(DESTRUCTIVE.has(id) && { danger: true }) };
	}
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import { swipe, THRESHOLD } from '$lib/swipe';
	import Icon from './Icon.svelte';

	// A row a finger swipes across: it follows the finger toward a side that has an action, with
	// the action uncovered behind it, and once let go slides back, doing the action if it went far
	// enough. A mouse or pen leaves it alone, so it is the row as it is without touch.

	let {
		left,
		right,
		children
	}: {
		/** What a leftward swipe does. */
		left?: SwipeAction;
		/** What a rightward swipe does. */
		right?: SwipeAction;
		children: Snippet;
	} = $props();

	/** How far across the row is, rightward positive. */
	let dx = $state(0);
	/** Whether a finger holds the row, so it follows without easing. */
	let held = $state(false);
	/** The way the row last moved, whose action stays behind it as it slides back; none before. */
	let side = $state<'left' | 'right' | null>(null);
	const shown = $derived(side === 'left' ? left : side === 'right' ? right : undefined);

	function onmove(by: number) {
		held = true;
		if (by !== 0) side = by < 0 ? 'left' : 'right';
		// Toward a side with nothing to do, the row stays put.
		dx = (by < 0 ? left : right) ? by : 0;
	}

	function settle() {
		held = false;
		dx = 0;
	}

	function onswipe(direction: 'left' | 'right') {
		settle();
		(direction === 'left' ? left : right)?.run();
	}
</script>

<div class="swipe" {@attach swipe({ onmove, onswipe, oncancel: settle })}>
	{#if shown}
		<div
			class="behind {side}"
			class:danger={shown.danger}
			class:held
			class:armed={Math.abs(dx) >= THRESHOLD}
			style:width="{Math.abs(dx)}px"
			aria-hidden="true"
		>
			<Icon name={shown.icon} size={20} />
			<span>{shown.label}</span>
		</div>
	{/if}
	<div class="front" class:held style:translate={dx ? `${dx}px 0` : undefined}>
		{@render children()}
	</div>
</div>

<style>
	/* Fills the row it is in, and keeps a row swiped off its side from widening the page. */
	.swipe {
		position: relative;
		height: 100%;
		overflow-x: clip;
	}

	.front {
		height: 100%;
		transition: translate 0.2s ease-out;
	}

	/* The strip the row uncovers as it moves, on the side it moves away from. */
	.behind {
		position: absolute;
		inset-block: 0;
		display: flex;
		align-items: center;
		gap: var(--space-2);
		overflow: hidden;
		border-radius: var(--radius-m);
		background: var(--accent-wash);
		color: var(--text);
		font-size: 14px;
		font-weight: 500;
		white-space: nowrap;
		transition: width 0.2s ease-out;
	}

	.behind.right {
		left: 0;
	}

	.behind.left {
		right: 0;
		flex-direction: row-reverse;
	}

	/* The icon leads from the row's edge; the strip clips what does not fit yet. */
	.behind > :global(*) {
		flex-shrink: 0;
	}

	.behind.right > :global(:first-child) {
		margin-left: var(--space-3);
	}

	.behind.left > :global(:first-child) {
		margin-right: var(--space-3);
	}

	/* Far enough that letting go does it. */
	.behind.armed {
		background: var(--accent);
		color: var(--on-accent);
	}

	/* Taking something away is red from the first pixel, and solid once letting go would do it. The
	   label stays `--text`, which reads over the tint wherever the row sits. */
	.behind.danger {
		background: color-mix(in oklch, var(--danger) 18%, transparent);
	}

	.behind.danger.armed {
		background: var(--danger);
		color: var(--on-accent);
	}

	.held {
		transition: none;
	}

	@media (prefers-reduced-motion: reduce) {
		.front,
		.behind {
			transition: none;
		}
	}
</style>
