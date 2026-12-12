<script lang="ts">
	import { page } from '$app/state';
	import { changeMyPassword } from '$lib/api/client';
	import type { User } from '$lib/api/types';
	import SettingsPage from '$lib/components/settings/SettingsPage.svelte';
	import SettingsButton from '$lib/components/settings/SettingsButton.svelte';
	import SettingsRow from '$lib/components/settings/SettingsRow.svelte';
	import SettingsSection from '$lib/components/settings/SettingsSection.svelte';
	import SettingsTile from '$lib/components/settings/SettingsTile.svelte';
	import { logOut } from '$lib/session';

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

	let busy = $state(false);
	/**
	 * How many plays and changes have not reached the server, once logging out found some: the user
	 * is asked before they are deleted. Those set aside are among them.
	 */
	let unsent = $state(0);
	/** How many of `unsent` were set aside. */
	let unsentAside = $state(0);

	/** Logs out, once the user has agreed to lose what has not reached the server, if any. */
	async function endSession(anyway = false) {
		if (!me) return;
		busy = true;
		const left = await logOut(me.id, anyway);
		if (left) ({ unsent, setAside: unsentAside } = left);
		busy = false;
	}
</script>

<SettingsPage title="Profile">
	{#if me}
		<SettingsSection title="You">
			<SettingsTile>
				<SettingsRow name={me.displayName} hint="{me.username} · {roles[me.role]}">
					{#if unsent === 0}
						<SettingsButton onclick={() => endSession()} disabled={busy}>
							{busy ? 'Logging out…' : 'Log out'}
						</SettingsButton>
					{/if}
				</SettingsRow>
				{#if unsent > 0}
					<SettingsRow name="Not everything has reached the server">
						{#snippet below()}
							<p role="alert" class="hint">
								{unsent} plays and changes haven't reached the server{unsentAside
									? `, ${unsentAside} of them set aside`
									: ''}. Log out anyway?
							</p>
						{/snippet}
						<SettingsButton onclick={() => endSession(true)} disabled={busy}>
							Log out anyway
						</SettingsButton>
						<SettingsButton onclick={() => (unsent = 0)} disabled={busy}>Cancel</SettingsButton>
					</SettingsRow>
				{/if}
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
