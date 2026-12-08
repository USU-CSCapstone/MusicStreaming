import type { Accent, Theme } from './prefs.svelte';

/** Writes the appearance preferences onto `root`, where `app.css` keys its tokens on them. */
export function applyAppearance(
	root: HTMLElement,
	p: { theme: Theme; accent: Accent; reduceTransparency: boolean }
) {
	if (p.theme === 'system') delete root.dataset.theme;
	else root.dataset.theme = p.theme;
	root.dataset.accent = p.accent;
	if (p.reduceTransparency) root.dataset.transparency = 'reduced';
	else delete root.dataset.transparency;
}
