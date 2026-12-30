<script lang="ts">
	// The player bar's volume: the speaker button, which mutes, and the slider above it. The slider
	// is drawn only while the button or the slider is hovered or focused from the keyboard, when it
	// stands up above the button: a bar filled as far as the volume, with nothing to grab, since a
	// press or a drag anywhere on it sets it.
	import { controls } from '$lib/controls.svelte';
	import { playback } from '$lib/playback.svelte';
	import { realtime } from '$lib/realtime.svelte';
	import Icon from '../Icon.svelte';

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
</script>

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
			<span class="card" style:--level={controls.volume}>
				<span class="bar" aria-hidden="true"></span>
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

<style>
	.volume {
		display: flex;
		flex: none;
		align-items: center;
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
		position: relative;
		display: grid;
		place-items: center;
		padding: var(--space-3) var(--space-2);
		border-radius: 999px;
		background: var(--overlay-solid);
		box-shadow: var(--shadow);
	}

	/* What is seen of the slider. The input lies over it undrawn, for the pointer, the keys and
	   assistive technology, as no browser styles its own vertical one the same. */
	.bar {
		position: relative;
		grid-area: 1 / 1;
		width: 6px;
		height: 108px;
		overflow: hidden;
		border-radius: 3px;
		background: var(--wave-rest);
		transition: width 0.12s ease;
	}

	.bar::after {
		content: '';
		position: absolute;
		inset: 0;
		background: var(--accent);
		transform: scaleY(var(--level));
		transform-origin: 50% 100%;
	}

	.card:hover .bar {
		width: 8px;
	}

	.card:has(:focus-visible) {
		outline: var(--focus-ring);
	}

	.card:has(:disabled) .bar {
		opacity: 0.5;
	}

	/* Vertical, its low end at the bottom. */
	input[type='range'] {
		appearance: none;
		-webkit-appearance: none;
		grid-area: 1 / 1;
		z-index: 1;
		width: 28px;
		height: 108px;
		margin: 0;
		background: transparent;
		cursor: pointer;
		writing-mode: vertical-lr;
		direction: rtl;
	}

	input[type='range']:focus-visible {
		outline: none;
	}

	/* A handle takes its own length out of the slider's, so one a pixel long keeps the level under
	   the pointer. */
	input[type='range']::-webkit-slider-thumb {
		-webkit-appearance: none;
		width: 28px;
		height: 1px;
		background: transparent;
	}

	input[type='range']::-moz-range-thumb {
		width: 28px;
		height: 1px;
		border: 0;
		background: transparent;
	}

	@media (forced-colors: active) {
		.bar {
			border: 1px solid CanvasText;
		}

		.bar::after {
			forced-color-adjust: none;
			background: Highlight;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.pop,
		.bar {
			transition: none;
		}
	}
</style>
