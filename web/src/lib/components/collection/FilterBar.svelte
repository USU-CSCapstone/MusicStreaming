<script lang="ts">
	// A collection's tag filters: a button for each tag type, and the tags chosen as chips that
	// take themselves out (`requirements/tags.md` §7).
	import { page } from '$app/state';
	import { type TagFilter, UNFILTERED, chosenTags, withoutTags } from '$lib/filters';
	import { knownTags } from '$lib/known-tags.svelte';
	import FilterPicker from '../FilterPicker.svelte';
	import Icon from '../Icon.svelte';

	let {
		libraryId,
		filter,
		onfilter
	}: {
		libraryId: string;
		/** The filter as it shows (`shownFilter`). */
		filter: TagFilter;
		onfilter: (filter: TagFilter) => void;
	} = $props();

	const chosen = $derived(chosenTags(filter));

	$effect(() => {
		if (libraryId) knownTags.load(libraryId, chosen);
	});
</script>

{#each page.data.tagTypes ?? [] as type (type.key)}
	<FilterPicker {libraryId} {type} variant="button" {filter} {onfilter} />
{/each}
{#each chosen as id (id)}
	{@const known = knownTags.get(libraryId, id)}
	{#if known !== undefined}
		{@const name = known?.name ?? 'Unknown tag'}
		<button
			type="button"
			class="chip"
			aria-label="Remove {name}"
			onclick={() => onfilter(withoutTags(filter, [id]))}
		>
			{name}
			<Icon name="close" size={12} />
		</button>
	{/if}
{/each}
{#if chosen.length}
	<button type="button" class="clear" onclick={() => onfilter({ ...UNFILTERED })}>
		Clear filters
	</button>
{/if}

<style>
	.chip {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		height: 28px;
		padding: 0 var(--space-2) 0 var(--space-3);
		border: 0;
		border-radius: 14px;
		background: var(--accent);
		color: var(--accent-text);
		font-size: 13px;
		cursor: pointer;
	}

	.clear {
		border: 0;
		background: none;
		color: var(--accent);
		font-size: 13px;
		cursor: pointer;
	}
</style>
