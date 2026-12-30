import type { Accent, Theme } from './prefs.svelte';

/**
 * The page's background in each forced theme. A copy of the colours of `app.html`'s `theme-color`
 * metas, which follow the system, and of the manifest's dark one; the appearance spec holds them
 * in step.
 */
const THEME_COLORS = { light: '#e9ebf3', dark: '#0a0a10' } as const;

/**
 * Writes the appearance preferences onto `root`, where `app.css` keys its tokens on them. A forced
 * theme also sets the browser's `theme-color`, which `app.html` sets only to follow the system.
 */
export function applyAppearance(
	root: HTMLElement,
	p: { theme: Theme; accent: Accent; reduceTransparency: boolean }
) {
	if (p.theme === 'system') delete root.dataset.theme;
	else root.dataset.theme = p.theme;
	root.dataset.accent = p.accent;
	if (p.reduceTransparency) root.dataset.transparency = 'reduced';
	else delete root.dataset.transparency;
	setForcedThemeColor(root.ownerDocument, p.theme === 'system' ? null : THEME_COLORS[p.theme]);
}

/**
 * Sets the `theme-color` that overrides the system-following pair, which has no media query and so
 * wins by coming first; `null` takes it away.
 */
function setForcedThemeColor(doc: Document, color: string | null) {
	let meta = doc.head.querySelector<HTMLMetaElement>('meta[name="theme-color"][data-forced]');
	if (color === null) return meta?.remove();
	if (!meta) {
		meta = doc.createElement('meta');
		meta.name = 'theme-color';
		meta.dataset.forced = '';
		doc.head.prepend(meta);
	}
	meta.content = color;
}
