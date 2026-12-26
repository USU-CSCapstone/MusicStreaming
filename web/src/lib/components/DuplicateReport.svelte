<script lang="ts">
	import { resolve } from '$app/paths';
	import { AdminList } from '$lib/admin-list.svelte';
	import { ApiError, adminListDuplicates } from '$lib/api/client';
	import type { DuplicateKind, DuplicatePage } from '$lib/api/types';
	import Icon from '$lib/components/Icon.svelte';
	import { albumTitle, artistName, formatAudio, formatDuration } from '$lib/format';
	import { player } from '$lib/player.svelte';

	let {
		libraryId,
		first,
		playable
	}: {
		libraryId: string;
		/** The report's first page, as the route read it. */
		first: DuplicatePage;
		/**
		 * Whether the copies can be played and opened here: the app plays and browses one library at
		 * a time, so only the library it is showing (`requirements/libraries.md` §4).
		 */
		playable: boolean;
	} = $props();

	/**
	 * Groups asked for at a time. A page's size bounds its groups, not their tracks, and an
	 * `albumTwice` group holds every track of an album, so a small page keeps each answer small.
	 */
	const PAGE = 25;

	/** What each kind is called, and what it means, in the report's own words. */
	const KINDS: Record<DuplicateKind, { label: string; hint: string }> = {
		sameAudio: {
			label: 'Same audio',
			hint: 'The files hold identical audio, whatever their tags.'
		},
		sameRecording: {
			label: 'Likely the same recording',
			hint: 'Judged by the audio itself, so it can be wrong. A FLAC and an MP3 of one song are an example.'
		},
		sameTags: {
			label: 'Same tags',
			hint: 'The same title, artists, album, disc and track number.'
		},
		albumTwice: {
			label: 'One album in two places',
			hint: 'The tracks of one album found in two places that are not its discs.'
		}
	};

	// Reset when the page reloads its data.
	const list = $derived(
		new AdminList(first, (cursor) => adminListDuplicates(fetch, libraryId, { cursor, limit: PAGE }))
	);

	let listError = $state<string | null>(null);
	/** Set when a recompute replaced the report between pages and the list started again. */
	let restarted = $state(false);
	let loading = $state(false);

	async function more() {
		listError = null;
		loading = true;
		try {
			await list.loadMore().catch(async (err) => {
				// `cursor_expired`: the report was recomputed since the first page, so start again.
				if (!(err instanceof ApiError && err.status === 410)) throw err;
				await list.reload();
				restarted = true;
			});
		} catch (err) {
			listError = err instanceof ApiError ? err.message : 'Something went wrong. Try again.';
		} finally {
			loading = false;
		}
	}
</script>

<section aria-label="Duplicate groups">
	{#if list.items.length === 0}
		<p class="muted">
			No duplicates found. The report is made after a library's first scan finishes, so a library
			still being scanned may show none yet.
		</p>
	{:else}
		{#if restarted}
			<p class="muted" role="status">
				The report was updated while you were reading it, so the list starts again from the top.
			</p>
		{/if}
		{#if !playable}
			<p class="muted">Songs play and open only from the library the app is showing.</p>
		{/if}
		<ul class="groups">
			{#each list.items as group (group.id)}
				<li class="card">
					<div class="head">
						<h2>{KINDS[group.kind].label}</h2>
						<p class="muted small">{KINDS[group.kind].hint}</p>
					</div>
					<ul class="copies">
						{#each group.tracks as { track, path } (track.id)}
							<li class="copy">
								<div class="info">
									<p class="title">
										{#if playable}
											<a href={resolve('/albums/[id]', { id: track.album.id })}>{track.title}</a>
										{:else}
											{track.title}
										{/if}
									</p>
									<p class="muted small">
										{track.artists.map((a) => artistName(a.name)).join(', ')} · {albumTitle(
											track.album.title
										)}
									</p>
									<p class="small">
										{formatAudio(track.audio)} ·
										<span class="tabular">{formatDuration(track.durationUs)}</span>
									</p>
									<p class="path muted small">{path}</p>
								</div>
								{#if playable}
									<button
										type="button"
										class="play"
										aria-label="Play {track.title}: {path}"
										title="Play this copy"
										onclick={() =>
											player.play(
												[track],
												0,
												{ type: 'track', id: track.id },
												undefined,
												track.availability === 'missing'
											)}
									>
										<Icon name="play" size={18} />
									</button>
								{/if}
							</li>
						{/each}
					</ul>
				</li>
			{/each}
		</ul>
		{#if listError}<p class="error" role="alert">{listError}</p>{/if}
		{#if list.hasMore}
			<button type="button" class="more" disabled={loading} onclick={more}>Load more</button>
		{/if}
	{/if}
</section>

<style>
	section {
		max-width: 760px;
		margin-bottom: var(--space-6);
	}

	.groups,
	.copies {
		display: flex;
		flex-direction: column;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.groups {
		gap: var(--space-3);
		margin-bottom: var(--space-3);
	}

	.card {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding: var(--space-4);
		border: 1px solid var(--border);
		border-radius: var(--radius-l);
		background: var(--surface);
	}

	h2 {
		margin: 0;
		font-size: 16px;
	}

	p {
		margin: 0;
	}

	.small {
		font-size: 13px;
	}

	.copy {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2) 0;
		border-top: 1px solid var(--border);
	}

	.info {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.title {
		font-weight: 600;
	}

	.path {
		font-family: ui-monospace, monospace;
	}

	/* A finger-sized target, at every width. */
	.play {
		flex: none;
		display: grid;
		place-items: center;
		width: 44px;
		height: 44px;
		border: 0;
		border-radius: 50%;
		background: var(--accent);
		color: var(--accent-text);
		cursor: pointer;
	}

	.more {
		height: 34px;
		padding: 0 var(--space-4);
		border: 0;
		border-radius: 17px;
		background: var(--surface-2);
		color: inherit;
		font-weight: 600;
		cursor: pointer;
	}

	.more:disabled {
		opacity: 0.5;
		cursor: default;
	}

	.error {
		color: #dc2626;
	}

	@media (prefers-color-scheme: dark) {
		.error {
			color: #f87171;
		}
	}
</style>
