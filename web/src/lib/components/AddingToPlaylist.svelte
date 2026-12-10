<script lang="ts">
	// Puts `what` in `playlist` as soon as it is shown (`requirements/playlists.md` §4), unless
	// some of its songs are there already: adding them again is usually a mistake, so it asks
	// first, and offers to skip them (§3). Liked Songs is never asked about, as a song liked
	// already is skipped (§11). Whatever chose the playlist, a menu or a drop, shows it once.
	import { onMount, tick } from 'svelte';
	import type { Playlist, TrackSummary } from '$lib/api/types';
	import { type Adding, addTo, alreadyIn } from '$lib/adding.svelte';
	import { toast } from '$lib/toast.svelte';

	let {
		what,
		playlist,
		ondone
	}: {
		what: Adding;
		playlist: Playlist;
		/** The songs were added, or not, and nothing more will be asked: it can go. */
		ondone: () => void;
	} = $props();

	/** The songs already there, once they are found and some are. */
	let repeated = $state<string[] | null>(null);
	let dialog = $state<HTMLDialogElement>();
	const headingId = $props.id();

	onMount(() => void check());

	// The question is closed here, before the caller removes it, so that the browser hands focus
	// back to whatever had it when it opened: once the element is gone it no longer can.
	function done() {
		dialog?.close();
		ondone();
	}

	async function check() {
		if (playlist.kind === 'liked') return add();
		let found: string[];
		try {
			found = await alreadyIn(fetch, playlist, what);
		} catch (e) {
			couldNotAdd(e);
			return done();
		}
		if (found.length === 0) return add();
		repeated = found;
		await tick();
		dialog?.showModal();
	}

	/** Says the songs could not be added, and why. */
	function couldNotAdd(e: unknown) {
		toast(`Couldn’t add to “${playlist.title}”. ${e instanceof Error ? e.message : ''}`.trim());
	}

	/** All of it, or `only` some of its songs. */
	function add(only?: TrackSummary[]) {
		void addTo(fetch, playlist, what, only);
		done();
	}

	/** Everything but the songs already there. */
	async function skip(repeated: string[]) {
		try {
			const fresh = (await what.tracks()).filter((t) => !repeated.includes(t.id));
			if (fresh.length) return add(fresh);
			toast(`Nothing new to add to “${playlist.title}”`);
		} catch (e) {
			couldNotAdd(e);
		}
		done();
	}

	/** How much of `what` is already in the playlist, as a question. */
	function already(repeated: number) {
		const title = playlist.title;
		const songs = what.refs[0]?.type === 'track';
		if (what.count === 1) return `${what.label} is already in “${title}”. Add it anyway?`;
		const all = repeated >= what.count;
		if (all && songs) return `These songs are already in “${title}”. Add them anyway?`;
		if (all) return `All of ${what.label} is already in “${title}”. Add it anyway?`;
		const of = songs
			? `of these ${what.count} songs`
			: `of the ${what.count} songs in ${what.label}`;
		const verb = repeated === 1 ? 'is' : 'are';
		return `${repeated} ${of} ${verb} already in “${title}”. Add them anyway?`;
	}
</script>

{#if repeated}
	{@const found = repeated}
	<dialog
		bind:this={dialog}
		aria-labelledby={headingId}
		oncancel={(e) => {
			e.preventDefault();
			done();
		}}
	>
		<h2 id={headingId}>Already in this playlist</h2>
		<p>{already(found.length)}</p>
		<footer>
			<button type="button" onclick={done}>Cancel</button>
			{#if found.length < what.count}
				<button type="button" onclick={() => skip(found)}>Skip duplicates</button>
			{/if}
			<button type="button" class="primary" onclick={() => add()}>Add anyway</button>
		</footer>
	</dialog>
{/if}

<style>
	dialog {
		width: min(400px, calc(100vw - 2 * var(--space-4)));
		padding: var(--space-5);
		border: 0;
		border-radius: var(--radius-l);
		background: var(--overlay-solid);
		color: var(--text);
		box-shadow: var(--shadow);
		text-align: left;
	}

	dialog::backdrop {
		background: var(--material-scrim);
	}

	dialog h2 {
		font-size: 18px;
	}

	dialog p {
		margin: var(--space-3) 0 var(--space-4);
	}

	footer {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
	}

	footer button {
		height: 36px;
		padding: 0 var(--space-4);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
		background: var(--overlay-solid);
		color: var(--text);
		font-weight: 500;
		cursor: pointer;
	}

	footer button.primary {
		border-color: var(--accent);
		background: var(--accent);
		color: var(--on-accent);
	}
</style>
