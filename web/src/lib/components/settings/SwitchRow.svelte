<script lang="ts">
	/** One row of a settings tile: what a setting is called, a hint, and its switch. */
	let {
		name,
		hint,
		checked = $bindable(false),
		onchange
	}: {
		name: string;
		hint: string;
		checked?: boolean;
		onchange?: (checked: boolean) => void;
	} = $props();
</script>

<label class="row">
	<div>
		<div class="name">{name}</div>
		<div class="hint muted">{hint}</div>
	</div>
	<input
		type="checkbox"
		role="switch"
		bind:checked
		onchange={(e) => onchange?.(e.currentTarget.checked)}
	/>
</label>

<style>
	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 20px;
		cursor: pointer;
	}

	.name {
		font-weight: 600;
	}

	.hint {
		font-size: 13px;
	}

	input {
		appearance: none;
		flex: none;
		position: relative;
		width: 40px;
		height: 24px;
		margin: 0;
		border-radius: 12px;
		/* As visible off as the waveform's rest, on a light tile too. */
		background: color-mix(in oklch, var(--text) 22%, transparent);
		cursor: pointer;
	}

	input::after {
		content: '';
		position: absolute;
		top: 3px;
		left: 3px;
		width: 18px;
		height: 18px;
		border-radius: 50%;
		background: #fff;
	}

	input:checked {
		background: var(--accent);
	}

	input:checked::after {
		left: 19px;
	}

	input:focus-visible {
		outline: var(--focus-ring);
		outline-offset: 2px;
	}

	@media (forced-colors: active) {
		input:checked {
			background: Highlight;
		}
	}
</style>
