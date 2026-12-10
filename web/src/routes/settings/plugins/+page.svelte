<script lang="ts">
	import {
		ApiError,
		getPluginSettings,
		installPluginFile,
		installPluginUrl,
		runPlugin,
		setPluginEnabled,
		setPluginExempt,
		setPluginPermissions,
		setPluginSettings,
		uninstallPlugin
	} from '$lib/api/client';
	import {
		PERMISSION_LABELS,
		isLibraryPermission,
		pace,
		type Plugin,
		type PluginRunResult
	} from '$lib/api/plugins';
	import Icon from '$lib/components/Icon.svelte';
	import PermissionDialog, { type Decision } from '$lib/components/PermissionDialog.svelte';
	import SettingsDialog from '$lib/components/SettingsDialog.svelte';
	import SettingsButton from '$lib/components/settings/SettingsButton.svelte';
	import SettingsPage from '$lib/components/settings/SettingsPage.svelte';
	import SettingsSection from '$lib/components/settings/SettingsSection.svelte';
	import SettingsTile from '$lib/components/settings/SettingsTile.svelte';

	let { data } = $props();

	// Svelte 5 lets a derived be overwritten locally; it resets when the page reloads its data.
	let plugins = $derived(data.plugins);
	const libraries = $derived(
		data.library ? [{ id: data.library.id, name: data.library.name }] : []
	);
	const libraryName = (id: string) => libraries.find((l) => l.id === id)?.name ?? 'this library';

	let installing = $state(false);
	let installError = $state<string | null>(null);
	let url = $state('');
	let dragging = $state(false);
	let fileInput: HTMLInputElement;

	let dialog = $state<{ plugin: Plugin; mode: 'install' | 'edit' } | null>(null);
	/** The plugin whose settings are open, if any. */
	let settingsFor = $state<Plugin | null>(null);
	let dialogBusy = $state(false);
	let dialogError = $state<string | null>(null);
	let confirming = $state<string | null>(null);
	let rowError = $state<Record<string, string>>({});
	let runs = $state<Record<string, { busy: boolean; result?: PluginRunResult }>>({});

	async function run(p: Plugin) {
		runs[p.id] = { busy: true };
		try {
			runs[p.id] = { busy: false, result: await runPlugin(fetch, p.id) };
		} catch (e) {
			const result = { ok: false, summary: message(e), log: [], saved: 0, scannerRunning: false };
			runs[p.id] = { busy: false, result };
		}
	}

	function message(e: unknown): string {
		return e instanceof ApiError ? e.message : 'Something went wrong. Try again.';
	}

	function replace(p: Plugin) {
		plugins = plugins.some((x) => x.id === p.id)
			? plugins.map((x) => (x.id === p.id ? p : x))
			: [...plugins, p].sort((a, b) => a.name.localeCompare(b.name));
	}

	async function install(run: () => Promise<Plugin>) {
		installing = true;
		installError = null;
		try {
			const p = await run();
			replace(p);
			dialogError = null;
			dialog = { plugin: p, mode: 'install' };
			url = '';
		} catch (e) {
			installError = message(e);
		} finally {
			installing = false;
		}
	}

	function pickFile(files: FileList | null | undefined) {
		const file = files?.[0];
		if (file) void install(() => installPluginFile(fetch, file));
		if (fileInput) fileInput.value = '';
	}

	async function approve(decision: Decision) {
		if (!dialog) return;
		const id = dialog.plugin.id;
		dialogBusy = true;
		dialogError = null;
		try {
			let p = await setPluginPermissions(fetch, id, decision.grants);
			for (const lib of p.libraries) {
				const want = decision.enable[lib.libraryId] ?? lib.enabled;
				if (want !== lib.enabled) p = await setPluginEnabled(fetch, id, lib.libraryId, want);
			}
			replace(p);
			dialog = null;
		} catch (e) {
			dialogError = message(e);
		} finally {
			dialogBusy = false;
		}
	}

	async function cancel() {
		if (!dialog) return;
		// Cancelling a fresh install removes it, so nothing is left half-installed.
		if (dialog.mode === 'install') {
			const id = dialog.plugin.id;
			dialogBusy = true;
			try {
				await uninstallPlugin(fetch, id);
				plugins = plugins.filter((p) => p.id !== id);
			} catch (e) {
				dialogError = message(e);
				return;
			} finally {
				dialogBusy = false;
			}
		}
		dialog = null;
	}

	async function toggle(p: Plugin, libraryId: string, enabled: boolean) {
		clearError(p.id);
		try {
			replace(await setPluginEnabled(fetch, p.id, libraryId, enabled));
		} catch (e) {
			rowError = { ...rowError, [p.id]: message(e) };
			plugins = [...plugins];
		}
	}

	/** Exempts it from, or holds it to, the limit every plugin keeps to at `host`: at once, then
	 * undone if the server refuses (`requirements/general.md` §3.4). */
	async function exempt(p: Plugin, host: string, on: boolean) {
		clearError(p.id);
		markExempt(p.id, host, on);
		try {
			await setPluginExempt(fetch, p.id, host, on);
		} catch (e) {
			markExempt(p.id, host, !on);
			rowError = { ...rowError, [p.id]: message(e) };
		}
	}

	/** Clears the error shown on plugin `id`'s row. */
	function clearError(id: string) {
		rowError = Object.fromEntries(Object.entries(rowError).filter(([key]) => key !== id));
	}

	/** Sets whether plugin `id` shows as exempt from the limit at `host`. */
	function markExempt(id: string, host: string, exempt: boolean) {
		plugins = plugins.map((x) =>
			x.id !== id
				? x
				: { ...x, hostLimits: x.hostLimits.map((l) => (l.host === host ? { ...l, exempt } : l)) }
		);
	}

	/** The plugins that set a limit, by name. */
	function setters(ids: string[]): string {
		return ids.map((id) => plugins.find((x) => x.id === id)?.name ?? id).join(' and ');
	}

	async function remove(p: Plugin) {
		try {
			await uninstallPlugin(fetch, p.id);
			plugins = plugins.filter((x) => x.id !== p.id);
		} catch (e) {
			rowError = { ...rowError, [p.id]: message(e) };
		} finally {
			confirming = null;
		}
	}

	/** Every requested permission, with whether it is granted, per library where that applies. */
	function chips(p: Plugin) {
		return p.permissions.flatMap((r) => {
			const title = PERMISSION_LABELS[r.permission].title;
			if (!isLibraryPermission(r.permission)) {
				return [{ key: r.permission, label: title, granted: p.granted.includes(r.permission) }];
			}
			return p.libraries.map((l) => ({
				key: `${l.libraryId}:${r.permission}`,
				label: p.libraries.length > 1 ? `${title} (${libraryName(l.libraryId)})` : title,
				granted: l.granted.includes(r.permission)
			}));
		});
	}

	function needs(list: Plugin['libraries'][number]['missingRequired']): string {
		return list.map((x) => PERMISSION_LABELS[x].title).join(' and ');
	}
