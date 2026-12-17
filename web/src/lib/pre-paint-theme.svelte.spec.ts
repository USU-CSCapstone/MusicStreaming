import { afterEach, expect, it } from 'vitest';
import html from '../app.html?raw';
import { prefs, THEMES } from './prefs.svelte';

// The script in `app.html` that sets a forced theme before the page paints, run as it is there.
const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1];
const run = () => new Function(script)();

afterEach(() => {
	delete document.documentElement.dataset.theme;
	prefs.theme = 'system';
});

it.each(THEMES.filter((t) => t !== 'system'))('sets the %s theme prefs stored', (theme) => {
	prefs.theme = theme;
	run();

	expect(document.documentElement.dataset.theme).toBe(theme);
});

it.each([['"system"'], ['{not json'], ['"purple"']])('leaves %s to the system', (stored) => {
	localStorage.setItem('jewelcase.theme', stored);
	run();

	expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
});
