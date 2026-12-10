<script lang="ts">
	// One entry of a `Menu`: an action, a radio or checkbox that says whether it is on, or a link.
	import type { Snippet } from 'svelte';
	import Icon, { type IconName } from '../Icon.svelte';

	let {
		kind = 'action',
		icon,
		onselect,
		href,
		checked,
		disabled,
		children
	}: {
		kind?: 'action' | 'radio' | 'checkbox';
		icon?: IconName;
		/** Called when it is chosen, by click, tap, Enter or Space. */
		onselect?: () => void;
		/** Makes it a link, so middle-click and opening in a new tab work. */
		href?: string;
		/** Whether a radio or checkbox is on. */
		checked?: boolean;
		/** Why it cannot be chosen now; it stays in the menu and in the keyboard's reach. */
		disabled?: string;
		children: Snippet;
	} = $props();

	const reasonId = $props.id();
	const role = $derived(
		href || kind === 'action' ? 'menuitem' : kind === 'radio' ? 'menuitemradio' : 'menuitemcheckbox'
	);

	function onclick(e: MouseEvent) {
		if (disabled) e.preventDefault();
		else onselect?.();
	}
</script>

<svelte:element
	this={href ? 'a' : 'button'}
	type={href ? undefined : 'button'}
	href={href && !disabled ? href : undefined}
	{role}
	tabindex="-1"
	class="item"
	aria-checked={role === 'menuitem' ? undefined : !!checked}
	aria-disabled={disabled ? true : undefined}
	aria-describedby={disabled ? reasonId : undefined}
	{onclick}
>
	{#if icon}<Icon name={icon} size={18} />{/if}
	<span class="label">{@render children()}</span>
	{#if kind === 'checkbox'}<span class="switch" class:on={checked} aria-hidden="true"></span>{/if}
	{#if disabled}<span class="reason" id={reasonId} aria-hidden="true">{disabled}</span>{/if}
</svelte:element>

<style>
	.item {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0 var(--space-2);
		width: 100%;
		min-height: 40px;
		padding: var(--space-1) var(--space-3);
		border: 0;
		border-radius: var(--radius-s);
		background: transparent;
		color: var(--text);
		font: inherit;
		text-align: left;
		text-decoration: none;
		cursor: pointer;
	}

	.item:focus-visible {
		background: color-mix(in oklch, var(--text) 10%, transparent);
		outline: none;
	}

	.item[aria-checked='true'] {
		color: var(--accent);
		font-weight: 500;
	}

	.item[aria-disabled='true'] {
		color: var(--muted);
		cursor: default;
	}

	.label {
		display: flex;
		flex: 1;
		align-items: center;
		gap: var(--space-2);
	}

	/* A checkbox is drawn as a switch, on or off. */
	.switch {
		position: relative;
		flex: none;
		width: 34px;
		height: 20px;
		border-radius: 10px;
		background: var(--surface-2);
		border: 1px solid var(--border);
		box-sizing: border-box;
	}

	.switch::after {
		content: '';
		position: absolute;
		top: 1px;
		left: 1px;
		width: 16px;
		height: 16px;
		border-radius: 50%;
		background: var(--text);
		transition: translate 0.12s ease-out;
	}

	.switch.on {
		background: var(--accent);
		border-color: var(--accent);
	}

	.switch.on::after {
		translate: 14px 0;
		background: var(--on-accent);
	}

	.reason {
		flex-basis: 100%;
		color: var(--muted);
		font-size: 12px;
		font-weight: 400;
	}

	@media (hover: hover) {
		.item:hover {
			background: color-mix(in oklch, var(--text) 10%, transparent);
			text-decoration: none;
		}
	}

	@media (pointer: coarse) {
		.item {
			min-height: 48px;
		}
	}

	@media (forced-colors: active) {
		.item:focus-visible {
			outline: 2px solid Highlight;
		}

		.item[aria-checked='true'] {
			color: Highlight;
		}

		.switch {
			border-color: ButtonText;
		}

		/* Off, the knob would otherwise be Canvas on Canvas. */
		.switch::after {
			background: ButtonText;
		}

		.switch.on {
			background: Highlight;
			border-color: Highlight;
		}

		.switch.on::after {
			background: HighlightText;
		}
	}
</style>
