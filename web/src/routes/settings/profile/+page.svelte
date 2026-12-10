<script lang="ts">
	import { page } from '$app/state';
	import { changeMyPassword } from '$lib/api/client';
	import type { User } from '$lib/api/types';
	import LogOutDialog from '$lib/components/LogOutDialog.svelte';
	import SettingsPage from '$lib/components/settings/SettingsPage.svelte';
	import SettingsButton from '$lib/components/settings/SettingsButton.svelte';
	import SettingsRow from '$lib/components/settings/SettingsRow.svelte';
	import SettingsSection from '$lib/components/settings/SettingsSection.svelte';
	import SettingsTile from '$lib/components/settings/SettingsTile.svelte';
	import { LogOutFlow } from '$lib/log-out.svelte';

	const me = $derived(page.data.me);
	const roles: Record<User['role'], string> = { owner: 'Owner', admin: 'Admin', user: 'User' };

	let currentPassword = $state('');
	let newPassword = $state('');
	let newPasswordAgain = $state('');
	let changingPassword = $state(false);
	let passwordError = $state('');
	let passwordChanged = $state(false);

	/**
	 * Changes the password once the new one is typed twice alike. A refusal, a wrong current
	 * password included, is shown on the form, which keeps what was typed; the session goes on.
	 */
	async function changePassword(event: SubmitEvent) {
		event.preventDefault();
		passwordChanged = false;
		passwordError = '';
		if (newPassword !== newPasswordAgain) {
			passwordError = 'The new passwords do not match.';
			return;
		}
		changingPassword = true;
		try {
			await changeMyPassword(fetch, { currentPassword, newPassword });
			currentPassword = newPassword = newPasswordAgain = '';
			passwordChanged = true;
		} catch (e) {
			passwordError = e instanceof Error ? e.message : String(e);
		} finally {
			changingPassword = false;
		}
	}

	const logOut = new LogOutFlow(() => me?.id);
</script>

<SettingsPage title="Profile">
	{#if me}
		<SettingsSection title="You">
			<SettingsTile>
				<SettingsRow name={me.displayName} hint="{me.username} · {roles[me.role]}">
					<SettingsButton onclick={() => logOut.start()} disabled={logOut.busy}>
						{logOut.busy ? 'Logging out…' : 'Log out'}
					</SettingsButton>
				</SettingsRow>
				<!-- Told in the app, not only in documentation (`requirements/users.md` §8). -->
				<p class="hint muted">
					The admins of this server can see your listening data: your playlists, queues, downloads,
					history, and statistics. They can't sign in as you or change any of it.
				</p>
			</SettingsTile>
		</SettingsSection>

		<SettingsSection title="Change password">
			<SettingsTile>
				<form onsubmit={changePassword}>
					<label>
						Current password
						<input
							type="password"
							bind:value={currentPassword}
							required
							autocomplete="current-password"
						/>
					</label>
					<label>
						New password
						<input type="password" bind:value={newPassword} required autocomplete="new-password" />
					</label>
					<label>
						New password again
						<input
							type="password"
							bind:value={newPasswordAgain}
							required
							autocomplete="new-password"
						/>
					</label>
					{#if passwordError}<p class="error" role="alert">{passwordError}</p>{/if}
					{#if passwordChanged}
						<p role="status">Your password was changed and your other devices were signed out.</p>
					{/if}
					<SettingsButton type="submit" disabled={changingPassword}>
						{changingPassword ? 'Changing…' : 'Change password'}
					</SettingsButton>
				</form>
			</SettingsTile>
		</SettingsSection>
	{/if}
</SettingsPage>
<LogOutDialog flow={logOut} />

<style>
	p {
		margin: 0;
	}

	.hint {
		font-size: 13px;
	}

	.error {
		color: var(--danger);
	}

	form {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: var(--space-3);
	}

	label {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		width: 100%;
	}

	input {
		height: 36px;
		padding: 0 var(--space-3);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
		background: var(--surface);
		color: var(--text);
		font: inherit;
	}
</style>
