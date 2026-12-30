<script lang="ts">
	import type { HTMLButtonAttributes } from 'svelte/elements';

	/** The pill button of a settings row. */
	let { children, ...rest }: HTMLButtonAttributes = $props();
</script>

<button type="button" {...rest}>{@render children?.()}</button>

<style>
	button {
		height: 34px;
		padding: 0 14px;
		border: 1px solid var(--line);
		border-radius: 17px;
		background: transparent;
		font-weight: 600;
		cursor: pointer;
	}

	button:hover {
		background: var(--surface-hover);
	}

	button:disabled {
		opacity: 0.6;
		cursor: default;
	}

	/* A finger needs a larger target than a pointer does. */
	@media (pointer: coarse) {
		button {
			height: 44px;
		}
	}
</style>
