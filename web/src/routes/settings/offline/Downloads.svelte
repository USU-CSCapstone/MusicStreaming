<script lang="ts">
	// The Downloads section of Offline and downloads (`requirements/offline.md` §5, §10, §11): how the
	// downloads are going, why they stopped, what each pin holds, the budget and the platform's
	// limits. What the device holds is read when the section opens, after this tab's own removal,
	// and on an announcement while the section is in view, never per file.
	import { onMount, untrack } from 'svelte';
	import { getAlbum, getArtist, getPlaylist, getTrack } from '$lib/api/client';
	import { catalog } from '$lib/catalog/client.svelte';
	import type { DownloadsSummary, PinKind, PinUsage } from '$lib/catalog/protocol';
	import { deviceBudget } from '$lib/downloads/device-budget.svelte';
	import { progress, summary, unpin, usage } from '$lib/downloads/downloads.svelte';
	import { limits, readEnv } from '$lib/downloads/limits';
	import { plural } from '$lib/format';
	import { RELOAD_MS } from '$lib/live.svelte';
	import SettingsButton from '$lib/components/settings/SettingsButton.svelte';
	import SettingsRow from '$lib/components/settings/SettingsRow.svelte';
	import SettingsSection from '$lib/components/settings/SettingsSection.svelte';
	import SettingsTile from '$lib/components/settings/SettingsTile.svelte';
	import { toast } from '$lib/toast.svelte';

	let { libraries }: { libraries: { id: string; name: string }[] } = $props();

	/** The least time between two announcement-driven reads of what the device holds. */
	const USAGE_FLOOR_MS = 10_000;
	/** How many of a library's pins are listed before the rest are asked for. */
	const PINS_SHOWN = 50;

	/** What the device holds of each library, as last read. */
	let held = $state<Record<string, { pins: PinUsage[]; summary: DownloadsSummary }>>({});
	/** The most the browser allows this site to store, or null where it does not say. */
	let quota = $state<number | null>(null);
	/** What the platform limits, as sentences. */
	let platformLimits = $state<string[]>([]);
	let section: HTMLElement | undefined = $state();
	let budgetInput: HTMLInputElement | undefined = $state();

	/** A formatter of numbers in `unit`, to one decimal place. */
	const units = (unit: string) =>
		new Intl.NumberFormat(undefined, { style: 'unit', unit, maximumFractionDigits: 1 });
	const gigabytes = units('gigabyte');
	const megabytes = units('megabyte');
	const kilobytes = units('kilobyte');
	/** `bytes` as GB, MB or kB. */
	const size = (bytes: number) =>
		bytes >= 1e9
			? gigabytes.format(bytes / 1e9)
			: bytes >= 1e6
				? megabytes.format(bytes / 1e6)
				: kilobytes.format(bytes / 1e3);

	// ---- Reading what the device holds ----

	/** Whether the section is on screen and the tab is shown. */
	let inView = $state(false);
	let tabShown = $state(typeof document === 'undefined' || !document.hidden);
	const visible = $derived(inView && tabShown);
	/** An announcement came while the section could not be seen. */
	let stale = false;
	let reading = false;
	/** Another read was asked for while one was in flight, and whether it is not to wait. */
	let trailing = false;
	let urgent = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let last = 0;

	/** Reads every library's pins and numbers; a library that cannot be read keeps its last reading. */
	async function readAll() {
		await Promise.all(
			libraries.map(async ({ id }) => {
				try {
					const [pins, counts] = await Promise.all([usage(id), summary(id)]);
					held[id] = { pins, summary: counts };
				} catch {
					// No owner to answer, or one of another account: the section keeps what it showed.
				}
			})
		);
	}

	/** Reads every library once, then makes the read asked for meanwhile, if any. */
	async function read() {
		reading = true;
		last = Date.now();
		try {
			await readAll();
		} finally {
			reading = false;
		}
		if (trailing) {
			const now = urgent;
			trailing = urgent = false;
			request(now);
		}
	}

	/**
	 * Asks for a read: at once for `now`, else after `RELOAD_MS` to gather a burst, no sooner than
	 * `USAGE_FLOOR_MS` after the last read began, and only once the section can be seen. One read
	 * is in flight; one asked for meanwhile follows it.
	 */
	function request(now: boolean) {
		if (reading) {
			trailing = true;
			urgent ||= now;
			return;
		}
		if (now) {
			clearTimeout(timer);
			timer = undefined;
			void read();
			return;
		}
		if (timer !== undefined) return;
		const floor = last + USAGE_FLOOR_MS - Date.now();
		timer = setTimeout(
			() => {
				timer = undefined;
				if (visible) void read();
				else stale = true;
			},
			Math.max(RELOAD_MS, floor)
		);
	}

	const libraryKey = $derived(libraries.map((library) => library.id).join(','));
	// The section opens, or the libraries it shows change.
	$effect(() => {
		void libraryKey;
		untrack(() => request(true));
	});

	onMount(() => {
		const watch = new IntersectionObserver(([entry]) => (inView = entry.isIntersecting));
		if (section) watch.observe(section);
		const shown = () => (tabShown = !document.hidden);
		document.addEventListener('visibilitychange', shown);
		const unfollow = catalog.onChanged((library, kinds) => {
			if (!kinds.includes('downloads') || !libraries.some(({ id }) => id === library)) return;
			request(false);
		});
		void readEnv().then((env) => (platformLimits = limits(env)));
		void navigator.storage?.estimate?.().then(
			({ quota: allowed }) => (quota = allowed ?? null),
			() => {}
		);
		return () => {
			watch.disconnect();
			document.removeEventListener('visibilitychange', shown);
			unfollow();
			clearTimeout(timer);
		};
	});

	// What changed while the section was out of sight is read once it is seen again.
	$effect(() => {
		if (visible && stale) {
			stale = false;
			untrack(() => request(false));
		}
	});

	// ---- Removing ----

	/** The pins being removed, by library, kind and ID. */
	let removing = $state<Record<string, true>>({});
	/** The key of one pin of one library, for `removing` and `names`. */
	const keyOf = (library: string, kind: string, id: string) => `${library}/${kind}/${id}`;

	/** Removes `pin` of `library`, then reads again at once. */
	async function remove(library: string, pin: PinUsage, name: string) {
		const key = keyOf(library, pin.kind, pin.id);
		removing[key] = true;
		try {
			await unpin(pin.kind, library, pin.id);
		} catch {
			toast(`Couldn’t remove the download of ${name}. Try again.`);
		} finally {
			delete removing[key];
		}
		request(true);
	}

	// ---- Naming the pins ----

	/** What each pin's entity is called, as read; absent while unknown or unreadable. */
	let names = $state<Record<string, string>>({});
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, not state to render
	const asked = new Set<string>();
	/** How many pins of each library are listed. */
	let listed = $state<Record<string, number>>({});

	const lookups: Partial<Record<PinKind, (library: string, id: string) => Promise<string | null>>> =
		{
			track: async (library, id) => (await getTrack(fetch, library, id)).title,
			album: async (library, id) => (await getAlbum(fetch, library, id)).title,
			artist: async (library, id) => (await getArtist(fetch, library, id)).name,
			playlist: async (library, id) => (await getPlaylist(fetch, library, id)).title
		};
	const nouns: Record<PinKind, string> = {
		track: 'song',
		album: 'album',
		artist: 'artist',
		playlist: 'playlist',
		library: 'music library'
	};
	const articled: Record<PinKind, string> = {
		track: 'A song',
		album: 'An album',
		artist: 'An artist',
		playlist: 'A playlist',
		library: 'The whole library'
	};

	/** The pins of `library` that are not gone, in the order read, and those that are. */
	const split = (library: string) => {
		const pins = held[library]?.pins ?? [];
		return { kept: pins.filter((pin) => !pin.gone), gone: pins.filter((pin) => pin.gone) };
	};
	/** How many of `library`'s pins are listed. */
	const limit = (library: string) => listed[library] ?? PINS_SHOWN;

	// Names are read for the pins listed only, each once; one that cannot be read keeps its fallback.
	$effect(() => {
		for (const { id: library } of libraries)
			for (const pin of split(library).kept.slice(0, limit(library))) {
				const key = keyOf(library, pin.kind, pin.id);
				const lookup = lookups[pin.kind];
				if (!lookup || asked.has(key)) continue;
				asked.add(key);
				lookup(library, pin.id).then(
					(name) => name && (names[key] = name),
					() => {}
				);
			}
	});

	/** What `pin` is called, as the user knows it. */
	function nameOf(library: string, pin: PinUsage): string {
		if (pin.gone) return `A removed ${nouns[pin.kind]}`;
		return names[keyOf(library, pin.kind, pin.id)] ?? articled[pin.kind];
	}

	// ---- What is said ----

	const now = $derived(progress.value);
	/** What is held of the libraries listed. */
	const listedHeld = $derived(libraries.flatMap(({ id }) => held[id] ?? []));
	const unplayable = $derived(
		listedHeld.reduce((sum, { summary: counts }) => sum + counts.wantedUnplayable, 0)
	);
	/** Whether any library has more than one pin, so a song may be counted twice. */
	const shared = $derived(listedHeld.some(({ pins }) => pins.length > 1));

	/** Why the downloads are paused, in plain words, and what to do about it. */
	function paused({ reason, need }: NonNullable<NonNullable<typeof now>['paused']>) {
		const more = need === undefined ? '' : ` About ${size(need)} more is needed.`;
		switch (reason) {
			case 'server':
				return {
					said: 'Downloads are paused because the server did not answer. They are tried again.'
				};
			case 'offline':
				return {
					said: 'Downloads are paused while this device is offline. They go on when it is back online.'
				};
			case 'device':
				return {
					said: `Downloads are paused because this device is full.${more}`,
					fix: 'Remove downloads below, or free up space in your browser’s storage settings.'
				};
			case 'budget':
				return {
					said: `Downloads are paused because they would go over your limit.${more}`,
					fix: 'Raise the limit below, or remove downloads you no longer need.'
				};
		}
	}

	/** The limit as typed in GB; it follows the limit set, from this tab or another. */
	let entry = $derived(
		deviceBudget.value === null ? '' : String(Math.round(deviceBudget.value / 1e7) / 100)
	);

	/** Sets the limit from the form, to at most what the browser allows. */
	function setLimit(event: SubmitEvent) {
		event.preventDefault();
		const bytes = Number(entry) * 1e9;
		if (!(bytes > 0)) return;
		deviceBudget.set(quota === null ? bytes : Math.min(bytes, quota));
		entry = String(Math.round((deviceBudget.value ?? 0) / 1e7) / 100);
	}
