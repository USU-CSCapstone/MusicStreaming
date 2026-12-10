<script lang="ts">
	// The question a `LogOutFlow` asks when logging out would delete plays and changes that have
	// not reached the server. Drawn beside whatever offers Log out, outside any menu that closes.
	import type { LogOutFlow } from '$lib/log-out.svelte';
	import ConfirmDialog from './ConfirmDialog.svelte';

	let { flow }: { flow: LogOutFlow } = $props();
</script>

{#if flow.left}
	{@const { unsent, setAside } = flow.left}
	<ConfirmDialog
		title="Not everything has reached the server"
		confirmLabel="Log out anyway"
		danger
		action={() => flow.confirm()}
		onclose={() => flow.cancel()}
	>
		<p>
			{unsent} plays and changes haven't reached the server{setAside
				? `, ${setAside} of them set aside`
				: ''}. Log out anyway?
		</p>
	</ConfirmDialog>
{/if}
