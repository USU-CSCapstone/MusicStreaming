<script lang="ts">
	import { tick, untrack } from 'svelte';

	// A title edited in place: pressed, it becomes a field holding the title, which Enter or
	// leaving it saves and Escape gives up; Enter and Escape give focus back to the title. An empty
	// title is not saved.
	let {
		title,
		label,
		onsave,
		editing = $bindable(false)
	}: {
		title: string;
		/** Names the field, such as "Playlist title". */
		label: string;
		onsave: (title: string) => void;
		/** Whether the field is shown; set to start with it, focused and its text selected. */
		editing?: boolean;
	} = $props();

	let input: HTMLInputElement | undefined;
	/** The press that put the title back: focus returns to it. */
	let button = $state<HTMLButtonElement>();

	/** Fills the field with the title as it opens, and selects it to be typed over. */
	function start(el: HTMLInputElement) {
		input = el;
		el.value = untrack(() => title);
		el.focus();
		el.select();
	}

	/** Closes the field, saving what it holds if `save`; focus returns to the title if `refocus`. */
	async function finish(save: boolean, refocus: boolean) {
		if (!editing) return;
		const named = input?.value.trim() ?? '';
		editing = false;
		if (save && named && named !== title) onsave(named);
		await tick();
		if (refocus) button?.focus();
	}

	function onkeydown(e: KeyboardEvent) {
		// An Enter that accepts an input method's candidate is not the user's.
		if (e.isComposing) return;
		if (e.key === 'Enter') {
			e.preventDefault();
			void finish(true, true);
		} else if (e.key === 'Escape') {
			// Only the field's: nothing else closes on it.
			e.preventDefault();
			e.stopPropagation();
			void finish(false, true);
		}
	}
</script>

{#if editing}
	<input {@attach start} aria-label={label} {onkeydown} onblur={() => finish(true, false)} />
{:else}
	<button bind:this={button} type="button" title="Rename" onclick={() => (editing = true)}
		>{title}</button
	>
{/if}

<style>
	button,
	input {
		margin: 0 -6px;
		padding: 0 6px;
		border: 0;
		border-radius: var(--radius-s);
		background: none;
		color: inherit;
		font: inherit;
		letter-spacing: inherit;
		line-height: inherit;
		text-align: start;
	}

	button {
		cursor: text;
		overflow-wrap: anywhere;
	}

	button:hover {
		background: var(--fill-hover);
	}

	button:focus-visible,
	input:focus-visible {
		outline: var(--focus-ring);
	}

	input {
		width: min(100%, 24ch);
		min-width: 0;
		background: var(--fill);
	}
</style>
