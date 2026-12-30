<script lang="ts" module>
	import { ICONS, type IconShape } from '$lib/icon-paths';

	export type IconName = keyof typeof ICONS;

	/** Every icon name, for specs that draw the whole set. */
	export const iconNames = Object.keys(ICONS) as IconName[];
</script>

<script lang="ts">
	let {
		name,
		size = 20,
		on = false
	}: {
		name: IconName;
		size?: number;
		/** Drawn solid, where the icon has a solid form: what it stands for is on, or is where the user is. */
		on?: boolean;
	} = $props();

	const shape = $derived<IconShape>(ICONS[name]);
</script>

<svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
	{#if shape.stroked}
		<path
			d={shape.d}
			fill="none"
			stroke="currentColor"
			stroke-width="24"
			stroke-linecap="round"
			stroke-linejoin="round"
		/>
	{:else}
		<path d={(on && shape.on) || shape.d} />
	{/if}
</svg>
