<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { activeSection, groupsFor } from '$lib/settings/sections';
	import NavLink from '../shell/NavLink.svelte';

	// The settings' sections for the signed-in role, in place of the library's navigation. As part
	// of the rail it draws icons with the labels hidden.
	let { rail = false }: { rail?: boolean } = $props();

	const groups = $derived(groupsFor(page.data.me?.role ?? 'user'));
	const active = $derived(activeSection(page.route.id));
</script>

<nav aria-label="Settings">
	<NavLink href={resolve('/albums')} icon="back" label="Back to library" {rail} />
	{#each groups as group (group.label)}
		<section>
			<h2 class:visually-hidden={rail}>{group.label}</h2>
			<ul>
				{#each group.sections as s (s.id)}
					<li>
						<NavLink href={s.href} icon={s.icon} label={s.label} active={s === active} {rail} />
					</li>
				{/each}
			</ul>
		</section>
	{/each}
</nav>

<style>
	nav {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		flex: 1 1 auto;
		min-height: 0;
		overflow: hidden auto;
		scrollbar-width: none;
	}

	h2 {
		margin: var(--space-3) 0 var(--space-1);
		padding: 0 var(--space-3);
		color: var(--text-muted);
		font-size: 12px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	ul {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
</style>
