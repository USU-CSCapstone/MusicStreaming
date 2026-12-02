<script lang="ts">
	// The accent Play at the head of what it plays: a detail page, or a search's top result.
	import Icon from './Icon.svelte';

	let {
		onclick,
		label,
		busy = false
	}: {
		onclick: () => void;
		/** What it plays, for a screen reader, where the button's place does not say. */
		label?: string;
		/** Starting to play, so a second press would do nothing. */
		busy?: boolean;
	} = $props();
</script>

<button type="button" aria-label={label} disabled={busy} {onclick}>
	<Icon name="play" size={16} /> Play
</button>

<style>
	button {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		height: 38px;
		padding: 0 var(--space-5) 0 var(--space-4);
		border: 0;
		border-radius: 19px;
		background: var(--accent);
		color: var(--accent-text);
		font-weight: 600;
		cursor: pointer;
	}

	button:hover {
		filter: brightness(1.08);
	}

	button:disabled {
		cursor: progress;
		opacity: 0.7;
	}
</style>
