<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { containerOf, scopeParams } from '$lib/search-scope';
	import { inSection, librarySections } from '$lib/sections';
	import { inSettings } from '$lib/settings/sections';
	import Avatar from '../Avatar.svelte';
	import Icon from '../Icon.svelte';

	// The phone's four tabs: Home, Search, Library and the account's page. Search from a
	// container's page offers to keep to it, as the top bar's field does on wider screens
	// (`requirements/search.md` §5). Library is current on the destinations it lists, so a phone
	// that opened Albums from it still sees where it is.
	const route = $derived(page.route.id);
	const me = $derived(page.data.me);

	const searchHref = $derived.by(() => {
		const scope = scopeParams(containerOf(route, page.params), false);
		const query = new URLSearchParams(scope).toString();
		return query ? `${resolve('/search')}?${query}` : resolve('/search');
	});
	const inLibrary = $derived(
		route === '/library' ||
			route?.startsWith('/tags') === true ||
			librarySections.some((s) => inSection(route, s))
	);

	const tabs = $derived([
		{ href: resolve('/'), label: 'Home', icon: 'home' as const, active: route === '/' },
		{ href: searchHref, label: 'Search', icon: 'search' as const, active: route === '/search' },
		{ href: resolve('/library'), label: 'Library', icon: 'library' as const, active: inLibrary }
	]);
	const accountActive = $derived(route === '/me' || inSettings(route));
</script>

<nav aria-label="Tabs">
	{#each tabs as t (t.label)}
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved above -->
		<a href={t.href} class:active={t.active} aria-current={t.active ? 'page' : undefined}>
			<Icon name={t.icon} size={22} on={t.active} />
			<span>{t.label}</span>
		</a>
	{/each}
	{#if me}
		<a
			href={resolve('/me')}
			class:active={accountActive}
			aria-label="Account: {me.displayName}"
			aria-current={accountActive ? 'page' : undefined}
		>
			<span class="ring"><Avatar name={me.displayName} size={28} /></span>
		</a>
	{/if}
</nav>

<style>
	nav {
		display: grid;
		grid-auto-flow: column;
		grid-auto-columns: minmax(0, 1fr);
		padding-bottom: env(safe-area-inset-bottom);
		background: var(--material-chrome);
		border-top: 1px solid var(--material-edge);
	}

	a {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 3px;
		min-width: 0;
		height: 60px;
		color: var(--muted);
		font-size: 11px;
		font-weight: 500;
	}

	a:hover {
		text-decoration: none;
	}

	/* The current tab is the accent's, not only a shade brighter than the rest. */
	a.active {
		color: var(--accent);
		font-weight: 600;
	}

	/* The avatar has no label to colour: a ring marks it, which forced colours keep. */
	.ring {
		display: grid;
		border-radius: 50%;
	}

	a.active .ring {
		outline: 2px solid var(--text);
		outline-offset: 2px;
	}
</style>
