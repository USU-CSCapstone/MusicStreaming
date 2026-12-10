<script lang="ts">
	import { page } from '$app/state';
	import { connectivity } from '$lib/connectivity.svelte';
	import { plural } from '$lib/format';
	import { inSettings } from '$lib/settings/sections';
	import SettingsNav from '../settings/SettingsNav.svelte';
	import LibraryNav from './LibraryNav.svelte';
	import SidebarPlaylists from './SidebarPlaylists.svelte';

	// The library's destinations, the user's playlists, and at its foot the library's name; under
	// the settings, their sections in place of all that. As the rail it holds icons and covers only.
	let { rail = false }: { rail?: boolean } = $props();

	const library = $derived(page.data.library);
</script>

<div class="sidebar" class:rail>
	<div class="brand">
		<span class="logo" aria-hidden="true"></span>
		<span class:visually-hidden={rail}>Jewelcase</span>
	</div>
	{#if inSettings(page.route.id)}
		<SettingsNav {rail} />
	{:else}
		<nav aria-label="Library">
			<LibraryNav {rail} />
			{#if library}
				<hr />
				<SidebarPlaylists library={library.id} {rail} />
			{/if}
			{#if library && !rail}
				<footer class="muted">
					<span class="name">{library.name}</span>
					<!-- The scan is the server's to say, so a device that cannot ask says so. -->
					<span>
						{plural(library.trackCount, 'song')}{connectivity.state !== 'online'
							? ' · scan status unavailable offline'
							: library.scanning
								? ' · scanning'
								: ''}
					</span>
				</footer>
			{/if}
		</nav>
	{/if}
</div>

<style>
	.sidebar {
		display: flex;
		flex-direction: column;
		box-sizing: border-box;
		flex: 1 1 auto;
		min-height: 0;
		padding: var(--space-3) var(--space-2);
	}

	nav {
		display: flex;
		flex-direction: column;
		gap: 2px;
		flex: 1 1 auto;
		min-height: 0;
		/* A short sidebar scrolls as a whole, as the playlists keep a floor and scroll inside it. */
		overflow: hidden auto;
		scrollbar-width: none;
	}

	.rail {
		padding: 6px;
	}

	.brand {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		height: 40px;
		padding: 0 var(--space-3);
		margin-bottom: 8px;
		font-size: 16px;
		font-weight: 700;
		letter-spacing: -0.01em;
	}

	.rail .brand {
		justify-content: center;
		padding: 0;
	}

	.logo {
		flex: none;
		width: 26px;
		height: 26px;
		border-radius: 8px;
		background: var(--accent);
	}

	hr {
		flex: none;
		width: 100%;
		height: 1px;
		margin: var(--space-2) 0;
		border: 0;
		background: var(--line);
	}

	footer {
		margin-top: auto;
		display: flex;
		flex-direction: column;
		padding: var(--space-2) var(--space-3) 0;
		font-size: 12px;
	}

	.name {
		font-weight: 600;
	}
</style>
