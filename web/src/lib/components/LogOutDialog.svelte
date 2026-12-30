<script lang="ts">
	// The question `loggingOut` asks when logging out would delete plays and changes that have not
	// reached the server. Mounted once, in the shell, outside any menu that closes or page that is
	// left while it counts.
	import { loggingOut as flow } from '$lib/log-out.svelte';
	import ConfirmDialog from './ConfirmDialog.svelte';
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
