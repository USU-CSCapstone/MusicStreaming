<script lang="ts">
	// ⋯, which opens a target's actions beside itself, and closes them when pressed again.
	import { actionMenu } from '$lib/actions/menu.svelte';
	import { labelOf, type Target } from '$lib/actions/target';
	import Icon from '../Icon.svelte';

	let {
		target,
		label
	}: {
		target: Target;
		/** Its name, where `Actions for` the target's label would not do. */
		label?: string;
	} = $props();

	let button = $state<HTMLButtonElement>();
	const open = $derived(!!button && actionMenu.isOpenAt(button));
</script>

<button
	bind:this={button}
	type="button"
	class="more"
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

	.more:hover,
	.more.open {
		background: var(--surface-hover);
		color: var(--text);
	}
</style>
