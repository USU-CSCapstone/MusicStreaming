<script lang="ts">
	// A button that opens a `TagPicker` beside it, as a filter's own button does.
	import type { ComponentProps } from 'svelte';
	import TagPicker from './TagPicker.svelte';

	let {
		name,
		...picker
	}: { name: string } & Omit<ComponentProps<typeof TagPicker>, 'anchor' | 'onclose'> = $props();

	let open = $state(false);
	let button = $state<HTMLButtonElement>();
</script>

<button bind:this={button} type="button" onclick={() => (open = !open)}>{name}</button>
{#if open && button}
	<TagPicker anchor={button} onclose={() => (open = false)} {...picker} />
{/if}
