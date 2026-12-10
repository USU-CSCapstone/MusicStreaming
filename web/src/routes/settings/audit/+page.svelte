<script lang="ts">
	import { AdminList } from '$lib/admin-list.svelte';
	import { ApiError, adminListAuditLog } from '$lib/api/client';
	import SettingsButton from '$lib/components/settings/SettingsButton.svelte';
	import SettingsPage from '$lib/components/settings/SettingsPage.svelte';
	import SettingsRow from '$lib/components/settings/SettingsRow.svelte';
	import SettingsTile from '$lib/components/settings/SettingsTile.svelte';
	import { entryText } from './entry-text';

	let { data } = $props();

	// Reset when the page reloads its data.
	const list = $derived(
		new AdminList(data.audit, (cursor) => adminListAuditLog(fetch, { cursor }))
	);
	const libraryNames = $derived(new Map(data.libraries.map((l) => [l.id, l.name])));

	let listError = $state<string | null>(null);

	async function more() {
		listError = null;
		try {
			await list.loadMore();
		} catch (err) {
			listError = err instanceof ApiError ? err.message : 'Something went wrong. Try again.';
		}
	}
</script>

<SettingsPage title="Audit log" subtitle="Who did what to which account, newest first.">
	<section aria-label="Entries">
		{#if list.items.length === 0}
			<p class="muted">Nothing has been recorded yet.</p>
		{:else}
			<SettingsTile as="ul">
				{#each list.items as entry (entry.id)}
					<SettingsRow
						as="li"
						name={entryText(entry, libraryNames)}
						hint={new Date(entry.at).toLocaleString()}
					/>
				{/each}
			</SettingsTile>
			{#if listError}<p class="error" role="alert">{listError}</p>{/if}
			{#if list.hasMore}
				<div class="more"><SettingsButton onclick={more}>Load more</SettingsButton></div>
			{/if}
		{/if}
	</section>
</SettingsPage>

<style>
	p {
		margin: 0;
	}

	.more {
		margin-top: var(--space-3);
	}

	.error {
		margin-top: var(--space-3);
		color: var(--danger);
	}
</style>
