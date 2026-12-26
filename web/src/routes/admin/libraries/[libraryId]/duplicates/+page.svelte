<script lang="ts">
	import { resolve } from '$app/paths';
	import DuplicateReport from '$lib/components/DuplicateReport.svelte';
	import PageHeader from '$lib/components/PageHeader.svelte';

	let { data } = $props();
</script>

<PageHeader
	title="Duplicates in {data.target.name}"
	subtitle="Copies Jewelcase thinks are one song or one album. Nothing is deleted, merged or hidden: which copy to keep is yours to decide."
/>

<p class="back"><a href={resolve('/admin/libraries')}>Back to Libraries</a></p>

<DuplicateReport
	libraryId={data.target.id}
	first={data.report}
	playable={data.target.id === data.library?.id}
/>

<style>
	.back {
		margin: 0 0 var(--space-4);
	}
</style>
