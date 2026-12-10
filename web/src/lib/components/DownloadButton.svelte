<script lang="ts">
	// Download and Remove download for one entity, the same wherever it is offered
	// (`requirements/conventions.md` §2): as items of the actions menu. Both are shown while it is
	// not known whether the entity is kept on the device; once it is, from the device's download
	// states, only the one that applies is shown. Download is refused, with the reason said, for a
	// library whose catalog the device does not hold (`requirements/offline.md` §1.2).
	import { catalog } from '$lib/catalog/client.svelte';
	import type { PinKind } from '$lib/catalog/protocol';
	import * as downloads from '$lib/downloads/downloads.svelte';
	import { shownStatus } from '$lib/downloads/shown.svelte';
	import { toast } from '$lib/toast.svelte';
	import MenuItem from './menu/MenuItem.svelte';

	let {
		kind,
		library,
		id,
		label,
		onact
	}: {
		kind: PinKind;
		library: string;
		id: string;
		/** What the entity is called in a message, such as “Signal”. */
		label: string;
		/** Called once the action is asked for, which closes the menu it is in. */
		onact?: () => void;
	} = $props();

	const watched = shownStatus(() => ({ kind, library, id }));
	const kept = $derived(watched.status?.pinned);
	const state = $derived(catalog.libraries[library]);
	/** Why Download is refused, or none. */
	const reason = $derived(
		state?.noRoom
			? 'There is no room on this device for this library.'
			: !navigator.locks || state?.downloads === 'unavailable'
				? 'Downloads can’t be kept for this library on this device.'
				: !state?.onDevice
					? 'Not available until this library is on this device.'
					: ''
	);

	/**
	 * Asks `action` of the entity and then calls `onact`, which may close what these props come
	 * from, so they are read first. A failure is said in a toast.
	 */
	function act(action: typeof downloads.pin, failure: string) {
		const asked = action(kind, library, id);
		const message = `${failure} ${label}.`;
		onact?.();
		asked.catch((e) => toast(`${message} ${e instanceof Error ? e.message : ''}`.trim()));
	}
</script>

{#if kept !== true}
	<MenuItem
		icon="download"
		disabled={reason || undefined}
		onselect={() => act(downloads.pin, 'Couldn’t download')}>Download</MenuItem
	>
{/if}
{#if kept !== false}
	<MenuItem icon="trash" onselect={() => act(downloads.unpin, 'Couldn’t remove the download of')}
		>Remove download</MenuItem
	>
{/if}
