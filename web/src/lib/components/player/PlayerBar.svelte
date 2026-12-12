<script module lang="ts">
	/** The least the Seek and the title keep: the widths that depend on the artwork's size, found by no measure. */
	export const SEEK_MIN = 120;
	export const META_MIN = 40;
	/** The title's width the raised artwork leaves it; with the thumb the title may shrink to `META_MIN`. */
	export const META_ROOM = 120;
</script>

<script lang="ts">
	import { controls } from '$lib/controls.svelte';
	import { formatDuration } from '$lib/format';
	import { fullText } from '$lib/full-text';
	import { playback } from '$lib/playback.svelte';
	import { realtime } from '$lib/realtime.svelte';
	import { ART_THUMB, PLAYER_HEIGHT, shell } from '$lib/shell.svelte';
	import ArtistLinks from '../ArtistLinks.svelte';
	import Icon from '../Icon.svelte';
	import LikeButton from '../LikeButton.svelte';
	import Waveform from '../Waveform.svelte';
	import Devices from './Devices.svelte';
	import Modes from './Modes.svelte';
	import OfflineBadge from './OfflineBadge.svelte';
	import PlayerArt from './PlayerArt.svelte';
	import PlayerStatus from './PlayerStatus.svelte';
	import PlayingMore from './PlayingMore.svelte';
	import Transport from './Transport.svelte';

	// The player bar in one row: what plays, with Like and ⋯ beside it | the transport and the waveform, centred |
	// the queue's modes, the panels, Devices and the volume. It controls this device's player, or
	// another device's playback to control and pick up (`requirements/realtime.md` §2, §3, §6).
	// As the bar narrows, the artwork and then the title give way, then the times leave; every
	// control stays. The volume is its button alone until it is hovered or focused, when its slider
	// stands up above it.

	const track = $derived(controls.track);
	const library = $derived(controls.libraryId);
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

	// With no hover to stand the slider up, a finger's tap on the speaker opens it (a tap does not
	// focus a button everywhere), and the next tap mutes. A tap outside, Escape or focus leaving
	// closes it again.
	let knob = $state<HTMLElement>();
	let sliderOpen = $state(false);
	/** Whether the press now ending was a finger's. */
	let touched = false;

	function pressSpeaker() {
		const tap = touched;
		touched = false;
		if (tap && !sliderOpen) sliderOpen = true;
		else toggleMute();
	}

	$effect(() => {
		if (!sliderOpen) return;
		const outside = (e: PointerEvent) => {
			if (!knob?.contains(e.target as Node)) sliderOpen = false;
		};
		const escape = (e: KeyboardEvent) => {
			if (e.key !== 'Escape') return;
			e.preventDefault();
			sliderOpen = false;
			// A key press makes a focused button match `:focus-visible`, which would keep it showing.
			if (knob?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
		};
		addEventListener('pointerdown', outside, true);
		addEventListener('keydown', escape, true);
		return () => {
			removeEventListener('pointerdown', outside, true);
			removeEventListener('keydown', escape, true);
		};
	});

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
	let songActionsRect = $state<DOMRectReadOnly>();

	const px = (rect: DOMRectReadOnly | undefined) => Math.ceil(rect?.width ?? 0);
	const gap = (el: HTMLElement) => parseFloat(getComputedStyle(el).columnGap) || 0;

	/**
	 * The width the artwork and the title share: what is left of the bar once the other cells have
	 * what they ask for (the Seek at `SEEK_MIN`, the transport, the times, the right cell, the Like and ⋯
	 * and the gaps); null until the bar is measured.
	 */
	const shared = $derived.by(() => {
		if (!bar || !now || !centre || !barRect) return null;
		const times = px(timeRect);
		const centreItems = times > 0 ? 4 : 2;
		const centreMin = px(transportRect) + SEEK_MIN + 2 * times + (centreItems - 1) * gap(centre);
		const actions = library ? px(songActionsRect) : 0;
		const nowGaps = gap(now) * (actions > 0 ? 2 : 1);
		return px(barRect) - 2 * gap(bar) - centreMin - px(optionsRect) - nowGaps - actions;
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

<section
	class="bar"
	aria-label="Player"
	style:--player-height="{PLAYER_HEIGHT}px"
	style:--meta-min="{metaFloor}px"
	style:--seek-min="{SEEK_MIN}px"
	bind:this={bar}
	bind:contentRect={barRect}
>
	<div class="now" bind:this={now}>
		{#if track}
			<PlayerArt album={track.album} />
			<div class="info">
				<div class="meta">
					<span class="title" {@attach fullText}>{track.title}</span>
					<span class="muted artists"><ArtistLinks artists={track.artists} /></span>
					<PlayerStatus />
				</div>
				{#if library}
					<span class="song-actions" bind:contentRect={songActionsRect}>
						<LikeButton {library} {track} />
						<PlayingMore />
					</span>
				{/if}
			</div>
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
				height={32}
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
		<Devices variant="bar" />
		<span class="volume">
			<span
				class="knob"
				class:open={sliderOpen}
				bind:this={knob}
				onfocusout={(e) => {
					if (!knob?.contains(e.relatedTarget as Node | null)) sliderOpen = false;
				}}
			>
				<button
					type="button"
					class="icon-btn"
					disabled={controls.stopped}
					aria-label={controls.volume > 0 ? 'Mute' : 'Unmute'}
					onpointerdown={(e) => (touched = e.pointerType === 'touch')}
					onclick={pressSpeaker}
				>
					<Icon name={controls.volume > 0 ? 'volume' : 'mute'} size={18} />
				</button>
				<span class="pop">
					<span class="card">
						<input
							type="range"
							min="0"
							max="1"
							step="0.01"
							aria-label="Volume"
							aria-orientation="vertical"
							disabled={controls.stopped}
							value={controls.volume}
							oninput={(e) => controls.setVolume(Number(e.currentTarget.value))}
						/>
					</span>
				</span>
			</span>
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

	/* The title and the song's Like and ⋯ just after it. The title takes the room its words want,
	   up to what the cell has, but asks for no more than `--meta-min`, so a long title never
	   pushes the centre aside, and a narrow bar still shows the start of it. */
	.info {
		flex: 0 1 auto;
		display: grid;
		grid-template-columns: minmax(var(--meta-min), max-content);
		grid-auto-flow: column;
		grid-auto-columns: auto;
		align-items: center;
		gap: inherit;
	}

	.meta {
		display: flex;
		flex-direction: column;
		min-width: 0;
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

	.song-actions {
		display: flex;
		align-items: center;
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

	/* The slider stands above the button, drawn only while the button or the slider is hovered or
	   focused from the keyboard, or, with no hover, opened by a tap. It is faded out rather than
	   hidden, so Shift+Tab and a screen reader's cursor still reach it. The pop's padding bridges
	   the gap, so the pointer keeps it open on its way up. */
	.knob {
		position: relative;
		display: flex;
	}

	.pop {
		position: absolute;
		bottom: 100%;
		left: 50%;
		z-index: var(--z-panel);
		padding-bottom: var(--space-2);
		translate: -50% 0;
		opacity: 0;
		pointer-events: none;
		transition: opacity 0.12s ease;
	}

	.knob.open .pop,
	.knob:has(:focus-visible) .pop {
		opacity: 1;
		pointer-events: auto;
	}

	/* A touch screen's :hover stays where it was tapped, so only a pointer that hovers uses it. */
	@media (hover: hover) {
		.knob:hover .pop {
			opacity: 1;
			pointer-events: auto;
		}
	}

	.card {
		display: flex;
		padding: var(--space-3) var(--space-2);
		border-radius: var(--radius-m);
		background: var(--overlay-solid);
		box-shadow: var(--shadow);
	}

	/* Vertical, its low end at the bottom. */
	input[type='range'] {
		width: 20px;
		height: 100px;
		margin: 0;
		writing-mode: vertical-lr;
		direction: rtl;
		accent-color: var(--accent);
	}

	@media (prefers-reduced-motion: reduce) {
		.pop {
			transition: none;
		}
	}

	/* Narrower bars: the left cell closes up, which leaves the title and the Seek the room the ⋯
	   took, with some to spare for text wider than this machine's. */
	@container player-bar (width < 1000px) {
		.now {
			gap: var(--space-1);
		}
	}

	@container player-bar (width < 900px) {
		.time {
			display: none;
		}
	}

	/* The narrowest bars: the right cell gives up its dividers. */
	@container player-bar (width < 800px) {
		.modes::after,
		.volume::before {
			display: none;
		}
	}
</style>
