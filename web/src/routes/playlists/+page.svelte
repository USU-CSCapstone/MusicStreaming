<script lang="ts">
	import CollectionPage from '$lib/components/collection/CollectionPage.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import NewPlaylistDialog from '$lib/components/shell/NewPlaylistDialog.svelte';

	let { data } = $props();

	let creating = $state(false);
</script>

<CollectionPage {data}>
	{#snippet actions()}
		<!-- On a phone the label goes, and the button keeps its name. -->
		<button type="button" class="new" aria-label="New playlist" onclick={() => (creating = true)}>
			<Icon name="plus" size={18} />
			<span class="label">New playlist</span>
		</button>
	{/snippet}
</CollectionPage>

{#if creating}
	<NewPlaylistDialog library={data.lib} onclose={() => (creating = false)} />
{/if}

<style>
	.new {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		height: 34px;
		padding: 0 var(--space-3) 0 var(--space-2);
		/* Transparent, so forced colours draw the button's edge. */
		border: 1px solid transparent;
		border-radius: 17px;
		background: var(--accent);
		color: var(--on-accent);
		font-weight: 500;
		cursor: pointer;
	}

	@media (max-width: 767px) {
		.new {
			width: 34px;
			padding: 0;
			justify-content: center;
		}

		.label {
			display: none;
		}
	}
</style>
