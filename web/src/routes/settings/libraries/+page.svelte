<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { ApiError, adminListScans, startScan } from '$lib/api/client';
	import {
		TRIGGER_LABELS,
		findings,
		folder,
		inOrder,
		progress,
		summarize,
		underWay,
		waiting,
		withPressed
	} from '$lib/api/scans';
	import type { Library, Scan } from '$lib/api/types';
	import SettingsButton from '$lib/components/settings/SettingsButton.svelte';
	import SettingsPage from '$lib/components/settings/SettingsPage.svelte';
	import SettingsRow from '$lib/components/settings/SettingsRow.svelte';
	import SettingsTile from '$lib/components/settings/SettingsTile.svelte';
	import { plural } from '$lib/format';

	let { data } = $props();

	/** How often scans under way are asked after: often enough to watch, cheap for the server. */
	const POLL_MS = 1000;

	// Svelte 5 lets a derived be overwritten locally; it resets when the page reloads its data.
	let scans = $derived(data.scans);
	/** The libraries whose press of Scan now is on its way to the server. */
	let pressing = $state<Record<string, boolean>>({});
	let errors = $state<Record<string, string>>({});
	/** Each library's presses so far, so an answer asked for before the latest one is dropped. */
	const presses: Record<string, number> = {};

	/** A library's scans as shown: with a press on its way, a manual scan queued at once. */
	function shown(id: string): Scan[] {
		const list = scans[id] ?? [];
		return pressing[id] ? withPressed(list) : list;
	}

	/** Queues a scan of the whole library, shown queued at once (`requirements/general.md` §3.4). */
	async function scan(library: Library) {
		const id = library.id;
		presses[id] = (presses[id] ?? 0) + 1;
		pressing[id] = true;
		errors = Object.fromEntries(Object.entries(errors).filter(([key]) => key !== id));
		try {
			const started = await startScan(fetch, id);
			const list = scans[id] ?? [];
			scans = {
				...scans,
				[id]: list.some((s) => s.id === started.id)
					? list.map((s) => (s.id === started.id ? started : s))
					: [started, ...list]
			};
		} catch (e) {
			errors = { ...errors, [id]: message(e) };
		} finally {
			pressing[id] = false;
		}
	}

	// Asks again after each library with a scan under way while this page is open, and stops once
	// none is (`requirements/scanning.md` §5). A failed ask is tried again at the next.
	$effect(() => {
		const ids = data.libraries
			.map((l) => l.id)
			.filter((id) => !pressing[id] && underWay(scans[id] ?? []));
		if (ids.length === 0) return;
		const timer = setTimeout(() => void poll(ids), POLL_MS);
		return () => clearTimeout(timer);
	});

	async function poll(ids: string[]) {
		const asked = ids.map((id) => [id, presses[id] ?? 0] as const);
		const answers = await Promise.all(
			asked.map(([id]) => adminListScans(fetch, id).catch(() => null))
		);
		const next = { ...scans };
		let finished = false;
		asked.forEach(([id, press], i) => {
			const answer = answers[i];
			// A press since replaces what this ask found.
			if (!answer || pressing[id] || (presses[id] ?? 0) !== press) return;
			finished ||= !underWay(answer.items);
			next[id] = answer.items;
		});
		scans = next;
		// What a scan found changes the library's counts, here and in the sidebar.
		if (finished) await invalidateAll();
	}

	function message(e: unknown): string {
		return e instanceof ApiError ? e.message : 'Something went wrong. Try again.';
	}

	/** How the last scan ended, and what it found. */
	function ended(last: Scan | null): string {
		if (!last?.finishedAt) return 'Not scanned yet';
		const at = new Date(last.finishedAt).toLocaleString();
		const found = findings(last);
		if (last.state === 'cancelled') return `The last scan was cancelled, ${at}`;
		if (last.state === 'suspended') {
			return `The last scan stopped short, ${at}${found ? `: ${found}` : ''}`;
		}
		return `Last scanned ${at}: ${found || 'nothing changed'}`;
	}
</script>

<SettingsPage title="Libraries" subtitle="Your music, and how Jewelcase keeps up with it.">
	<section aria-label="Libraries">
		{#if data.libraries.length === 0}
			<p class="muted">No libraries yet.</p>
		{:else}
			<SettingsTile as="ul">
				{#each data.libraries as library (library.id)}
					{@const list = shown(library.id)}
					{@const { running, queued, last } = summarize(list)}
					{@const queuedAlready = waiting(list) !== null}
					<SettingsRow
						as="li"
						name={library.name}
						hint="{plural(library.trackCount, 'song')} · {plural(
							library.albumCount,
							'album'
						)} · {plural(library.artistCount, 'artist')}"
					>
						{#snippet below()}
							{#if running}
								{@const where = folder(running)}
								{@const found = findings(running)}
								<div class="running">
									<p>
										<span class="dot" aria-hidden="true"></span>
										<span
											><strong>{TRIGGER_LABELS[running.trigger]}</strong> · {progress(
												running
											)}</span
										>
									</p>
									{#if where}<p class="muted small where">In {where}</p>{/if}
									{#if found}<p class="muted small">So far: {found}</p>{/if}
								</div>
							{/if}
							{#if queued.length}
								<p class="muted small">
									{running ? 'Up next' : 'About to start'}: {inOrder(queued)}
								</p>
							{/if}
							{#if !running && !queued.length}
								<p class="muted small">{ended(last)}</p>
							{/if}
							{#if errors[library.id]}<p class="error" role="alert">{errors[library.id]}</p>{/if}
						{/snippet}
						<!-- A scan of the whole library already queued is what another press would get. -->
						<SettingsButton
							onclick={() => scan(library)}
							disabled={queuedAlready}
							aria-label="{queuedAlready ? 'Queued' : 'Scan now'}: {library.name}"
						>
							{queuedAlready ? 'Queued' : 'Scan now'}
						</SettingsButton>
					</SettingsRow>
				{/each}
			</SettingsTile>
		{/if}
	</section>
</SettingsPage>

<style>
	p {
		margin: 0;
	}

	.small {
		font-size: 13px;
	}

	.running {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.running p:first-child {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	/* Pulses while the scan runs; still for anyone who asks for less motion. */
	.dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--accent);
		animation: pulse 1.2s ease-in-out infinite;
	}

	@keyframes pulse {
		50% {
			opacity: 0.3;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.dot {
			animation: none;
		}
	}

	.where {
		overflow-wrap: anywhere;
	}

	.error {
		color: var(--danger);
	}
</style>
