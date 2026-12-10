<script lang="ts">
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
	<div class="group">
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

		<label class="set">
			<div>
				<div class="name">Colour from the artwork</div>
				<div class="hint muted">Tint the background with what is playing</div>
			</div>
			<input type="checkbox" role="switch" bind:checked={prefs.ambient} />
		</label>

		<label class="set">
			<div>
				<div class="name">Reduce transparency</div>
				<div class="hint muted">Solid surfaces instead of glass</div>
			</div>
			<input type="checkbox" role="switch" bind:checked={prefs.reduceTransparency} />
		</label>
	</div>
</SettingsPage>

<style>
	.group {
		background: var(--material-content);
		border: 1px solid var(--line);
		border-radius: 16px;
	}

	.set {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 20px;
		padding: 14px 18px;
		border-bottom: 1px solid var(--line);
	}

	.set:last-child {
		border-bottom: 0;
	}

	label.set {
		cursor: pointer;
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

	input[role='switch'] {
		appearance: none;
		flex: none;
		position: relative;
		width: 40px;
		height: 24px;
		margin: 0;
		border-radius: 12px;
		/* As visible off as the waveform's rest, on a light tile too. */
		background: color-mix(in oklch, var(--text) 22%, transparent);
		cursor: pointer;
	}

	input[role='switch']::after {
		content: '';
		position: absolute;
		top: 3px;
		left: 3px;
		width: 18px;
		height: 18px;
		border-radius: 50%;
		background: #fff;
	}

	input[role='switch']:checked {
		background: var(--accent);
	}

	input[role='switch']:checked::after {
		left: 19px;
	}

	input[role='switch']:focus-visible {
		outline: var(--focus-ring);
		outline-offset: 2px;
	}

	@media (forced-colors: active) {
		input[role='switch']:checked {
			background: Highlight;
		}

		.seg label:has(input:checked) {
			outline-color: Highlight;
		}
	}
</style>
