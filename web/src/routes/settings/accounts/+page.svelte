<script lang="ts">
	import { goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { AdminList } from '$lib/admin-list.svelte';
	import {
		ApiError,
		adminChangeLibraryAccess,
		adminDeleteUser,
		adminIssuePasswordReset,
		adminListUsers,
		adminSetUserRole,
		adminSetUserStatus,
		transferOwnership
	} from '$lib/api/client';
	import type { AdminUser } from '$lib/api/types';
	import ConfirmDialog from '$lib/components/ConfirmDialog.svelte';
	import CopyLink from '$lib/components/CopyLink.svelte';
	import SettingsButton from '$lib/components/settings/SettingsButton.svelte';
	import SettingsPage from '$lib/components/settings/SettingsPage.svelte';
	import SettingsSection from '$lib/components/settings/SettingsSection.svelte';
	import SettingsTile from '$lib/components/settings/SettingsTile.svelte';
	import AccountDevices from './AccountDevices.svelte';
	import AccountLibraries from './AccountLibraries.svelte';

	let { data } = $props();

	// Reset when the search changes or the page reloads its data.
	const list = $derived(
		new AdminList(data.users, (cursor) => adminListUsers(fetch, { q: data.q, cursor }))
	);

	const RANK = { user: 0, admin: 1, owner: 2 };
	const ROLES = { owner: 'Owner', admin: 'Admin', user: 'User' };

	/** Whether the viewer may act on `row`: only on an account they outrank, as the server decides. */
	const outranks = (row: AdminUser) => !!data.me && RANK[data.me.role] > RANK[row.role];

	let query = $derived(data.q);
	let suspending = $state<AdminUser | null>(null);
	let resetting = $state<AdminUser | null>(null);
	let deleting = $state<AdminUser | null>(null);
	let promoting = $state<AdminUser | null>(null);
	let demoting = $state<AdminUser | null>(null);
	let handing = $state<AdminUser | null>(null);
	/** The reset link just made, held only here: the server does not give the code again. */
	let issued = $state<{ username: string; link: string } | null>(null);
	let listError = $state<string | null>(null);
	/** The accounts ticked, by ID, kept here so a reloaded list neither loses nor misapplies them. */
	let selected = $state<string[]>([]);
	let bulkLibrary = $state('');
	let bulkBusy = $state(false);
	let bulkError = $state<string | null>(null);
	/** The panel open on each account: its libraries or its devices. */
	let panel = $state<Record<string, 'libraries' | 'devices' | undefined>>({});
	const MOST_AT_ONCE = 1000;
	const blocked = $derived(!bulkLibrary || bulkBusy || selected.length > MOST_AT_ONCE);

	let busy = $state<Record<string, boolean>>({});
	let rowError = $state<Record<string, string>>({});

	function message(e: unknown): string {
		return e instanceof ApiError ? e.message : 'Something went wrong. Try again.';
	}

	function search(e: SubmitEvent) {
		e.preventDefault();
		const params = new URLSearchParams({ q: query.trim() });
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve() plus a query string
		void goto(`${resolve('/settings/accounts')}?${params}`, { keepFocus: true });
	}

	/**
	 * Sets the account's status and shows it as the server answers. Suspending drops a reset link
	 * shown for it, which the suspension cancelled.
	 */
	async function setStatus(row: AdminUser, status: AdminUser['status']) {
		list.replace(await adminSetUserStatus(fetch, row.id, status));
		if (status === 'suspended' && issued?.username === row.username) issued = null;
	}

	async function restore(row: AdminUser) {
		busy[row.id] = true;
		delete rowError[row.id];
		try {
			await setStatus(row, 'active');
		} catch (err) {
			rowError[row.id] = message(err);
		} finally {
			busy[row.id] = false;
		}
	}

	/** Makes the account's reset link, keeps it for showing, and marks the row as waiting for it. */
	async function issueReset(row: AdminUser, password: string) {
		const made = await adminIssuePasswordReset(fetch, row.id, { password });
		issued = {
			username: row.username,
			link: `${location.origin}${resolve('/reset')}#${made.code}`
		};
		list.replace({ ...row, resetPending: true });
	}

	/**
	 * Deletes the account, then drops its row, its place in the selection and a reset link shown
	 * for it, which the deletion cancelled.
	 */
	async function remove(row: AdminUser, password: string) {
		await adminDeleteUser(fetch, row.id, { password });
		list.remove(row.id);
		selected = selected.filter((id) => id !== row.id);
		if (issued?.username === row.username) issued = null;
	}

	/**
	 * Gives the account `role` and shows it as the server answers, dropping a reset link shown for
	 * it, which the change cancelled.
	 */
	async function setRole(row: AdminUser, role: 'admin' | 'user', password: string) {
		list.replace(await adminSetUserRole(fetch, row.id, { role, password }));
		if (issued?.username === row.username) issued = null;
	}

	/**
	 * Hands ownership to the account, then reloads so the page shows the viewer as an admin. The
	 * transfer cancelled every admin's reset link, and the viewer may no longer act on the
	 * accounts ticked, so both are dropped.
	 */
	async function transfer(row: AdminUser, password: string) {
		await transferOwnership(fetch, { userId: row.id, password });
		await invalidateAll();
		issued = null;
		selected = [];
	}

	function toggle(row: AdminUser, which: 'libraries' | 'devices') {
		panel[row.id] = panel[row.id] === which ? undefined : which;
	}

	/** Grants or revokes the chosen library for the selection, then reads the list again. */
	async function change(action: 'grant' | 'revoke') {
		bulkBusy = true;
		bulkError = null;
		try {
			await adminChangeLibraryAccess(fetch, {
				userIds: [...selected],
				libraryIds: [bulkLibrary],
				action
			});
			selected = [];
			await list.reload();
		} catch (err) {
			bulkError = message(err);
		} finally {
			bulkBusy = false;
		}
	}

	async function more() {
		listError = null;
		try {
			await list.loadMore();
		} catch (err) {
			listError = message(err);
		}
	}
</script>

<SettingsPage
	title="Accounts"
	subtitle="Find an account and manage its access, status, password and role."
>
	<SettingsSection title="All accounts">
		{#if issued}
			<SettingsTile>
				<div class="made">
					<h3>Reset link for {issued.username}</h3>
					<CopyLink url={issued.link} />
					<p class="muted small">
						It is shown only now, and lasts 24 hours. It works only where this address works: if you
						are using an address on your home network, people elsewhere cannot open it. Making
						another link replaces this one.
					</p>
					<SettingsButton onclick={() => (issued = null)}>Done</SettingsButton>
				</div>
			</SettingsTile>
		{/if}
		<div class="find">
			<form class="search" role="search" onsubmit={search}>
				<input
					type="search"
					aria-label="Search accounts"
					placeholder="Name or username"
					bind:value={query}
				/>
				<SettingsButton type="submit">Search</SettingsButton>
			</form>
			<a class="invite" href={resolve('/settings/invites')}>Invite</a>
		</div>
		{#if list.items.length === 0}
			<p class="muted">{data.q ? 'No account matches that search.' : 'No accounts.'}</p>
		{:else}
			{#if selected.length > 0}
				<SettingsTile>
					<div class="bulk" role="group" aria-label="Selected accounts">
						<strong>{selected.length} selected</strong>
						<select
							aria-label="Library for the selection"
							bind:value={bulkLibrary}
							disabled={bulkBusy}
						>
							<option value="">Choose a library</option>
							{#each data.libraries as library (library.id)}
								<option value={library.id}>{library.name}</option>
							{/each}
						</select>
						<SettingsButton disabled={blocked} onclick={() => change('grant')}>Grant</SettingsButton
						>
						<SettingsButton disabled={blocked} onclick={() => change('revoke')}>
							Revoke
						</SettingsButton>
						<SettingsButton disabled={bulkBusy} onclick={() => (selected = [])}>
							Clear
						</SettingsButton>
						{#if selected.length > MOST_AT_ONCE}
							<p class="muted small">Change at most 1,000 accounts at once. Clear some.</p>
						{/if}
						{#if bulkError}<p class="error" role="alert">{bulkError}</p>{/if}
					</div>
				</SettingsTile>
			{/if}
			<SettingsTile as="ul">
				{#each list.items as row (row.id)}
					<li class="account">
						<div class="top">
							{#if outranks(row)}
								<input
									type="checkbox"
									aria-label="Select {row.username}"
									value={row.id}
									bind:group={selected}
								/>
							{/if}
							<span class="avatar" aria-hidden="true">{row.displayName.charAt(0)}</span>
							<div class="who">
								<strong>{row.displayName}</strong>
								<span class="muted small">{row.username}</span>
							</div>
							<p class="tags small">
								<span>{ROLES[row.role]}</span>
								{#if row.status === 'suspended'}<span class="flag">Suspended</span>{/if}
								{#if row.resetPending}<span class="flag">Reset pending</span>{/if}
							</p>
							{#if outranks(row)}
								{#if row.status === 'suspended'}
									<SettingsButton disabled={busy[row.id]} onclick={() => restore(row)}>
										Restore
									</SettingsButton>
								{:else}
									<SettingsButton onclick={() => (suspending = row)}>Suspend</SettingsButton>
								{/if}
							{/if}
						</div>
						{#if outranks(row)}
							<div class="panels">
								<SettingsButton
									aria-expanded={panel[row.id] === 'libraries'}
									onclick={() => toggle(row, 'libraries')}
								>
									Libraries
								</SettingsButton>
								<SettingsButton
									aria-expanded={panel[row.id] === 'devices'}
									onclick={() => toggle(row, 'devices')}
								>
									Devices
								</SettingsButton>
								<SettingsButton onclick={() => (resetting = row)}>Reset password</SettingsButton>
								{#if data.me?.role === 'owner' && row.status === 'active'}
									{#if row.role === 'user'}
										<SettingsButton onclick={() => (promoting = row)}>Make admin</SettingsButton>
									{:else if row.role === 'admin'}
										<SettingsButton onclick={() => (demoting = row)}>Remove admin</SettingsButton>
										<SettingsButton onclick={() => (handing = row)}>Make owner</SettingsButton>
									{/if}
								{/if}
								<SettingsButton onclick={() => (deleting = row)}>Delete</SettingsButton>
							</div>
							{#if panel[row.id] === 'libraries'}
								<!-- Restarts on a new row, so the boxes show the grants the server now has. -->
								{#key row}
									<AccountLibraries
										{row}
										libraries={data.libraries}
										onsaved={(user) => list.replace(user)}
									/>
								{/key}
							{:else if panel[row.id] === 'devices'}
								<AccountDevices {row} />
							{/if}
						{/if}
						{#if rowError[row.id]}<p class="error" role="alert">{rowError[row.id]}</p>{/if}
					</li>
				{/each}
			</SettingsTile>
			{#if listError}<p class="error" role="alert">{listError}</p>{/if}
			{#if list.hasMore}
				<div><SettingsButton onclick={more}>Load more</SettingsButton></div>
			{/if}
		{/if}
	</SettingsSection>
</SettingsPage>

{#if suspending}
	{@const row = suspending}
	<ConfirmDialog
		title={`Suspend ${row.username}?`}
		confirmLabel="Suspend"
		danger
		action={() => setStatus(row, 'suspended')}
		onclose={() => (suspending = null)}
	>
		<p>
			{row.username} is signed out of every device at once and cannot sign in until you restore the account.
			Nothing they have is lost.
		</p>
	</ConfirmDialog>
{/if}

{#if resetting}
	{@const row = resetting}
	<ConfirmDialog
		title={`Reset ${row.username}’s password?`}
		confirmLabel="Reset password"
		password
		action={(password) => issueReset(row, password)}
		onclose={() => (resetting = null)}
	>
		<p>
			You get a link to give {row.username}, who uses it to choose a new password. Using it signs
			them out of every device.
		</p>
	</ConfirmDialog>
{/if}

{#if deleting}
	{@const row = deleting}
	<ConfirmDialog
		title={`Delete ${row.username}?`}
		confirmLabel="Delete"
		danger
		password
		action={(password) => remove(row, password)}
		onclose={() => (deleting = null)}
	>
		<p>
			{row.username}’s playlists, listening history, likes and devices go for good, and they are
			signed out everywhere. No music files are touched. Plugins {row.username} connected keep what they
			already received. This cannot be undone.
		</p>
	</ConfirmDialog>
{/if}

{#if promoting}
	{@const row = promoting}
	<ConfirmDialog
		title={`Make ${row.username} an admin?`}
		confirmLabel="Make admin"
		password
		action={(password) => setRole(row, 'admin', password)}
		onclose={() => (promoting = null)}
	>
		<p>
			{row.username} gets every library and the admin pages. A pending reset link for the account is cancelled.
		</p>
	</ConfirmDialog>
{/if}

{#if demoting}
	{@const row = demoting}
	<ConfirmDialog
		title={`Remove admin from ${row.username}?`}
		confirmLabel="Remove admin"
		password
		action={(password) => setRole(row, 'user', password)}
		onclose={() => (demoting = null)}
	>
		<p>
			{row.username} returns to the libraries they were granted before, loses the admin pages, and their
			pending invites are revoked. A pending reset link for the account is cancelled.
		</p>
	</ConfirmDialog>
{/if}

{#if handing}
	{@const row = handing}
	<ConfirmDialog
		title={`Make ${row.username} the owner?`}
		confirmLabel="Make owner"
		danger
		password
		action={(password) => transfer(row, password)}
		onclose={() => (handing = null)}
	>
		<p>
			{row.username} becomes the owner. You become an admin, and you cannot undo it yourself: only {row.username}
			can hand ownership back.
		</p>
	</ConfirmDialog>
{/if}

<style>
	.made {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: var(--space-2);
	}

	.made h3 {
		margin: 0;
	}

	.find {
		display: flex;
		gap: var(--space-3);
	}

	.search {
		display: flex;
		flex: 1;
		gap: var(--space-3);
		min-width: 0;
	}

	.search input {
		flex: 1;
		min-width: 0;
		height: 36px;
		padding: 0 var(--space-3);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
		background: var(--content-solid);
		color: var(--text);
		font: inherit;
	}

	.invite {
		display: inline-flex;
		align-items: center;
		flex: none;
		height: 34px;
		padding: 0 14px;
		border-radius: 17px;
		background: var(--accent);
		color: var(--on-accent);
		font-weight: 600;
		text-decoration: none;
		white-space: nowrap;
	}

	/* The same finger-sized target as the settings buttons beside it. */
	@media (pointer: coarse) {
		.invite {
			height: 44px;
		}
	}

	.account {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		overflow-wrap: anywhere;
	}

	.top {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}

	.top input[type='checkbox'] {
		flex-shrink: 0;
		width: 20px;
		height: 20px;
	}

	.avatar {
		display: grid;
		place-items: center;
		flex: none;
		width: 36px;
		height: 36px;
		border-radius: 50%;
		background: var(--fill-hover);
		font-weight: 700;
		text-transform: uppercase;
	}

	.who {
		flex: 1;
		display: flex;
		flex-direction: column;
		min-width: 0;
	}

	.panels,
	.bulk {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-3);
	}

	.bulk select {
		min-width: 0;
		height: 36px;
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
		background: var(--content-solid);
		color: var(--text);
		font: inherit;
	}

	.panels :global(button[aria-expanded='true']) {
		background: var(--accent-wash);
		color: var(--accent);
	}

	.tags {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
	}

	.flag {
		color: var(--accent);
		font-weight: 600;
	}

	p {
		margin: 0;
	}

	.small {
		font-size: 13px;
	}

	.error {
		color: var(--danger);
	}
</style>
