<script lang="ts">
	import { beforeNavigate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { contextMenu } from '$lib/actions/context-menu';
	import { playingTarget } from '$lib/actions/playing';
	import { controls } from '$lib/controls.svelte';
	import { formatDuration } from '$lib/format';
	import { fullText } from '$lib/full-text';
	import { nowPlaying } from '$lib/now-playing.svelte';
	import { playback } from '$lib/playback.svelte';
	import { shell } from '$lib/shell.svelte';
	import ArtistLinks from '../ArtistLinks.svelte';
	import Artwork from '../Artwork.svelte';
	import Icon from '../Icon.svelte';
	import LikeButton from '../LikeButton.svelte';
	import LyricsBody from '../LyricsBody.svelte';
	import QueueBody from '../QueueBody.svelte';
	import QueueTabs, { TABPANEL, tabId, type PlayerTab } from '../QueueTabs.svelte';
	import Waveform from '../Waveform.svelte';
	import { repeat, shuffle } from './Modes.svelte';
	import OfflineBadge from './OfflineBadge.svelte';
	import PlayerStatus from './PlayerStatus.svelte';
	import PlayingMore from './PlayingMore.svelte';
	import { next, playPause, previous } from './Transport.svelte';

	// The phone's player, over the page and the mini-player, the tab bar left below it. Its first
	// screen is the artwork, with nothing above it, then the title and artists with Like and the
	// status lines, the waveform with the times, Shuffle, Previous, Play, Next and Repeat, and
	// Devices; the playing song's actions sit under Play. Below, reached by
	// scrolling, the tabs Up Next, History, Kept and Lyrics fill a second screen, with a scroller
	// of their own. It is open while its history entry is (`nowPlaying`): Back closes it, and any
	// other navigation goes back first, so the entry never lingers behind the page it leads to.

	const TABS: readonly PlayerTab[] = ['upNext', 'history', 'kept', 'lyrics'];

	const track = $derived(controls.track);
	const tab = $derived(nowPlaying.tab);
	const devicesLabel = $derived(
		playback.elsewhere ? `Devices, playing on ${playback.deviceName}` : 'Devices'
	);

	/** What had focus before the player opened, which has it again once the player closes. */
	const opener = document.activeElement;
	let region = $state<HTMLElement>();
	let tabsArea = $state<HTMLElement>();

	// Focus moves in, unless what opened it already put it inside (the place to add a song).
	// The page under is no longer inert by the time it goes back.
	$effect(() => {
		if (!region!.contains(document.activeElement)) region!.focus({ preventScroll: true });
		return () =>
			queueMicrotask(() => {
				if (opener instanceof HTMLElement && opener.isConnected)
					opener.focus({ preventScroll: true });
			});
	});

	// Asked for a tab, it shows the tabs; asked for itself, it starts at the artwork.
	$effect(() => {
		if (nowPlaying.request.tabs) region!.scrollTo({ top: tabsArea!.offsetTop });
	});

	beforeNavigate((nav) => {
		if (nav.type === 'popstate' || nav.willUnload || !nav.to) return;
		nav.cancel();
		void nowPlaying.leave(nav.to.url);
	});
</script>

<section class="now-playing" aria-label="Now playing" tabindex="-1" bind:this={region}>
	<div class="screen">
		<div class="art-box">
			{#if track}
				<a
					class="art"
					href={resolve('/albums/[id]', { id: track.album.id })}
					aria-label="Open album"
					{@attach contextMenu(playingTarget)}
				>
					<Artwork image={track.album.image} seed={track.album.id} size={360} />
				</a>
			{:else}
				<span class="art"><Artwork image={null} seed="" size={360} /></span>
			{/if}
		</div>
		<div class="about">
			<div class="meta">
				{#if track}
					<span class="title" {@attach fullText}>{track.title}</span>
					<span class="muted artists"><ArtistLinks artists={track.artists} /></span>
				{/if}
				<span class="status"><PlayerStatus /><OfflineBadge /></span>
			</div>
			{#if track && controls.libraryId}
				<LikeButton library={controls.libraryId} {track} size={22} />
			{/if}
		</div>
		<div class="progress">
			<Waveform
				height={40}
				points={track ? controls.waveform : null}
				position={controls.position}
				duration={track ? controls.duration : 0}
				seekable={!controls.stopped}
				onseek={(s) => controls.seek(s)}
			/>
			<span class="times muted tabular">
				<span>{formatDuration(controls.position * 1e6)}</span>
				<span>{formatDuration(controls.duration * 1e6)}</span>
			</span>
		</div>
		<div class="transport">
			{@render shuffle(48)}
			{@render previous(56)}
			{@render playPause(72)}
			{@render next(56)}
			{@render repeat(48)}
		</div>
		<div class="more">
			<!-- Marked while another device plays, where the music can be taken back from. -->
			<button
				type="button"
				class="devices"
				class:on={shell.panel === 'devices'}
				class:elsewhere={playback.elsewhere}
				aria-label={devicesLabel}
				aria-pressed={shell.panel === 'devices'}
				title={devicesLabel}
				onclick={() => shell.toggle('devices')}
			>
				<Icon name="devices" size={22} />
			</button>
			{#if track}
				<span class="song-actions">
					<PlayingMore />
				</span>
			{/if}
		</div>
	</div>
	<div class="tabs-area" bind:this={tabsArea}>
		<div class="bar">
			<QueueTabs tabs={TABS} selected={tab} onselect={(t) => nowPlaying.choose(t)} />
		</div>
		<div class="tabpanel" id={TABPANEL} role="tabpanel" aria-labelledby={tabId(tab)}>
			{#if tab === 'lyrics'}
				<aside class="pane lyrics" aria-label="Lyrics"><LyricsBody /></aside>
			{:else}
				<aside class="pane" aria-label="Queue">
					<QueueBody {tab} onrestored={() => nowPlaying.choose('upNext')} />
				</aside>
			{/if}
		</div>
	</div>
</section>

<style>
	/* Two screens that scroll snaps between. A scroll that reaches either end goes no further, so
	   it neither moves what is behind nor starts the browser's pull to refresh. Its ground and the
	   ambient colour over it are the shell's, behind it, so they stay put as it scrolls. */
	.now-playing {
		container: now-playing / size;
		position: relative;
		height: 100%;
		overflow-y: auto;
		overscroll-behavior: contain;
		scroll-snap-type: y mandatory;
	}

	.now-playing:focus {
		outline: none;
	}

	.screen,
	.tabs-area {
		height: 100%;
		scroll-snap-align: start;
		scroll-snap-stop: always;
	}

	/* The artwork takes what the controls leave, as a square, so the first screen holds them all. */
	.screen {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		grid-template-rows: minmax(0, 1fr) repeat(4, auto);
		grid-template-areas: 'art' 'about' 'progress' 'transport' 'more';
		row-gap: var(--space-3);
		padding: var(--space-4) var(--space-5) var(--space-3);
	}

	.art-box {
		grid-area: art;
		container-type: size;
		display: grid;
		place-items: center;
		min-height: 0;
	}

	.art {
		display: block;
		width: min(100cqw, 100cqh);
		border-radius: var(--radius-m);
		overflow: hidden;
		box-shadow: var(--shadow);
	}

	.about {
		grid-area: about;
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-width: 0;
	}

	.meta {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
	}

	.title {
		font-size: 20px;
		font-weight: 700;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.artists {
		display: flex;
		min-width: 0;
		font-size: 15px;
	}

	.status {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
		font-size: 13px;
	}

	.progress {
		grid-area: progress;
	}

	.times {
		display: flex;
		justify-content: space-between;
		margin-top: var(--space-1);
		font-size: 12px;
	}

	/* Play in the middle, with as much room each side, so what is under it is under it. */
	.transport {
		grid-area: transport;
		display: flex;
		align-items: center;
		justify-content: space-between;
	}

	.more {
		grid-area: more;
		display: grid;
		grid-template-columns: 1fr auto 1fr;
		align-items: center;
	}

	/* Under Play, in the column between Devices and the one left empty. */
	.song-actions {
		grid-column: 2;
		grid-row: 1;
	}

	.song-actions :global(.more) {
		width: 44px;
		height: 44px;
	}

	.devices {
		grid-column: 1;
		grid-row: 1;
		justify-self: start;
		display: grid;
		place-items: center;
		width: 44px;
		height: 44px;
		border: 0;
		border-radius: 50%;
		background: transparent;
		color: var(--muted);
		cursor: pointer;
	}

	.devices.on {
		color: var(--accent);
		background: var(--accent-soft);
	}

	.devices.elsewhere {
		position: relative;
		color: var(--accent);
	}

	.devices.elsewhere::after {
		content: '';
		position: absolute;
		bottom: 4px;
		left: 50%;
		width: 4px;
		height: 4px;
		border-radius: 50%;
		background: var(--accent);
		transform: translateX(-50%);
	}

	/* A screen wider than tall: the artwork on the left, the controls beside it. */
	@container now-playing (orientation: landscape) {
		.screen {
			grid-template-columns: auto minmax(0, 1fr);
			grid-template-rows: minmax(0, 1fr) repeat(4, auto) minmax(0, 1fr);
			grid-template-areas:
				'art .'
				'art about'
				'art progress'
				'art transport'
				'art more'
				'art .';
			column-gap: var(--space-5);
		}

		/* As wide as the screen is tall inside its padding, so the artwork is as large as it can be. */
		.art-box {
			width: calc(100cqh - var(--space-4) - var(--space-3));
		}
	}

	.tabs-area {
		/* The queue pulls its scrollbar and icon out to this padding. */
		--queue-gutter: var(--space-4);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding: var(--space-4) var(--queue-gutter) 0;
	}

	.bar {
		display: flex;
		justify-content: center;
		min-width: 0;
	}

	.tabpanel,
	.pane {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
	}

	.lyrics {
		overflow-y: auto;
		padding: 0 var(--space-2) var(--space-4);
	}
</style>
