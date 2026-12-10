<script lang="ts">
	import { untrack } from 'svelte';
	import { queue } from '$lib/queue/client.svelte';
	import { KeptView } from '$lib/queue/kept-view.svelte';
	import Artwork from '../Artwork.svelte';
	import Shelf from '../collection/Shelf.svelte';

	/**
	 * The newest of the account's kept queues as tiles, each showing the song it was playing and
	 * what it came from; pressing one makes it the active queue and plays it here where it was
	 * left. Without any kept queue there is no shelf. All of them list in the Queue panel's Kept tab.
	 */

	/** How many tiles the shelf draws. */
	const SHOWN = 12;

	const view = new KeptView();
	const entries = $derived((queue.kept ?? []).slice(0, SHOWN));

	$effect(() => {
		const drawn = entries;
		untrack(() => void view.describe(drawn));
	});
</script>

{#if entries.length > 0}
	<Shelf title="Jump back in">
		{#each entries as entry (entry.queueId)}
			<li>
				<button
					type="button"
					aria-label="Restore {view.playing(entry)}, {view.from(entry)}"
					disabled={view.restoring !== null}
					aria-busy={view.restoring === entry.queueId}
					onclick={() => view.restore(entry)}
				>
					<Artwork
						image={view.track(entry)?.album?.image}
						seed={entry.queueId}
						size={180}
						icon="queue"
					/>
					<span class="title">{view.playing(entry)}</span>
					<span class="subtitle muted">{view.from(entry)}</span>
				</button>
			</li>
		{/each}
	</Shelf>
	{#if view.problem}
		<p class="problem" role="alert">{view.problem}</p>
	{/if}
{/if}

<style>
	li {
		padding: var(--space-2);
		border-radius: var(--radius-m);
	}

	li button {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		width: 100%;
		padding: 0;
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	li button:disabled {
		opacity: 0.6;
		cursor: default;
	}

	li button :global(.art) {
		margin-bottom: var(--space-1);
		--art-shadow: var(--shadow);
	}

	.title {
		font-weight: 600;
	}

	.title,
	.subtitle {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.subtitle {
		font-size: 13px;
	}

	.problem {
		margin: var(--space-2) 0 0;
		color: var(--danger);
		font-size: 13px;
	}
</style>
