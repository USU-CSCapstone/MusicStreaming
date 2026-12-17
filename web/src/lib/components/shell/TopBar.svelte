<script lang="ts">
	import SearchBox from '../SearchBox.svelte';
	import AccountMenu from './AccountMenu.svelte';

	// The search box, which searches on the search page as the user types, and the account; going
	// back and forward is the browser's.
</script>

<header>
	<div class="search"><SearchBox /></div>
	<div class="account"><AccountMenu /></div>
</header>

<style>
	/* Above the page, which it does not scroll with, and in the room between the sidebar and the
	   panel, which the page runs under. */
	header {
		position: relative;
		z-index: var(--z-panel);
		display: flex;
		align-items: center;
		gap: var(--space-2);
		margin-inline: var(--room-start) var(--room-end);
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
