<script lang="ts">
	/**
	 * What a switch looks like: a track and a knob, on or off. Only drawn: whatever it sits in is
	 * the control, so it is hidden from assistive technology.
	 */
	let { on = false }: { on?: boolean } = $props();
</script>

<span class="track" class:on aria-hidden="true"></span>

<style>
	.track {
		display: block;
		box-sizing: border-box;
		flex: none;
		position: relative;
		width: 40px;
		height: 24px;
		/* Transparent, so forced colours can draw the track's edge. */
		border: 1px solid transparent;
		border-radius: 12px;
		/* As visible off as the waveform's rest, on a light tile too. */
		background: color-mix(in oklch, var(--text) 22%, transparent);
	}

	.track::after {
		content: '';
		position: absolute;
		top: 2px;
		left: 2px;
		width: 18px;
		height: 18px;
		border-radius: 50%;
		background: #fff;
	}

	.on {
		background: var(--accent);
	}

	.on::after {
		left: 17px;
	}

	/* Forced colours replace the backgrounds: an off switch is an outlined track with a dark knob. */
	@media (forced-colors: active) {
		.track {
			border-color: CanvasText;
		}

		.track::after {
			background: CanvasText;
		}

		.on {
			background: Highlight;
			border-color: Highlight;
		}

		.on::after {
			background: HighlightText;
		}
	}
</style>
