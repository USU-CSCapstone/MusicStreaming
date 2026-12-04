<script lang="ts">
	// ⋯ beside a detail page's Play, on a card, and on a search's top result, which opens the actions
	// for what it stands for: queue it, add it to a playlist, or download it as `pin` says, and for
	// one song like or hide it.
	import type { Adding } from '$lib/adding.svelte';
	import type { TrackSummary } from '$lib/api/types';
	import type { PinKind } from '$lib/catalog/protocol';
	import AddToPlaylistMenu from './AddToPlaylistMenu.svelte';
	import Icon from './Icon.svelte';

	let {
		what,
		song,
		pin
	}: {
		what: Adding;
		/** The one song `what` is, which the menu also offers to like and hide. */
		song?: TrackSummary;
		/** The album, artist or playlist `what` is, which the menu also offers to download. */
		pin?: { kind: PinKind; id: string };
	} = $props();

	let button = $state<HTMLButtonElement>();
	let open = $state(false);

	/** Focus goes back to the button. */
	function close() {
		open = false;
		button?.focus();
	}
</script>

<button
	bind:this={button}
	type="button"
	class:open
	aria-label="Actions for {what.label}"
	title="More actions"
	aria-haspopup="menu"
	aria-expanded={open}
	onclick={() => (open ? close() : (open = true))}
>
	<Icon name="more" size={18} />
</button>
{#if open && button}
	<AddToPlaylistMenu {what} {song} {pin} anchor={button} onclose={close} />
{/if}

<style>
	button {
		display: grid;
		place-items: center;
		width: 38px;
		height: 38px;
		border: 1px solid var(--border);
		border-radius: 50%;
		background: var(--surface);
		color: var(--text);
		cursor: pointer;
	}

	button:hover,
	button.open {
		background: var(--surface-hover);
	}
</style>
