<script module lang="ts">
	/** The least the Seek and the title keep: the widths that depend on the artwork's size, found by no measure. */
	export const SEEK_MIN = 120;
	export const META_MIN = 40;
	/** The title's width the raised artwork leaves it; with the thumb the title may shrink to `META_MIN`. */
	export const META_ROOM = 120;
	/** The volume slider's width on the narrowest bars, where the thumb and the title's floor leave too little. */
	export const VOLUME_MIN = 56;
</script>

<script lang="ts">
	import { resolve } from '$app/paths';
	import { connectivity } from '$lib/connectivity.svelte';
	import { controls } from '$lib/controls.svelte';
	import { formatDuration } from '$lib/format';
	import { fullText } from '$lib/full-text';
	import { playback } from '$lib/playback.svelte';
	import { player } from '$lib/player.svelte';
	import { realtime } from '$lib/realtime.svelte';
	import { ART_THUMB, PLAYER_HEIGHT, shell } from '$lib/shell.svelte';
	import { viewport } from '$lib/viewport.svelte';
	import ArtistLinks from '../ArtistLinks.svelte';
	import Artwork from '../Artwork.svelte';
	import Icon from '../Icon.svelte';
	import LikeButton from '../LikeButton.svelte';
	import Waveform from '../Waveform.svelte';
	import Modes from './Modes.svelte';
	import OfflineBadge from './OfflineBadge.svelte';
	import PlayerArt from './PlayerArt.svelte';
	import PlayerStatus from './PlayerStatus.svelte';
	import Transport from './Transport.svelte';

	// The player bar in one row: what plays, with Like | the transport and the waveform, centred |
	// the queue's modes, the panels, Devices and the volume. It controls this device's player, or
	// another device's playback to control and pick up (`requirements/realtime.md` §2, §3, §6).
	// As the bar narrows, the artwork and then the title give way, then the times leave, and on
	// the narrowest bars the volume slider narrows; every control stays.

	const remote = $derived(controls.remote);
	const track = $derived(controls.track);
	/** The library `track` is in: this device's queue's, or the device it controls. */
	const library = $derived((remote ? playback.libraryId : player.libraryId) ?? '');
	const devicesLabel = $derived(
		playback.elsewhere ? `Devices, playing on ${playback.deviceName}` : 'Devices'
	);
	/** Each device's volume before it was muted here, so unmuting one never takes another's. */
	const unmuted: Record<string, number> = {};

	function toggleMute() {
		const device = (controls.remote ? playback.state?.activeDeviceId : realtime.deviceId) ?? '';
		if (controls.volume > 0) {
			unmuted[device] = controls.volume;
			controls.setVolume(0);
		} else {
			controls.setVolume(unmuted[device] || 1);
		}
	}

	// The widths the bar's cells ask for, measured where they are drawn. None of them depends on
	// the artwork's size (the options and the transport take their own width, the times a fixed
	// one), so the limit worked out from them never changes them in turn.
	let bar = $state<HTMLElement>();
	let now = $state<HTMLElement>();
	let centre = $state<HTMLElement>();
	let barRect = $state<DOMRectReadOnly>();
	let transportRect = $state<DOMRectReadOnly>();
	let timeRect = $state<DOMRectReadOnly>();
	let optionsRect = $state<DOMRectReadOnly>();
	let likeRect = $state<DOMRectReadOnly>();

	const px = (rect: DOMRectReadOnly | undefined) => Math.ceil(rect?.width ?? 0);
	const gap = (el: HTMLElement) => parseFloat(getComputedStyle(el).columnGap) || 0;

	/**
	 * The width the artwork and the title share: what is left of the bar once the other cells have
	 * what they ask for (the Seek at `SEEK_MIN`, the transport, the times, the right cell, the Like
	 * and the gaps); null until the bar is measured.
	 */
	const shared = $derived.by(() => {
		if (!bar || !now || !centre || !barRect) return null;
		const times = px(timeRect);
		const centreItems = times > 0 ? 4 : 2;
		const centreMin = px(transportRect) + SEEK_MIN + 2 * times + (centreItems - 1) * gap(centre);
		const like = library ? px(likeRect) : 0;
		const nowGaps = gap(now) * (like > 0 ? 2 : 1);
		return px(barRect) - 2 * gap(bar) - centreMin - px(optionsRect) - nowGaps - like;
	});

	/** The title's floor: `META_ROOM` beside the raised artwork; beside the thumb, what is left of `shared`. */
	const metaFloor = $derived.by(() => {
		if (shared === null || shell.artRaised) return META_ROOM;
		return Math.min(META_ROOM, Math.max(META_MIN, Math.floor(shared - ART_THUMB)));
	});

	// The widest the raised artwork can be leaves the title `META_ROOM`. Nothing measured depends
	// on the artwork or the title, so setting these cannot change what they come from.
	$effect(() => {
		shell.limitArt(shared === null ? null : Math.floor(shared - META_ROOM));
	});
	$effect(() => () => shell.limitArt(null));
