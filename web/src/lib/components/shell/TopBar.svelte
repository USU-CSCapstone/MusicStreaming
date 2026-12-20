<script lang="ts">
	import AccountLink from '../AccountLink.svelte';
	import SearchBox from '../SearchBox.svelte';

	// Search and the account; going back and forward is the browser's.
</script>

<header>
	<div class="search"><SearchBox /></div>
	<div class="account"><AccountLink /></div>
</header>

<style>
	/* Above the page, which it does not scroll with; above it in stacking too, so the recent
	   searches open over the page. */
	header {
		position: relative;
		z-index: var(--z-panel);
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-6);
	}

	.search {
		flex: 1;
		max-width: 520px;
	}

	.account {
		margin-inline-start: auto;
	}
</style>
