<script lang="ts">
	// ⋯, which opens a target's actions beside itself, and closes them when pressed again.
	import { actionMenu } from '$lib/actions/menu.svelte';
	import { labelOf, type Target } from '$lib/actions/target';
	import Icon from '../Icon.svelte';

	let {
		target,
		label,
		variant = 'row'
	}: {
		target: Target;
		/** Its name, where `Actions for` the target's label would not do. */
		label?: string;
		/** `row` is small and borderless, for a row's end; `outlined` is the bordered button over a card's artwork and beside a page's Play. */
		variant?: 'row' | 'outlined';
	} = $props();

	let button = $state<HTMLButtonElement>();
	const open = $derived(!!button && actionMenu.isOpenAt(button));
</script>

<button
	bind:this={button}
	type="button"
	class="more {variant}"
	class:open
	aria-label={label ?? `Actions for ${labelOf(target)}`}
	title="More actions"
	aria-haspopup="menu"
	aria-expanded={open}
	onclick={() => actionMenu.toggle(target, button!)}
>
	<Icon name="more" size={18} />
</button>

<style>
	.more {
		display: grid;
		place-items: center;
		width: 32px;
		height: 32px;
		border: 0;
		border-radius: 50%;
		background: transparent;
		color: var(--text-muted);
		cursor: pointer;
	}

	.more.outlined {
		width: 38px;
		height: 38px;
		border: 1px solid var(--border);
		background: var(--surface);
		color: var(--text);
	}

	.more:hover,
	.more.open {
		background: var(--surface-hover);
		color: var(--text);
	}
</style>
