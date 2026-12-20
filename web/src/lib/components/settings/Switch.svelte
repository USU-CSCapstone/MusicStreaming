<script lang="ts">
	/**
	 * An on/off switch: a checkbox with `role="switch"` drawn as a track and a knob. It takes its
	 * name from the label it sits in.
	 */
	let {
		checked = $bindable(false),
		onchange
	}: {
		checked?: boolean;
		onchange?: (checked: boolean) => void;
	} = $props();
</script>

<input
	type="checkbox"
	role="switch"
	bind:checked
	onchange={(e) => onchange?.(e.currentTarget.checked)}
/>

<style>
	input {
		appearance: none;
		box-sizing: border-box;
		flex: none;
		position: relative;
		width: 40px;
		height: 24px;
		margin: 0;
		/* Transparent, so forced colours can draw the track's edge. */
		border: 1px solid transparent;
		border-radius: 12px;
		/* As visible off as the waveform's rest, on a light tile too. */
		background: color-mix(in oklch, var(--text) 22%, transparent);
		cursor: pointer;
	}

	input::after {
		content: '';
		position: absolute;
		top: 2px;
		left: 2px;
		width: 18px;
		height: 18px;
		border-radius: 50%;
		background: #fff;
	}

	input:checked {
		background: var(--accent);
	}

	input:checked::after {
		left: 17px;
	}

	input:focus-visible {
		outline: var(--focus-ring);
		outline-offset: 2px;
	}

	/* Forced colours replace the backgrounds: an off switch is an outlined track with a dark knob. */
	@media (forced-colors: active) {
		input {
			border-color: CanvasText;
		}

		input::after {
			background: CanvasText;
		}

		input:checked {
			background: Highlight;
			border-color: Highlight;
		}

		input:checked::after {
			background: HighlightText;
		}
	}
</style>
