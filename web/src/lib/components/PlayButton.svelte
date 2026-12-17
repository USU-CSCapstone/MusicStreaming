<script lang="ts">
	// The accent Play at the head of what it plays: a detail page, or a search's top result.
	import Icon from './Icon.svelte';

	let {
		onclick,
		label,
		busy = false,
		disabled = false
	}: {
		onclick: () => void;
		/** What it plays, for a screen reader, where the button's place does not say. */
		label?: string;
		/** Starting to play, so a second press would do nothing. */
		busy?: boolean;
		/** Nothing to play, such as a song whose file is gone. */
		disabled?: boolean;
	} = $props();
</script>

<button type="button" class:busy aria-label={label} disabled={busy || disabled} {onclick}>
	<Icon name="play" size={16} /> Play
</button>

<style>
	button {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		height: 38px;
		padding: 0 var(--space-5) 0 var(--space-4);
		/* Transparent, so forced colours draw the button's edge. */
		border: 1px solid transparent;
		border-radius: 19px;
		background: var(--accent);
		color: var(--on-accent);
		font-weight: 600;
		cursor: pointer;
	}

	button:hover {
		filter: brightness(1.08);
	}

	button:disabled {
		cursor: default;
		opacity: 0.5;
		filter: none;
	}

	button.busy {
		cursor: progress;
		opacity: 0.7;
	}
</style>
