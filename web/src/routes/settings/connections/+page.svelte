<script lang="ts">
	import { disconnectMyPlugin, getMyPluginSettings, setMyPluginSettings } from '$lib/api/client';
	import type { PersonalPlugin } from '$lib/api/plugins';
	import SettingsDialog from '$lib/components/SettingsDialog.svelte';
	import SettingsPage from '$lib/components/settings/SettingsPage.svelte';
	import SettingsButton from '$lib/components/settings/SettingsButton.svelte';
	import SettingsRow from '$lib/components/settings/SettingsRow.svelte';
	import SettingsSection from '$lib/components/settings/SettingsSection.svelte';
	import SettingsTile from '$lib/components/settings/SettingsTile.svelte';
	import { remember } from '$lib/last-known';
	import { sender } from '$lib/sync/sender';

	let { data } = $props();

	// Svelte 5 lets a derived be overwritten locally; it resets when the page reloads its data.
	let connectable = $derived(data.connectable ?? []);
	let connecting = $state<PersonalPlugin | null>(null);
	let connectionError = $state('');

	/** Changes plugin `id` as shown, and as kept for the page offline. */
	function update(id: string, change: Partial<PersonalPlugin>) {
		connectable = connectable.map((p) => (p.id === id ? { ...p, ...change } : p));
		remember({ plugins: connectable });
	}

	async function disconnect(p: PersonalPlugin) {
		connectionError = '';
		try {
			await disconnectMyPlugin(fetch, p.id);
			// Disconnecting stops sharing searches too.
			update(p.id, { connected: false, sharesSearches: false });
		} catch (e) {
			connectionError = e instanceof Error ? e.message : String(e);
		}
	}

	/**
	 * Turns sharing searches with `p` on or off: applied at once and sent through the log, online or
	 * offline, and put back below if the server refuses it (`requirements/general.md` §3.4).
	 */
	function shareSearches(p: PersonalPlugin, sharing: boolean) {
		connectionError = '';
		update(p.id, { sharesSearches: sharing });
		sender.enqueue('shareSearches', { pluginId: p.id, name: p.name, sharing });
	}
	// Puts a switch back when the log drops its change.
	$effect(() =>
		sender.onSettled(({ name, args }, outcome) => {
			if (name !== 'shareSearches' || outcome !== 'dropped') return;
			const { pluginId, sharing } = args as { pluginId: string; sharing: boolean };
			update(pluginId, { sharesSearches: !sharing });
		})
	);
</script>

<SettingsPage title="Connections">
	<SettingsSection title="Plugins">
		{#if data.connectable === null}
			<SettingsTile>
				<p class="muted">
					Unavailable offline. This needs the server, which this device can't reach.
				</p>
			</SettingsTile>
		{:else if connectable.length}
			<!-- Told where the user shares, not after they clear (`requirements/users.md` §7). -->
			<p class="muted intro">
				Plugins that act for you with your own account, such as sending what you play to a
				scrobbling service. Each sees your listening only once you connect it. What a plugin sends
				to its service stays there: clearing your history here asks it to forget, but can't take it
				back.
			</p>
			{#if connectionError}<p class="error" role="alert">{connectionError}</p>{/if}
			<SettingsTile as="ul">
				{#each connectable as p (p.id)}
					<SettingsRow
						as="li"
						name={p.name}
						hint={p.connected ? 'Connected' : (p.description ?? '')}
					>
						{#snippet below()}
							{#if p.hearsLikes}
								<div class="hint muted">
									Gets the songs you like and hide, starting with those you already have.
								</div>
							{/if}
							{#if p.connected && p.asksForSearches}
								<label class="share">
									<input
										type="checkbox"
										checked={p.sharesSearches}
										onchange={(e) => shareSearches(p, e.currentTarget.checked)}
									/>
									<span>
										Share my searches with {p.name}
										<span class="muted">
											It gets each search you settle on, including ones that found nothing, and may
											keep them or send them on. Removing a search asks it to forget, but can't take
											back what it already sent.
										</span>
									</span>
								</label>
							{/if}
						{/snippet}
						<SettingsButton onclick={() => (connecting = p)}>
							{p.connected ? 'Change…' : 'Connect…'}
						</SettingsButton>
						{#if p.connected}
							<SettingsButton onclick={() => disconnect(p)}>Disconnect</SettingsButton>
						{/if}
					</SettingsRow>
				{/each}
			</SettingsTile>
		{:else}
			<SettingsTile>
				<p class="muted">No plugin on this server connects to your account.</p>
			</SettingsTile>
		{/if}
	</SettingsSection>
</SettingsPage>

{#if connecting}
	{@const p = connecting}
	<SettingsDialog
		title="Connect {p.name}"
		load={() => getMyPluginSettings(fetch, p.id)}
		save={async (values) => {
			await setMyPluginSettings(fetch, p.id, values);
			update(p.id, { connected: true });
		}}
		onclose={() => (connecting = null)}
	/>
{/if}

<style>
	p {
		margin: 0;
	}

	.intro {
		padding: 0 4px;
	}

	.error {
		color: var(--danger);
	}

	.hint {
		font-size: 13px;
	}

	.share {
		display: flex;
		align-items: flex-start;
		gap: var(--space-2);
		margin-top: var(--space-2);
		cursor: pointer;
	}

	.share input {
		/* Lined up with the first line of the label, and a comfortable target for touch. */
		width: 18px;
		height: 18px;
		margin: 2px 0 0;
		accent-color: var(--accent);
	}

	.share .muted {
		display: block;
		font-size: 13px;
	}
</style>
