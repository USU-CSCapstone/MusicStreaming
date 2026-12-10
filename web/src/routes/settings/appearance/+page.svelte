<script lang="ts">
	import SettingsTile from '$lib/components/settings/SettingsTile.svelte';
	import SwitchRow from '$lib/components/settings/SwitchRow.svelte';
	import SettingsPage from '$lib/components/settings/SettingsPage.svelte';
	import { ACCENTS, prefs, type Theme } from '$lib/prefs.svelte';

	const THEMES: { value: Theme; label: string }[] = [
		{ value: 'system', label: 'System' },
		{ value: 'light', label: 'Light' },
		{ value: 'dark', label: 'Dark' }
	];
	const ACCENT_NAMES = { violet: 'Violet', cyan: 'Cyan', rose: 'Rose', amber: 'Amber' } as const;
</script>

<SettingsPage title="Appearance">
	<SettingsTile>
		<div class="set">
			<div>
				<div class="name" id="theme">Theme</div>
				<div class="hint muted">Follows your device unless you choose</div>
			</div>
			<div class="seg" role="radiogroup" aria-labelledby="theme">
				{#each THEMES as theme (theme.value)}
					<label>
						<input type="radio" name="theme" value={theme.value} bind:group={prefs.theme} />
						<span>{theme.label}</span>
					</label>
				{/each}
			</div>
		</div>

		<div class="set">
			<div>
				<div class="name" id="accent">Accent colour</div>
				<div class="hint muted">Buttons, the progress bar and what is playing</div>
			</div>
			<div class="swatches" role="radiogroup" aria-labelledby="accent">
				{#each ACCENTS as accent (accent)}
					<label class="swatch" data-accent={accent}>
						<input
							type="radio"
							name="accent"
							value={accent}
							aria-label={ACCENT_NAMES[accent]}
							title={ACCENT_NAMES[accent]}
							bind:group={prefs.accent}
						/>
					</label>
				{/each}
			</div>
		</div>

		<SwitchRow
			name="Colour from the artwork"
			hint="Tint the background with what is playing"
			bind:checked={prefs.ambient}
		/>
		<SwitchRow
			name="Reduce transparency"
			hint="Solid surfaces instead of glass"
			bind:checked={prefs.reduceTransparency}
		/>
	</SettingsTile>
</SettingsPage>

<style>
	.set {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 20px;
	}

	.name {
		font-weight: 600;
	}

	.hint {
		font-size: 13px;
	}

	.seg {
		display: flex;
		flex: none;
		gap: 2px;
		padding: 3px;
		border-radius: 12px;
		background: var(--surface-2);
	}

	.seg label {
		position: relative;
		padding: 5px 14px;
		border-radius: 9px;
		font-weight: 500;
		cursor: pointer;
	}

	.seg label:has(input:checked) {
		background: var(--text);
		color: var(--bg);
		/* Forced colours replace the backgrounds, so the choice also carries an outline. */
		outline: 2px solid transparent;
	}

	.swatches {
		display: flex;
		gap: 10px;
	}

	.swatch {
		position: relative;
		width: 26px;
		height: 26px;
		border-radius: 50%;
		background: var(--accent);
		cursor: pointer;
	}

	.swatch:has(input:checked) {
		outline: 2px solid var(--text);
		outline-offset: 2px;
	}

	.seg label:has(input:focus-visible),
	.swatch:has(input:focus-visible) {
		box-shadow:
			0 0 0 2px var(--surface),
			0 0 0 4px var(--accent);
	}

	/* A radio covers its label unseen, so a click lands on it and the label draws its state. */
	input[type='radio'] {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		margin: 0;
		opacity: 0;
		cursor: pointer;
	}

	@media (forced-colors: active) {
		.seg label:has(input:checked) {
			outline-color: Highlight;
		}
	}
</style>
