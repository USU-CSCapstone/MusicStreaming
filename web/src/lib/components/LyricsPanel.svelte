<script lang="ts">
	import { artistName } from '$lib/format';
	import { shell } from '$lib/shell.svelte';
	import { controls } from '$lib/controls.svelte';
	import LyricsBody from './LyricsBody.svelte';
	import Panel from './Panel.svelte';

	// The lyrics beside the page, under the title and artists of the track the player shows.
	const track = $derived(controls.track);
</script>

{#if shell.panel === 'lyrics'}
	<Panel
		title="Lyrics"
		subtitle={track
			? `${track.title} · ${track.artists.map((a) => artistName(a.name)).join(', ')}`
			: undefined}
		onclose={() => shell.close()}
	>
		<LyricsBody />
	</Panel>
{/if}
