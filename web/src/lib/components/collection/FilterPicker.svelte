<script lang="ts">
	// One tag type's part of a list's filter, as the popover that lists its tags, and whether an
	// item must carry all of them or any, which puts them in the filter's `all` or `any`
	// (`requirements/tags.md` §7).
	import { page } from '$app/state';
	import type { TagType } from '$lib/api/types';
	import {
		type TagFilter,
		chosenTags,
		matchTags,
		toggleTag,
		typeMatch,
		withoutTags
	} from '$lib/filters';
	import { knownTags } from '$lib/known-tags.svelte';
	import { tagTypeName, tagTypePlural } from '$lib/tags';
	import TagPicker from '../TagPicker.svelte';

	let {
		anchor,
		onclose,
		libraryId,
		type,
		filter,
		onfilter
	}: {
		/** What the popover sits beside. */
		anchor: Element;
		onclose: () => void;
		libraryId: string;
		type: TagType;
		/** The filter as it shows, the one chosen while its load has not finished (`shownFilter`). */
		filter: TagFilter;
		onfilter: (filter: TagFilter) => void;
	} = $props();

	$effect(() => {
		if (libraryId) knownTags.load(libraryId, chosenTags(filter));
	});
	// The type's chosen tags, in the order chosen: those read as of this type.
	const chosen = $derived(knownTags.ofType(libraryId, chosenTags(filter), type.key));
</script>

<TagPicker
	{anchor}
	{onclose}
	{libraryId}
	{type}
	label={tagTypeName(type.key, page.data.tagTypes)}
	labels={tagTypePlural(type.key, page.data.tagTypes)}
	{chosen}
	match={typeMatch(filter, chosen)}
	ontoggle={(tag) => {
		knownTags.note(libraryId, tag);
		onfilter(toggleTag(filter, tag.id, chosen));
	}}
	onmatch={(match) => onfilter(matchTags(filter, chosen, match))}
	onclear={() => onfilter(withoutTags(filter, chosen))}
/>
