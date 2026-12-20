<script lang="ts">
	import { formatDuration } from '$lib/format';
	import { wavePath } from '$lib/waveform-path';

	let {
		points,
		position,
		duration,
		onseek,
		seekable = true,
		height = 40,
		label = 'Seek'
	}: {
		/** Null draws a plain bar: not analyzed yet, or nothing playing. */
		points: Uint8Array | null;
		/** Seconds. */
		position: number;
		duration: number;
		onseek: (seconds: number) => void;
		/** False shows the position without letting it be moved. */
		seekable?: boolean;
		height?: number;
		label?: string;
	} = $props();

	const uid = $props.id();
	const clipId = `played-${uid}`;

	let width = $state(0);
	/** While dragging, the position under the pointer; committed on release. */
	let dragging = $state<number | null>(null);

	const path = $derived(wavePath(points, width, height));
	const shown = $derived(dragging ?? position);
	const progress = $derived(duration > 0 ? Math.min(1, Math.max(0, shown / duration)) : 0);
	const disabled = $derived(duration <= 0 || !seekable);

	function at(e: PointerEvent, el: HTMLElement): number {
		const rect = el.getBoundingClientRect();
		return (Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) || 0) * duration;
	}

	function down(e: PointerEvent) {
		if (disabled || e.button !== 0) return;
		const el = e.currentTarget as HTMLElement;
		el.setPointerCapture(e.pointerId);
		dragging = at(e, el);
	}

	function move(e: PointerEvent) {
		if (dragging !== null) dragging = at(e, e.currentTarget as HTMLElement);
	}

	function up(e: PointerEvent) {
		if (dragging === null) return;
		onseek(at(e, e.currentTarget as HTMLElement));
		dragging = null;
	}

	// The keyboard path never depends on seeing the shape (`requirements/playback.md` §3).
	function key(e: KeyboardEvent) {
		if (disabled) return;
		const steps: Record<string, number> = {
			ArrowLeft: -5,
			ArrowDown: -5,
			ArrowRight: 5,
			ArrowUp: 5,
			PageDown: -30,
			PageUp: 30
		};
		if (e.key in steps) onseek(Math.min(duration, Math.max(0, position + steps[e.key])));
		else if (e.key === 'Home') onseek(0);
		else if (e.key === 'End') onseek(Math.max(0, duration - 1));
		else return;
		e.preventDefault();
	}
</script>

<div
	class="wave"
	class:disabled
	style:height="{height}px"
	bind:clientWidth={width}
	role="slider"
	tabindex={disabled ? -1 : 0}
	aria-label={label}
	aria-valuemin={0}
	aria-valuemax={Math.round(duration)}
	aria-valuenow={Math.round(shown)}
	aria-valuetext="{formatDuration(shown * 1e6)} of {formatDuration(duration * 1e6)}"
	aria-disabled={disabled}
	onpointerdown={down}
	onpointermove={move}
	onpointerup={up}
	onpointercancel={() => (dragging = null)}
	onkeydown={key}
>
	<svg class:plain={!points?.length} viewBox="0 0 {width} {height}" aria-hidden="true">
		<defs>
			<clipPath id={clipId}>
				<rect x="0" y="0" width={progress * width} {height} />
			</clipPath>
		</defs>
		<path class="rest" d={path} />
		<path class="played" d={path} clip-path="url(#{clipId})" />
	</svg>
</div>

<style>
	.wave {
		position: relative;
		width: 100%;
		display: flex;
		align-items: center;
		cursor: pointer;
		touch-action: none;
		border-radius: 4px;
	}

	.wave.disabled {
		cursor: default;
	}

	svg {
		width: 100%;
		height: 100%;
		display: block;
	}

	.rest {
		fill: var(--wave-rest);
	}

	.played {
		fill: var(--accent);
	}
</style>
