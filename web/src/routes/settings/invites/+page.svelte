<script lang="ts">
	import { resolve } from '$app/paths';
	import { AdminList } from '$lib/admin-list.svelte';
	import {
		ApiError,
		adminCreateInvite,
		adminListInvites,
		adminRevokeInvite
	} from '$lib/api/client';
	import type { Invite } from '$lib/api/types';
	import CopyLink from '$lib/components/CopyLink.svelte';
	import SettingsButton from '$lib/components/settings/SettingsButton.svelte';
	import SettingsPage from '$lib/components/settings/SettingsPage.svelte';
	import SettingsRow from '$lib/components/settings/SettingsRow.svelte';
	import SettingsSection from '$lib/components/settings/SettingsSection.svelte';
	import SettingsTile from '$lib/components/settings/SettingsTile.svelte';

	let { data } = $props();

	// Reset when the page reloads its data.
	const list = $derived(new AdminList(data.invites, (cursor) => adminListInvites(fetch, cursor)));
	const libraryNames = $derived(new Map(data.libraries.map((l) => [l.id, l.name])));

	const STATES: Record<Invite['status'], string> = {
		pending: 'Pending',
		redeemed: 'Redeemed',
		revoked: 'Revoked',
		expired: 'Expired'
	};

	let chosen = $state<string[]>([]);
	let days = $state(7);
	let creating = $state(false);
	let formError = $state<string | null>(null);
	/** The link of the invite just made, held only here: the server does not give the code again. */
	let link = $state<string | null>(null);
	let listError = $state<string | null>(null);
	let busy = $state<Record<string, boolean>>({});
	let rowError = $state<Record<string, string>>({});

	function message(e: unknown): string {
		return e instanceof ApiError ? e.message : 'Something went wrong. Try again.';
	}

	async function create(e: SubmitEvent) {
		e.preventDefault();
		creating = true;
		formError = null;
		try {
			const made = await adminCreateInvite(fetch, { libraryIds: chosen, expiresInDays: days });
			link = `${location.origin}${resolve('/invite')}#${made.code}`;
			chosen = [];
			await list.reload().catch(() => {});
		} catch (err) {
			formError = message(err);
		} finally {
			creating = false;
		}
	}

	async function revoke(invite: Invite) {
		busy[invite.id] = true;
		delete rowError[invite.id];
		try {
			list.replace(await adminRevokeInvite(fetch, invite.id));
		} catch (err) {
			rowError[invite.id] = message(err);
		} finally {
			busy[invite.id] = false;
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

	const when = (iso: string) => new Date(iso).toLocaleString();

	/** The dates that matter for the invite's state. */
	function dates(i: Invite): string {
		const made = `Created ${when(i.createdAt)}`;
		if (i.status === 'redeemed' && i.redeemedAt) return `${made} · Redeemed ${when(i.redeemedAt)}`;
		if (i.status === 'pending') return `${made} · Expires ${when(i.expiresAt)}`;
		return i.status === 'expired' ? `${made} · Expired ${when(i.expiresAt)}` : made;
	}
</script>

<SettingsPage title="Invites" subtitle="Let people join with a link you share.">
	<SettingsSection title="New invite">
		<SettingsTile>
			<div>
				<form onsubmit={create}>
					<fieldset disabled={creating}>
						<legend>Libraries they can reach</legend>
						{#if data.libraries.length === 0}
							<p class="muted">No libraries yet.</p>
						{/if}
						{#each data.libraries as library (library.id)}
							<label class="check">
								<input type="checkbox" value={library.id} bind:group={chosen} />
								{library.name}
							</label>
						{/each}
					</fieldset>
					<label class="days">
						Days until it expires
						<input
							type="number"
							min="1"
							max="30"
							step="1"
							required
							bind:value={days}
							disabled={creating}
						/>
					</label>
					<SettingsButton type="submit" disabled={creating}>
						{creating ? 'Creating…' : 'Create invite'}
					</SettingsButton>
				</form>
				{#if formError}<p class="error" role="alert">{formError}</p>{/if}
			</div>
			{#if link}
				<div class="made">
					<h3>Share this link</h3>
					<CopyLink url={link} />
					<p class="muted small">
						It is shown only now, and works once. It works only where this address works: if you are
						using an address on your home network, people elsewhere cannot open it.
					</p>
				</div>
			{/if}
		</SettingsTile>
	</SettingsSection>

	<SettingsSection title="All invites">
		{#if list.items.length === 0}
			<p class="muted">No invites yet.</p>
		{:else}
			<SettingsTile as="ul">
				{#each list.items as invite (invite.id)}
					<SettingsRow
						as="li"
						name={STATES[invite.status]}
						hint="Made by {invite.createdBy?.username ?? 'a removed account'}{invite.redeemedBy
							? `, used by ${invite.redeemedBy.username}`
							: ''}"
					>
						{#snippet below()}
							<p class="muted small">{dates(invite)}</p>
							<p class="small">
								{#if invite.libraryIds.length === 0}
									No libraries
								{:else}
									Libraries: {invite.libraryIds
										.map((id) => libraryNames.get(id) ?? 'a removed library')
										.join(', ')}
								{/if}
							</p>
							{#if rowError[invite.id]}<p class="error" role="alert">{rowError[invite.id]}</p>{/if}
						{/snippet}
						{#if invite.status === 'pending'}
							<SettingsButton disabled={busy[invite.id]} onclick={() => revoke(invite)}>
								Revoke
							</SettingsButton>
						{/if}
					</SettingsRow>
				{/each}
			</SettingsTile>
			{#if listError}<p class="error" role="alert">{listError}</p>{/if}
			{#if list.hasMore}
				<div><SettingsButton onclick={more}>Load more</SettingsButton></div>
			{/if}
		{/if}
	</SettingsSection>
</SettingsPage>

<style>
	p {
		margin: 0;
	}

	.small {
		font-size: 13px;
	}

	form {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: var(--space-3);
	}

	fieldset {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		min-width: 0;
		margin: 0;
		padding: 0;
		border: 0;
	}

	legend {
		margin-bottom: var(--space-2);
		font-weight: 600;
	}

	.check,
	.days {
		display: flex;
		gap: var(--space-2);
	}

	.days {
		flex-direction: column;
	}

	input[type='number'] {
		width: 100px;
		height: 36px;
		padding: 0 var(--space-3);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
		background: var(--content-solid);
		color: var(--text);
		font: inherit;
	}

	.made {
		margin-top: var(--space-4);
	}

	.error {
		color: var(--danger);
	}
</style>