</script>

<div bind:this={section}>
	<SettingsSection title="Downloads">
		<SettingsTile>
			<SettingsRow name="Kept for offline" hint="Songs kept on this device so they play offline.">
				{#snippet below()}
					{#if now?.checking}
						<p>Checking what’s on this device…</p>
					{:else if now?.paused}
						{@const pause = paused(now.paused)}
						<p>{pause.said}</p>
						{#if pause.fix}
							<p class="muted">
								{pause.fix}
								{#if now.paused.reason === 'budget'}
									<SettingsButton onclick={() => budgetInput?.focus()}>
										Change the limit
									</SettingsButton>
								{/if}
							</p>
						{/if}
					{/if}
					{#if now && now.total > 0}
						<p>
							{plural(now.done, 'song')} of {plural(now.total, 'song')} downloaded{now.done <
							now.total
								? `, ${plural(now.total - now.done, 'song')} left`
								: ''}.
						</p>
					{/if}
					{#if now && now.active > 0}
						<p>Downloading {plural(now.active, 'song')} now.</p>
					{/if}
					{#if unplayable > 0}
						<p class="muted">
							{plural(unplayable, 'song')} can’t be played in this browser, so {unplayable === 1
								? 'it is'
								: 'they are'}
							not downloaded.
						</p>
					{/if}
				{/snippet}
			</SettingsRow>
			<SettingsRow
				name="Limit"
				hint={deviceBudget.value === null
					? `No limit: downloads may use up to what the browser allows${
							quota === null ? '' : `, about ${size(quota)}`
						}.`
					: `Downloads may use up to ${size(deviceBudget.value)}.`}
			>
				{#snippet below()}
					<form onsubmit={setLimit}>
						<label>
							Limit in GB
							<input
								bind:this={budgetInput}
								bind:value={entry}
								type="number"
								inputmode="decimal"
								min="0.01"
								step="any"
								required
							/>
						</label>
						<SettingsButton type="submit">Set limit</SettingsButton>
						<SettingsButton
							disabled={deviceBudget.value === null}
							onclick={() => deviceBudget.set(null)}
						>
							No limit
						</SettingsButton>
					</form>
					{#if quota !== null}
						<p class="muted">
							The browser allows up to {size(quota)}, so a larger limit is set to that.
						</p>
					{/if}
				{/snippet}
			</SettingsRow>
			{#if shared}
				<p class="muted">
					A song in more than one download is counted in each, so the songs below may add up to more
					than the library holds. The space used includes songs still being downloaded.
				</p>
			{/if}
		</SettingsTile>

		{#each libraries as library (library.id)}
			{@const reading = held[library.id]}
			{@const { kept, gone } = split(library.id)}
			<SettingsSection title={library.name}>
				{#if reading}
					<SettingsTile>
						<SettingsRow
							name="{plural(reading.summary.done.items, 'song')} downloaded, using {size(
								reading.summary.done.bytes +
									reading.summary.downloading.bytes +
									reading.summary.queued.bytes +
									reading.summary.failed.bytes
							)}."
							hint="Art uses {size(reading.summary.art.bytes)}."
						/>
						{#if kept.length === 0 && gone.length === 0}
							<p class="muted">Nothing is downloaded.</p>
						{/if}
					</SettingsTile>
					{#if kept.length > 0}
						<SettingsTile as="ul">
							{#each kept.slice(0, limit(library.id)) as pin (pin.kind + pin.id)}
								{@const name = nameOf(library.id, pin)}
								<SettingsRow
									as="li"
									{name}
									hint="{plural(pin.tracks, 'song')} · {size(pin.bytes)} space used"
								>
									<SettingsButton
										aria-label="Remove download of {name}"
										disabled={removing[keyOf(library.id, pin.kind, pin.id)]}
										onclick={() => remove(library.id, pin, name)}
									>
										Remove
									</SettingsButton>
								</SettingsRow>
							{/each}
						</SettingsTile>
					{/if}
					{#if kept.length > limit(library.id)}
						<div>
							<SettingsButton onclick={() => (listed[library.id] = limit(library.id) + PINS_SHOWN)}>
								Show more ({(kept.length - limit(library.id)).toLocaleString()})
							</SettingsButton>
						</div>
					{/if}
					{#if gone.length > 0}
						<p class="muted note">
							These are no longer in the library, so nothing of them is kept.
						</p>
						<SettingsTile as="ul">
							{#each gone as pin (pin.kind + pin.id)}
								{@const name = nameOf(library.id, pin)}
								<SettingsRow as="li" {name}>
									<SettingsButton
										aria-label="Remove download of {name}"
										disabled={removing[keyOf(library.id, pin.kind, pin.id)]}
										onclick={() => remove(library.id, pin, name)}
									>
										Remove
									</SettingsButton>
								</SettingsRow>
							{/each}
						</SettingsTile>
					{/if}
				{/if}
			</SettingsSection>
		{/each}

		{#if platformLimits.length > 0}
			<SettingsSection title="Limits of this browser">
				<SettingsTile as="ul">
					{#each platformLimits as said (said)}
						<SettingsRow as="li" name={said} />
					{/each}
				</SettingsTile>
			</SettingsSection>
		{/if}
	</SettingsSection>
</div>

<style>
	p {
		margin: 0;
		font-size: 13px;
	}

	.note {
		padding: 0 4px;
	}

	form {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		gap: var(--space-2);
		margin-top: var(--space-2);
	}

	label {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	input {
		width: 8rem;
		height: 36px;
		padding: 0 var(--space-3);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
		background: var(--content-solid);
		color: var(--text);
		font: inherit;
	}

	/* A finger needs a larger target than a pointer does. */
	@media (pointer: coarse) {
		input {
			height: 44px;
		}
	}
</style>
