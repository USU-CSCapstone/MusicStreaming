<script lang="ts">
	import { palette } from '$lib/search/palette.svelte';
	import Icon from '../Icon.svelte';
	import AccountMenu from './AccountMenu.svelte';

	// Search and the account; going back and forward is the browser's.
</script>

<header>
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
		padding: var(--space-2) var(--space-6);
	}

	.search {
		display: flex;
		flex: 1;
		align-items: center;
		gap: var(--space-2);
		max-width: 520px;
		height: 36px;
		padding: 0 var(--space-3);
		border: 0;
		border-radius: var(--radius-m);
		background: var(--fill);
		color: var(--muted);
		font: inherit;
		text-align: start;
		cursor: pointer;
	}

	.search:hover {
		background: var(--fill-hover);
		color: var(--text);
	}

	.search:focus-visible {
		outline: var(--focus-ring);
		outline-offset: -2px;
	}

	.account {
		margin-inline-start: auto;
	}
</style>
