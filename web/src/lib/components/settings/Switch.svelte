<script lang="ts">
	import SwitchTrack from '../SwitchTrack.svelte';

	/**
	 * An on/off switch: a checkbox with `role="switch"`, laid invisibly over a `SwitchTrack`. It
	 * takes its name from the label it sits in.
	 */
	let {
		checked = $bindable(false),
		disabled = false,
		onchange
	}: {
		checked?: boolean;
		/** Shown dimmed, and cannot be changed. */
		disabled?: boolean;
		onchange?: (checked: boolean) => void;
	} = $props();
</script>

<span class="switch">
	<SwitchTrack on={checked} />
	<input
		type="checkbox"
		role="switch"
		bind:checked
		{disabled}
		onchange={(e) => onchange?.(e.currentTarget.checked)}
	/>
</span>

<style>
	.switch {
		display: flex;
		flex: none;
		position: relative;
		border-radius: 12px;
	}

	input {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		margin: 0;
		opacity: 0;
		cursor: pointer;
	}

	.switch:has(input:disabled) {
		opacity: 0.5;
	}

	input:disabled {
		cursor: default;
	}

	.switch:has(input:focus-visible) {
		outline: var(--focus-ring);
		outline-offset: 2px;
	}
</style>
