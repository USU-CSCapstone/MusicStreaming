<script lang="ts">
	import { page } from '$app/state';
	import Icon from '$lib/components/Icon.svelte';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import { groupsFor } from '$lib/settings/sections';

	const groups = $derived(groupsFor(page.data.me?.role ?? 'user'));
</script>

<svelte:head><title>Settings · Jewelcase</title></svelte:head>

<PageHeader title="Settings" />
{#each groups as group (group.label)}
	<section>
		<h2>{group.label}</h2>
		<ul>
			{#each group.sections as s (s.id)}
				<li>
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in `SETTINGS` -->
					<a href={s.href}><Icon name={s.icon} size={18} />{s.label}</a>
				</li>
			{/each}
		</ul>
	</section>
{/each}

<style>
	section {
		max-width: 640px;
		margin-bottom: var(--space-5);
	}

	h2 {
		margin: 0 0 var(--space-2);
		font-size: 14px;
		color: var(--text-muted);
	}

	ul {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	a {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: 44px;
		padding: 0 var(--space-3);
		border-radius: var(--radius-m);
		color: var(--text);
		font-weight: 500;
	}

	a:hover {
		background: var(--surface-hover);
		text-decoration: none;
	}
</style>
