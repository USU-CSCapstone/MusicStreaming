<script lang="ts">
	import { resolve } from '$app/paths';
	import { connectivity } from '$lib/connectivity.svelte';
	import { controls } from '$lib/controls.svelte';
	import { formatDuration } from '$lib/format';
	import { fullText } from '$lib/full-text';
	import { playback } from '$lib/playback.svelte';
	import { player } from '$lib/player.svelte';
	import { realtime } from '$lib/realtime.svelte';
	import { shell } from '$lib/shell.svelte';
	import { viewport } from '$lib/viewport.svelte';
	import ArtistLinks from '../ArtistLinks.svelte';
	import Artwork from '../Artwork.svelte';
	import Icon from '../Icon.svelte';
	import LikeButton from '../LikeButton.svelte';
	import Waveform from '../Waveform.svelte';
	import Modes from './Modes.svelte';
	import OfflineBadge from './OfflineBadge.svelte';
	import PlayerStatus from './PlayerStatus.svelte';
	import Transport from './Transport.svelte';

	// The player bar in one row: what plays, with Like | the transport and the waveform, centred |
	// the queue's modes, the panels, Devices and the volume. It controls this device's player, or
	// another device's playback to control and pick up (`requirements/realtime.md` §2, §3, §6).
	// As the bar narrows, Shuffle and Repeat leave it first (the queue panel has them), then the
	// times; the volume stays.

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
</script>

<!-- Shown on a phone while offline, or while saying why a command failed, even with nothing
     playing, so the user knows. -->
<section
	class="bar"
	class:idle={!track && !remote && !connectivity.label && !playback.error}
	aria-label="Player"
>
	<div class="now">
		{#if track}
			<a class="art" href={resolve('/albums/[id]', { id: track.album.id })} aria-label="Open album">
				<Artwork image={track.album.image} seed={track.album.id} size={48} />
			</a>
			<div class="meta">
				<span class="title" {@attach fullText}>{track.title}</span>
				<span class="muted artists"><ArtistLinks artists={track.artists} /></span>
				<PlayerStatus />
			</div>
			{#if library}<span class="like"><LikeButton {library} {track} /></span>{/if}
		{:else}
			<PlayerStatus />
		{/if}
	</div>

	<div class="centre">
		<span class="transport"><Transport /></span>
		<span class="time muted tabular">{formatDuration(controls.position * 1e6)}</span>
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

	<div class="options">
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
	   needs more than half of it; the centre takes the width it wants first, and its waveform gives
	   way when there is less. */
	.bar {
		container: player-bar / inline-size;
		display: grid;
		grid-template-columns: minmax(min-content, 1fr) minmax(0, auto) minmax(min-content, 1fr);
		align-items: center;
		gap: var(--space-4);
		height: 64px;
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
		min-width: 120px;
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
		min-width: 0;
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
		justify-content: flex-end;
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

	/* Too narrow for everything: Shuffle and Repeat go first, as the queue panel has them. */
	@container player-bar (width < 1000px) {
		.modes {
			display: none;
		}
	}

	@container player-bar (width < 900px) {
		.time {
			display: none;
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
		.volume,
		.like {
			display: none;
		}
	}
</style>
