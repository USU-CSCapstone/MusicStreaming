<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { connectivity } from '$lib/connectivity.svelte';
	import { plural } from '$lib/format';
	import { inSettings } from '$lib/settings/sections';
	import type { IconName } from '../Icon.svelte';
	import SettingsNav from '../settings/SettingsNav.svelte';
	import LibraryNav from './LibraryNav.svelte';
	import NavLink from './NavLink.svelte';
	import SidebarPlaylists from './SidebarPlaylists.svelte';

	// The library's destinations, the user's playlists, and at its foot the admin links and the
	// library's name; under the settings, their sections in place of all that. As the rail it
	// holds icons and covers only.
	type AdminLink = { route: string; href: string; icon: IconName; label: string; ownerOnly?: true };
	const ADMIN: AdminLink[] = [
		{
			route: '/admin/libraries',
			href: resolve('/admin/libraries'),
			icon: 'folder',
			label: 'Libraries'
		},
		{ route: '/admin/accounts', href: resolve('/admin/accounts'), icon: 'user', label: 'Accounts' },
		{ route: '/admin/invites', href: resolve('/admin/invites'), icon: 'plus', label: 'Invites' },
		{
			route: '/admin/audit',
			href: resolve('/admin/audit'),
			icon: 'list',
			label: 'Audit log',
			ownerOnly: true
		},
		{ route: '/admin/plugins', href: resolve('/admin/plugins'), icon: 'plugin', label: 'Plugins' }
	];

	let { rail = false }: { rail?: boolean } = $props();

	const library = $derived(page.data.library);
	// Libraries and plugins are administered, so only admins and the owner see them
	// (`requirements/users.md` §1); the audit log is the owner's alone (§8).
	const admin = $derived(page.data.me !== null && page.data.me.role !== 'user');
	const owner = $derived(page.data.me?.role === 'owner');
	const adminLinks = $derived(ADMIN.filter((link) => owner || !link.ownerOnly));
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
			{#if admin}
				<ul class="foot">
					{#each adminLinks as link (link.route)}
						<li>
							<NavLink
								href={link.href}
								icon={link.icon}
								label={link.label}
								active={page.route.id?.startsWith(link.route) ?? false}
								{rail}
							/>
						</li>
					{/each}
				</ul>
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

	.foot {
		list-style: none;
		margin: auto 0 0;
		padding: var(--space-2) 0 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
		flex: none;
	}

	footer {
		margin-top: auto;
		display: flex;
		flex-direction: column;
		padding: var(--space-2) var(--space-3) 0;
		font-size: 12px;
	}

	.foot + footer {
		margin-top: 0;
	}

	.name {
		font-weight: 600;
	}
</style>
