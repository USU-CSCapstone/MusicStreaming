<script lang="ts">
	import { signOutMyOtherDevices } from '$lib/api/client';
	import ConfirmDialog from '$lib/components/ConfirmDialog.svelte';
	import DeviceList from '$lib/components/DeviceList.svelte';
	import SettingsPage from '$lib/components/settings/SettingsPage.svelte';
	import SettingsButton from '$lib/components/settings/SettingsButton.svelte';
	import SettingsSection from '$lib/components/settings/SettingsSection.svelte';
	import SettingsTile from '$lib/components/settings/SettingsTile.svelte';
	import { playback } from '$lib/playback.svelte';

	/** Whether the account is signed in on a device besides this one. */
	const hasOthers = $derived(playback.devices.some((d) => d.id !== playback.thisDevice));
	let signingOutOthers = $state(false);
</script>

<SettingsPage title="Devices">
	<SettingsSection title="Signed in">
		<SettingsTile>
			<p class="hint muted">
				Everywhere you're signed in. Music plays on one at a time, and any of the others can control
				it or take it over.
			</p>
			<DeviceList signOut />
			{#if hasOthers}
				<div>
					<SettingsButton onclick={() => (signingOutOthers = true)}>
						Sign out all other devices
					</SettingsButton>
				</div>
			{/if}
		</SettingsTile>
	</SettingsSection>
</SettingsPage>

{#if signingOutOthers}
	<ConfirmDialog
		title="Sign out your other devices?"
		confirmLabel="Sign out all other devices"
		danger
		action={() => signOutMyOtherDevices(fetch)}
		onclose={() => (signingOutOthers = false)}
	>
		<p>Every device but this one is signed out at once. You can sign in on them again.</p>
	</ConfirmDialog>
{/if}

<style>
	p {
		margin: 0;
		font-size: 13px;
	}
</style>
