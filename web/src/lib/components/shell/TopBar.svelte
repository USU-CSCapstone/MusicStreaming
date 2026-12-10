<script lang="ts">
	import { on } from 'svelte/events';
	import { palette } from '$lib/search/palette.svelte';
	import Icon from '../Icon.svelte';
	import AccountMenu from './AccountMenu.svelte';

	// Where the Navigation API exists the window says whether there is anywhere to go; elsewhere
	// that cannot be known, so both buttons stay enabled.
	const navigation = typeof window !== 'undefined' ? window.navigation : undefined;
	let canGoBack = $state(navigation?.canGoBack ?? true);
	let canGoForward = $state(navigation?.canGoForward ?? true);

	$effect(() => {
		if (!navigation) return;
		return on(navigation, 'currententrychange', () => {
			canGoBack = navigation.canGoBack;
			canGoForward = navigation.canGoForward;
		});
	});
</script>

<header>
	<button
		type="button"
		aria-label="Back"
		title="Back"
		disabled={!canGoBack}
		onclick={() => history.back()}
	>
		<Icon name="back" size={18} />
	</button>
	<button
		type="button"
		aria-label="Forward"
		title="Forward"
		disabled={!canGoForward}
		onclick={() => history.forward()}
	>
		<Icon name="forward" size={18} />
	</button>
	<!-- Drawn as a field, but a button: it opens the search palette, which holds the field. -->
	<button
		type="button"
		class="search"
		aria-label="Search the library"
		aria-haspopup="dialog"
		aria-keyshortcuts="/ Control+K Meta+K"
		onclick={() => palette.show()}
	>
		<Icon name="search" size={16} />
		<span>Search</span>
	</button>
	<div class="account"><AccountMenu /></div>
</header>

<style>
	/* Above the page, which it does not scroll with. */
	header {
		position: relative;
		z-index: var(--z-panel);
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-6) 0;
	}

	button {
		display: grid;
		place-items: center;
		flex: none;
		width: 36px;
		height: 36px;
		border: 0;
		border-radius: 50%;
		background: transparent;
		color: var(--text-muted);
		cursor: pointer;
	}

	button:hover:not(:disabled) {
		background: var(--surface-hover);
		color: var(--text);
	}

	button:disabled {
		opacity: 0.4;
		cursor: default;
	}

	button:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}

	.search {
		display: flex;
		flex: 1;
		gap: var(--space-2);
		justify-content: flex-start;
		max-width: 520px;
		width: auto;
		margin-inline-start: var(--space-2);
		padding: 0 var(--space-3);
		border-radius: var(--radius-m);
		background: var(--surface-2);
		font: inherit;
		text-align: start;
	}

	.account {
		margin-inline-start: auto;
	}
</style>
