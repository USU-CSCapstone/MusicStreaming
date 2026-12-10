<script lang="ts">
	import SettingsRow from './SettingsRow.svelte';
	import Switch from './Switch.svelte';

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

<SettingsRow as="label" {name} {hint}>
	<Switch bind:checked {onchange} />
</SettingsRow>
