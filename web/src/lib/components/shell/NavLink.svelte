<script lang="ts">
	import Icon, { type IconName } from '../Icon.svelte';

	// One link of the sidebar: an icon and a label. As part of the rail the label is for
	// assistive technology and the tooltip only.
	let {
		href,
		icon,
		label,
		active = false,
		rail = false
	}: {
		/** Already resolved by the caller. */
		href: string;
		icon: IconName;
		label: string;
		active?: boolean;
		rail?: boolean;
	} = $props();
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved by the caller -->
<a
	{href}
	class:active
	class:rail
	aria-current={active ? 'page' : undefined}
	title={rail ? label : undefined}
>
	<Icon name={icon} size={20} on={active} />
	<span class:visually-hidden={rail}>{label}</span>
</a>

<!-- eslint-enable svelte/no-navigation-without-resolve -->

<style>
	a {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		height: 36px;
		padding: 0 var(--space-3);
		border-radius: var(--radius-m);
		color: var(--text-muted);
		font-weight: 500;
	}

	a.rail {
		justify-content: center;
		padding: 0;
	}

	a:hover {
		background: var(--surface-hover);
		color: var(--text);
		text-decoration: none;
	}

	a.active {
		background: var(--accent-soft);
		color: var(--accent);
	}

	span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
