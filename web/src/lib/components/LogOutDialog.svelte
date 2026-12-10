<script lang="ts">
	// The question `loggingOut` asks when logging out would delete plays and changes that have not
	// reached the server. Mounted once, in the shell, outside any menu that closes or page that is
	// left while it counts.
	import { plural } from '$lib/format';
	import { loggingOut as flow } from '$lib/log-out.svelte';
	import ConfirmDialog from './ConfirmDialog.svelte';

	/** What follows "reached the server" when some of the unsent were set aside. */
	function setAsideNote(unsent: number, setAside: number): string {
		if (setAside === 0) return '';
		if (unsent === 1) return ', and it was set aside';
		return setAside === unsent ? ', all set aside' : `, ${setAside} of them set aside`;
	}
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
			{plural(unsent, 'play or change', 'plays and changes')}
			{unsent === 1 ? "hasn't" : "haven't"} reached the server{setAsideNote(unsent, setAside)}. Log
			out anyway?
		</p>
	</ConfirmDialog>
{/if}