</script>

<SettingsPage
	title="Plugins"
	subtitle="Add features to Jewelcase. Each plugin gets only the permissions you approve."
>
	<SettingsSection title="Add a plugin">
		<SettingsTile>
			<div class="add">
				<label
					class="drop"
					class:dragging
					ondragover={(e) => {
						e.preventDefault();
						dragging = true;
					}}
					ondragleave={() => (dragging = false)}
					ondrop={(e) => {
						e.preventDefault();
						dragging = false;
						pickFile(e.dataTransfer?.files);
					}}
				>
					<Icon name="upload" size={22} />
					<span><strong>Choose a plugin file</strong> or drop it here</span>
					<span class="muted small">A <code>.wasm</code> file</span>
					<input
						bind:this={fileInput}
						type="file"
						accept=".wasm,application/wasm"
						class="visually-hidden"
						disabled={installing}
						onchange={(e) => pickFile(e.currentTarget.files)}
					/>
				</label>
				<form
					class="url"
					onsubmit={(e) => {
						e.preventDefault();
						if (url.trim()) void install(() => installPluginUrl(fetch, url.trim()));
					}}
				>
					<input
						type="url"
						bind:value={url}
						placeholder="Or paste a link to one"
						aria-label="Plugin URL"
						disabled={installing}
					/>
					<SettingsButton type="submit" disabled={installing || !url.trim()}>
						{installing ? 'Installing…' : 'Install'}
					</SettingsButton>
				</form>
				{#if installError}<p class="error" role="alert">{installError}</p>{/if}
			</div>
		</SettingsTile>
	</SettingsSection>

	<SettingsSection title="Installed">
		{#if plugins.length === 0}
			<p class="empty muted">No plugins installed.</p>
		{:else}
			<SettingsTile as="ul">
				{#each plugins as p (p.id)}
					<li class="plugin">
						<div class="meta">
							<h3>{p.name}</h3>
							<p class="muted small">
								Version {p.version}{#if p.author}&nbsp;· by {p.author}{/if}
							</p>
						</div>
						{#if p.description}<p class="description">{p.description}</p>{/if}

						{#each p.libraries as lib (lib.libraryId)}
							<label class="switch" class:off={lib.missingRequired.length > 0}>
								<input
									type="checkbox"
									role="switch"
									checked={lib.enabled}
									disabled={lib.missingRequired.length > 0}
									onchange={(e) => toggle(p, lib.libraryId, e.currentTarget.checked)}
								/>
								Enabled in {libraryName(lib.libraryId)}
							</label>
							{#if lib.missingRequired.length || lib.disabledReason}
								<p class="muted small note">
									{#if lib.missingRequired.length}Needs {needs(lib.missingRequired)}.{/if}
									{#if lib.disabledReason}{lib.disabledReason}{/if}
								</p>
							{/if}
							{#if lib.lastRun}
								<!-- How its last run went, by hook or Run now (`requirements/plugins.md` §11). -->
								<p class="muted small note" class:failed={!lib.lastRun.ok}>
									Last ran {new Date(lib.lastRun.at).toLocaleString()}: {lib.lastRun.summary}
								</p>
							{/if}
						{/each}

						{#if p.hostLimits.length}
							<!-- Limits other plugins set for a service it reaches (`requirements/plugins.md` §7). -->
							<div class="limits">
								{#each p.hostLimits as l (l.host)}
									<label class="switch">
										<input
											type="checkbox"
											role="switch"
											checked={l.exempt}
											onchange={(e) => exempt(p, l.host, e.currentTarget.checked)}
										/>
										Exempt from {l.host}'s limit
									</label>
									<p class="muted small note">
										{pace(l.limit)} for every plugin, set by {setters(l.setBy)}.
									</p>
								{/each}
								<p class="muted small note">
									An exempt plugin's requests still count against this server if the service limits
									it by address.
								</p>
							</div>
						{/if}

						{#if p.permissions.length}
							<ul class="chips" aria-label="Permissions">
								{#each chips(p) as c (c.key)}
									<li class:granted={c.granted}>
										<Icon name={c.granted ? 'check' : 'close'} size={12} />
										{c.label}
										<span class="visually-hidden">{c.granted ? 'granted' : 'not granted'}</span>
									</li>
								{/each}
							</ul>
						{/if}

						{#if rowError[p.id]}<p class="error" role="alert">{rowError[p.id]}</p>{/if}

						{#if runs[p.id]?.result}
							{@const r = runs[p.id].result!}
							<div class="result" class:failed={!r.ok} role="status">
								<p class="summary">
									<Icon name={r.ok ? 'check' : 'warning'} size={16} />
									{r.summary}
								</p>
								{#if r.saved > 0}
									<p class="muted small">
										{#if r.scannerRunning}
											The server's scanner picks up the new files within a few seconds.
										{:else}
											They appear after the library's next scan.
										{/if}
									</p>
								{/if}
								{#if r.log.length}
									<details>
										<summary>Log ({r.log.length} lines)</summary>
										<ul class="log">
											{#each r.log as line, i (i)}<li>{line}</li>{/each}
										</ul>
									</details>
								{/if}
							</div>
						{/if}

						<div class="actions">
							{#if p.libraries.some((l) => l.enabled)}
								<SettingsButton disabled={runs[p.id]?.busy} onclick={() => run(p)}>
									{runs[p.id]?.busy ? 'Running…' : 'Run now'}
								</SettingsButton>
							{/if}
							<SettingsButton
								onclick={() => {
									dialogError = null;
									dialog = { plugin: p, mode: 'edit' };
								}}
							>
								Permissions…
							</SettingsButton>
							{#if p.hasSettings}
								<SettingsButton onclick={() => (settingsFor = p)}>Settings…</SettingsButton>
							{/if}
							{#if confirming === p.id}
								<span class="confirm">
									Uninstall {p.name}?
									<SettingsButton class="danger" onclick={() => remove(p)}>Uninstall</SettingsButton
									>
									<SettingsButton onclick={() => (confirming = null)}>Keep</SettingsButton>
								</span>
							{:else}
								<SettingsButton onclick={() => (confirming = p.id)}>Uninstall</SettingsButton>
							{/if}
						</div>
					</li>
				{/each}
			</SettingsTile>
		{/if}
	</SettingsSection>
</SettingsPage>

{#if settingsFor}
	{@const id = settingsFor.id}
	<SettingsDialog
		title="Settings for {settingsFor.name}"
		{libraries}
		load={(libraryId) => getPluginSettings(fetch, id, libraryId)}
		save={(values, libraryId) => setPluginSettings(fetch, id, values, libraryId)}
		onclose={() => (settingsFor = null)}
	/>
{/if}

{#if dialog}
	<PermissionDialog
		plugin={dialog.plugin}
		mode={dialog.mode}
		{libraries}
		busy={dialogBusy}
		error={dialogError}
		onapprove={approve}
		oncancel={cancel}
	/>
{/if}

<style>
	.small {
		font-size: 13px;
	}

	.drop {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-5);
		border: 2px dashed var(--line);
		border-radius: var(--radius-l);
		color: var(--muted);
		text-align: center;
		cursor: pointer;
	}

	.drop strong {
		color: var(--accent);
	}

	.drop:hover,
	.drop.dragging,
	.drop:focus-within {
		border-color: var(--accent);
		background: var(--accent-wash);
	}

	.plugin {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.add {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.url {
		display: flex;
		gap: var(--space-2);
	}

	.url input {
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

	h3 {
		margin: 0;
		font-size: 16px;
	}

	.meta p,
	.description,
	.note {
		margin: 0;
	}

	.note.failed {
		color: var(--danger);
	}

	.switch {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-weight: 600;
		cursor: pointer;
	}

	.switch.off {
		cursor: default;
		color: var(--muted);
	}

	.switch input {
		width: 18px;
		height: 18px;
		accent-color: var(--accent);
	}

	.limits {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.chips {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}

	.chips li {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 2px 10px;
		border-radius: 12px;
		background: var(--fill);
		color: var(--muted);
		font-size: 12px;
		text-decoration: line-through;
	}

	.chips li.granted {
		background: var(--accent-wash);
		color: var(--accent);
		text-decoration: none;
	}

	.result {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-3);
		border-radius: var(--radius-m);
		background: var(--accent-wash);
	}

	.result.failed {
		background: color-mix(in oklch, var(--danger) 10%, transparent);
	}

	.result p {
		margin: 0;
	}

	.summary {
		display: flex;
		align-items: flex-start;
		gap: var(--space-2);
		font-weight: 600;
	}

	.summary :global(svg) {
		flex-shrink: 0;
		margin-top: 2px;
	}

	details summary {
		cursor: pointer;
		font-size: 13px;
		color: var(--muted);
	}

	.log {
		margin: var(--space-2) 0 0;
		padding: 0;
		list-style: none;
		max-height: 220px;
		overflow-y: auto;
		font-family: var(--font-mono);
		font-size: 12px;
		line-height: 1.6;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}

	.confirm {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
	}

	.confirm :global(.danger) {
		border-color: transparent;
		background: var(--danger);
		color: var(--on-accent);
	}

	.confirm :global(.danger:hover:not(:disabled)) {
		background: color-mix(in oklch, var(--danger), black 15%);
	}

	.error {
		margin: var(--space-2) 0 0;
		color: var(--danger);
	}

	.empty {
		margin: 0;
	}
</style>