</script>

<!-- Shown on a phone while offline, or while saying why a command failed, even with nothing
     playing, so the user knows. -->
<section
	class="bar"
	class:idle={!track && !remote && !connectivity.label && !playback.error}
	aria-label="Player"
	style:--player-height="{PLAYER_HEIGHT}px"
	style:--meta-min="{metaFloor}px"
	style:--seek-min="{SEEK_MIN}px"
	style:--volume-min="{VOLUME_MIN}px"
	bind:this={bar}
	bind:contentRect={barRect}
>
	<div class="now" bind:this={now}>
		{#if track}
			{#if viewport.phone}
				<a
					class="art"
					href={resolve('/albums/[id]', { id: track.album.id })}
					aria-label="Open album"
				>
					<Artwork image={track.album.image} seed={track.album.id} size={48} />
				</a>
			{:else}
				<PlayerArt album={track.album} />
			{/if}
			<div class="meta">
				<span class="title" {@attach fullText}>{track.title}</span>
				<span class="muted artists"><ArtistLinks artists={track.artists} /></span>
				<PlayerStatus />
			</div>
			{#if library}<span class="like" bind:contentRect={likeRect}
					><LikeButton {library} {track} /></span
				>{/if}
		{:else}
			<PlayerStatus />
		{/if}
	</div>

	<div class="centre" bind:this={centre}>
		<span class="transport" bind:contentRect={transportRect}><Transport /></span>
		<span class="time muted tabular" bind:contentRect={timeRect}
			>{formatDuration(controls.position * 1e6)}</span
		>
		<div class="wave">
			<Waveform
				height={viewport.phone ? 20 : 32}
				points={track ? controls.waveform : null}
				position={controls.position}
				duration={track ? controls.duration : 0}
				seekable={!controls.stopped}
				onseek={(s) => controls.seek(s)}
			/>
		</div>
		<span class="time muted tabular">{formatDuration(controls.duration * 1e6)}</span>
	</div>

	<div class="options" bind:contentRect={optionsRect}>
		<OfflineBadge />
		<span class="modes"><Modes /></span>
		<button
			type="button"
			class="icon-btn"
			class:on={shell.panel === 'lyrics'}
			aria-label="Lyrics"
			aria-pressed={shell.panel === 'lyrics'}
			title="Lyrics"
			onclick={() => shell.toggle('lyrics')}
		>
			<Icon name="lyrics" size={18} on={shell.panel === 'lyrics'} />
		</button>
		<button
			type="button"
			class="icon-btn"
			class:on={shell.panel === 'queue'}
			aria-label="Queue"
			aria-pressed={shell.panel === 'queue'}
			title="Queue"
			onclick={() => shell.toggle('queue')}
		>
			<Icon name="queue" size={18} on={shell.panel === 'queue'} />
		</button>
		<!-- Marked while another device plays, where the music can be taken back from. -->
		<button
			type="button"
			class="icon-btn"
			class:on={shell.panel === 'devices'}
			class:elsewhere={playback.elsewhere}
			aria-label={devicesLabel}
			aria-pressed={shell.panel === 'devices'}
			title={devicesLabel}
			onclick={() => shell.toggle('devices')}
		>
			<Icon name="devices" size={18} />
		</button>
		<span class="volume">
			<button
				type="button"
				class="icon-btn"
				disabled={controls.stopped}
				aria-label={controls.volume > 0 ? 'Mute' : 'Unmute'}
				onclick={toggleMute}
			>
				<Icon name={controls.volume > 0 ? 'volume' : 'mute'} size={18} />
			</button>
			<input
				type="range"
				min="0"
				max="1"
				step="0.01"
				aria-label="Volume"
				disabled={controls.stopped}
				value={controls.volume}
				oninput={(e) => controls.setVolume(Number(e.currentTarget.value))}
			/>
		</span>
	</div>
</section>

<style>
	/* The side cells share what the centre leaves, so the centre stays centred unless one side
	   needs more than half of it; the centre takes the width it wants first. The raised artwork
	   is drawn small enough (`shell.artDrawn`) that the centre keeps a Seek of `SEEK_MIN`, and the
	   right cell, which takes its own width, what it holds. */
	.bar {
		container: player-bar / inline-size;
		display: grid;
		grid-template-columns: minmax(min-content, 1fr) minmax(0, auto) minmax(min-content, 1fr);
		align-items: center;
		gap: var(--space-4);
		height: var(--player-height);
		padding: 0 var(--space-2);
	}

	.now {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-width: 0;
	}

	.art {
		flex: none;
		width: 48px;
	}

	/* Takes what room the cell has but asks only for a few words', so a long title never pushes
	   the centre aside, and a narrow bar still shows the start of it. */
	.meta {
		contain: inline-size;
		flex: 1 1 auto;
		display: flex;
		flex-direction: column;
		min-width: var(--meta-min);
	}

	.title {
		font-weight: 600;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.artists {
		display: flex;
		min-width: 0;
		font-size: 12px;
	}

	.centre {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}

	.transport {
		flex: none;
	}

	.wave {
		flex: 0 1 440px;
		width: 440px;
		min-width: var(--seek-min);
	}

	.time {
		flex: none;
		width: 40px;
		font-size: 12px;
		text-align: center;
	}

	.options {
		display: flex;
		align-items: center;
		justify-self: end;
		gap: 2px;
	}

	.modes,
	.volume {
		display: flex;
		flex: none;
		align-items: center;
	}

	/* A thin line after the modes and before the volume, between the three groups. */
	.modes::after,
	.volume::before {
		content: '';
		width: 1px;
		height: 20px;
		margin: 0 var(--space-2);
		background: var(--line);
	}

	.icon-btn {
		display: grid;
		flex: none;
		place-items: center;
		width: 34px;
		height: 34px;
		border: 0;
		border-radius: 50%;
		background: transparent;
		color: var(--muted);
		cursor: pointer;
	}

	.icon-btn:hover:not(:disabled) {
		color: var(--text);
		background: var(--surface-hover);
	}

	.icon-btn.on {
		color: var(--accent);
		background: var(--accent-soft);
	}

	.icon-btn:disabled {
		opacity: 0.4;
		cursor: default;
	}

	.icon-btn.elsewhere {
		position: relative;
		color: var(--accent);
	}

	.icon-btn.elsewhere::after {
		content: '';
		position: absolute;
		bottom: 1px;
		left: 50%;
		width: 4px;
		height: 4px;
		border-radius: 50%;
		background: var(--accent);
		transform: translateX(-50%);
	}

	input[type='range'] {
		width: 84px;
		accent-color: var(--accent);
	}

	@container player-bar (width < 900px) {
		.time {
			display: none;
		}
	}

	/* The narrowest bars: the right cell gives up its dividers and some of the volume slider. */
	@container player-bar (width < 800px) {
		.modes::after,
		.volume::before {
			display: none;
		}

		input[type='range'] {
			width: var(--volume-min);
		}
	}

	/* Phone width: the song and play/pause in a row, the waveform as a thin strip below. */
	@media (max-width: 767px) {
		.bar {
			grid-template-columns: minmax(0, 1fr) auto auto;
			grid-template-areas:
				'now transport options'
				'wave wave wave';
			gap: var(--space-1) var(--space-3);
			height: auto;
			padding: var(--space-2) var(--space-3) var(--space-1);
		}

		.bar.idle {
			display: none;
		}

		.now {
			grid-area: now;
		}

		.art {
			width: 44px;
		}

		.meta {
			min-width: 0;
		}

		.centre {
			display: contents;
		}

		.transport {
			grid-area: transport;
		}

		.wave {
			grid-area: wave;
			width: auto;
		}

		.options {
			grid-area: options;
		}

		/* No room for them: the queue panel has Shuffle and Repeat, and a song's menu likes it. */
		.time,
		.modes,
		.volume,
		.like {
			display: none;
		}
	}
</style>
