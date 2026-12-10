<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { inSection, type Section, sections as allSections } from '$lib/sections';
	import { tagTypePlural } from '$lib/tags';
	import NavLink from './NavLink.svelte';

	// The library's destinations: its sections, then a section for each type of tag its music
	// carries, with its list and the page of each of its tags (`requirements/tags.md` §7).
	let { rail = false, sections = allSections }: { rail?: boolean; sections?: Section[] } = $props();

	const tagTypes = $derived(page.data.tagTypes ?? []);
	const onTagType = (key: string) =>
		(page.route.id === '/tags' && page.url.searchParams.get('type') === key) ||
		(page.route.id === '/tags/[id]' && page.data.tag?.type === key);
</script>

<ul>
	{#each sections as s (s.route)}
		<li>
			<NavLink
				href={s.href}
				icon={s.icon}
				label={s.label}
				active={inSection(page.route.id, s)}
				{rail}
			/>
		</li>
	{/each}
	{#each tagTypes as type (type.key)}
		<li>
			<NavLink
				href="{resolve('/tags')}?{new URLSearchParams({ type: type.key })}"
				icon="tag"
				label={tagTypePlural(type.key, tagTypes)}
				active={onTagType(type.key)}
				{rail}
			/>
		</li>
	{/each}
</ul>

<style>
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
</style>
