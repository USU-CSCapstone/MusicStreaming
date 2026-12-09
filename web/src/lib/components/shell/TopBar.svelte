<script lang="ts">
	import { on } from 'svelte/events';
	import AccountLink from '../AccountLink.svelte';
	import Icon from '../Icon.svelte';
	import SearchBox from '../SearchBox.svelte';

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
	<div class="search"><SearchBox /></div>
	<div class="account"><AccountLink /></div>
</header>

<style>
	/* Above the page, which it does not scroll with; above it in stacking too, so the recent
	   searches open over the page. */
	header {
		position: relative;
		z-index: var(--z-sticky);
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
		flex: 1;
		max-width: 520px;
		margin-inline-start: var(--space-2);
	}

	.account {
		margin-inline-start: auto;
	}
</style>
