<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import SettingsPage from '$lib/components/settings/SettingsPage.svelte';
	import SettingsButton from '$lib/components/settings/SettingsButton.svelte';
	import SettingsRow from '$lib/components/settings/SettingsRow.svelte';
	import SettingsSection from '$lib/components/settings/SettingsSection.svelte';
	import SettingsTile from '$lib/components/settings/SettingsTile.svelte';
	import SwitchRow from '$lib/components/settings/SwitchRow.svelte';
	import { catalog } from '$lib/catalog/client.svelte';
	import { connectivity } from '$lib/connectivity.svelte';
	import { imageCacheSize } from '$lib/image-cache';
	import { lastKnown } from '$lib/last-known';
	import { definition } from '$lib/sync/mutations';
	import { QUEUE_SCOPE } from '$lib/sync/mutations/queue';
	import { type SetAside, sender } from '$lib/sync/sender';
	import Downloads from './Downloads.svelte';

	const me = $derived(page.data.me);

	/** What the device keeps of the art seen online, once counted. */
	let images = $state<{ count: number; bytes: number } | null>(null);
	/** Formats a size in megabytes for the storage sections. */
	const megabytes = new Intl.NumberFormat(undefined, {
		style: 'unit',
		unit: 'megabyte',
		maximumFractionDigits: 1
	});
	/** The count and size of the kept images, as one line of text. */
	const imageSummary = ({ count, bytes }: { count: number; bytes: number }) =>
		`${count} ${count === 1 ? 'image' : 'images'} · ${megabytes.format(bytes / 1_000_000)}`;
	/** Whether the browser promised to keep this device's storage: unknown where it cannot say. */
	let persisted = $state<boolean | null>(null);
	onMount(() => {
		if (me) void imageCacheSize(me.id).then((size) => (images = size));
		navigator.storage?.persisted?.().then(
			(kept) => (persisted = kept),
			() => {}
		);
	});
	/** The libraries the device holds or could not take, named as the account last saw them. */
	const held = $derived(
		Object.entries(catalog.libraries).flatMap(([id, state]) =>
			state.onDevice || state.noRoom
				? [
						{
							id,
							name:
								lastKnown().libraries?.items.find((library) => library.id === id)?.name ??
								'A library',
							...state
						}
					]
				: []
		)
	);

	/** What the log set aside after it kept failing, for the user to retry or discard. */
	let setAside = $state<SetAside[]>([]);
	/**
	 * Each set-aside change with those set aside because they were made on it, which go with it; one
	 * whose own has gone stands alone.
	 */
	const asideGroups = $derived(
		setAside
			.filter((rec) => !rec.with || !setAside.some((other) => other.key === rec.with))
			.map((rec) => ({ rec, more: setAside.filter((other) => other.with === rec.key).length }))
	);
	/** Reads again what the log set aside. */
	const readSetAside = async () => (setAside = await sender.setAside());
	$effect(() => {
		if (!me) return;
		void readSetAside();
		// One set aside while the page is open shows here at once.
		return sender.onSettled((_rec, _outcome, { dead }) => dead && void readSetAside());
	});

	/** What the set-aside `rec` was, and how many were made on it, in a few words. */
	function asideWhat(rec: SetAside, more: number): string {
		const what = definition(rec.name)?.what(rec.args) ?? 'a change from a newer version of the app';
		const extra = more ? ` (and ${more} ${more === 1 ? 'change' : 'changes'} made on it)` : '';
		return what.charAt(0).toUpperCase() + what.slice(1) + extra;
	}

	/** Puts the set-aside change `key` back to be sent, or lets it go, then reads the list again. */
	async function resolveAside(key: string, how: 'retry' | 'discard') {
		await (how === 'retry' ? sender.retry(key) : sender.discard(key));
		await readSetAside();
	}
</script>

<SettingsPage title="Offline and downloads">
	<SettingsSection title="Offline">
		<SettingsTile>
			<SwitchRow
				name="Work offline"
				hint="Use only what is on this device. Nothing is sent or fetched until you turn this off, and then this device catches up."
				checked={connectivity.workOffline}
				onchange={(on) => connectivity.setWorkOffline(on)}
			/>
			<SettingsRow
				name="Stored images"
				hint={images
					? `${imageSummary(images)}. Art you've seen is kept so it still shows offline; the oldest is dropped when there's too much, and all of it is deleted when you log out.`
					: "Art you've seen is kept on this device so it still shows offline. The oldest is dropped when there's too much, and all of it is deleted when you log out."}
			/>
			<SettingsRow
				name="Storage on this device"
				hint={persisted === null
					? 'Each library is copied to this device so it works offline. Jewelcase asks the browser not to clear that copy when the device runs low on space.'
					: persisted
						? 'The browser has agreed to keep it.'
						: 'The browser has not agreed to keep it, and may clear it. It would then be downloaded again.'}
			/>
			{#if !asideGroups.length}
				<SettingsRow name="Changes not sent" hint="Everything has reached the server" />
			{/if}
		</SettingsTile>
	</SettingsSection>

	{#if asideGroups.length}
		<SettingsSection title="Changes not sent">
			<p class="muted note">
				These kept failing to reach the server, so they were set aside. Retry sends one again;
				Discard lets it go and takes it back on this device. A change to the queue can only be
				discarded.
			</p>
			<SettingsTile as="ul">
				{#each asideGroups as { rec, more } (rec.key)}
					<SettingsRow
						as="li"
						name={asideWhat(rec, more)}
						hint="Made {new Date(rec.createdAt).toLocaleString()}. {rec.why}"
					>
						<!-- Sent now, a queue change this old would make its queue the playing one everywhere. -->
						{#if rec.scope !== QUEUE_SCOPE}
							<SettingsButton onclick={() => resolveAside(rec.key, 'retry')}>Retry</SettingsButton>
						{/if}
						<SettingsButton onclick={() => resolveAside(rec.key, 'discard')}>Discard</SettingsButton
						>
					</SettingsRow>
				{/each}
			</SettingsTile>
		</SettingsSection>
	{/if}

	{#if held.length}
		<SettingsSection title="Libraries on this device">
			<SettingsTile as="ul">
				{#each held as library (library.id)}
					<SettingsRow
						as="li"
						name={library.name}
						hint={library.noRoom
							? `${library.onDevice ? 'Not downloaded again' : 'Not downloaded'}: a ${
									library.onDevice ? 'new copy' : 'copy'
								} needs ${megabytes.format(library.noRoom.need / 1_000_000)} free and this device has ${megabytes.format(
									library.noRoom.free / 1_000_000
								)}. ${
									library.onDevice
										? 'It keeps up with the server’s changes where it can, and is tried again the next time the app starts or reconnects.'
										: 'It is tried again the next time the app starts or reconnects.'
								}`
							: 'On this device'}
					/>
				{/each}
			</SettingsTile>
		</SettingsSection>
	{/if}

	<Downloads libraries={held.filter((library) => library.onDevice)} />
</SettingsPage>

<style>
	.note {
		margin: 0;
		padding: 0 4px;
		font-size: 13px;
	}
</style>
