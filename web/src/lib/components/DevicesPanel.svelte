<script lang="ts">
	import { shell } from '$lib/shell.svelte';
	import { connectivity } from '$lib/connectivity.svelte';
	import DeviceList from './DeviceList.svelte';
	import Panel from './Panel.svelte';
</script>

{#if shell.panel === 'devices'}
	<Panel
		title="Devices"
		subtitle={connectivity.state !== 'online'
			? `${connectivity.label}, so this may be out of date`
			: undefined}
		onclose={() => shell.close()}
	>
		<DeviceList />
	</Panel>
{/if}
