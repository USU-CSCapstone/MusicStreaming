import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import html from '../app.html?raw';
import manifest from '../../static/manifest.webmanifest?raw';
import { applyAppearance } from './appearance';

const root = document.createElement('div');
const system = { theme: 'system', accent: 'violet', reduceTransparency: false } as const;

beforeEach(() => {
	root.removeAttribute('data-theme');
	root.removeAttribute('data-transparency');
});

describe('applyAppearance', () => {
	it('dark sets data-theme', () => {
		applyAppearance(root, { ...system, theme: 'dark' });

		expect(root.dataset.theme).toBe('dark');
	});

	it('system removes it', () => {
		applyAppearance(root, { ...system, theme: 'light' });
		applyAppearance(root, system);

		expect(root.hasAttribute('data-theme')).toBe(false);
	});

	it('sets the accent', () => {
		applyAppearance(root, { ...system, accent: 'rose' });

		expect(root.dataset.accent).toBe('rose');
	});

	it('reduced transparency sets data-transparency, and clears it when off', () => {
		applyAppearance(root, { ...system, reduceTransparency: true });
		expect(root.dataset.transparency).toBe('reduced');

		applyAppearance(root, system);
		expect(root.hasAttribute('data-transparency')).toBe(false);
	});
});

describe('the theme-color meta', () => {
	const forced = () => document.head.querySelectorAll('meta[name="theme-color"][data-forced]');

	afterEach(() => applyAppearance(root, system));

	it('is set for a forced theme and follows a change of it', () => {
		applyAppearance(root, { ...system, theme: 'dark' });
		expect(forced()).toHaveLength(1);
		const dark = (forced()[0] as HTMLMetaElement).content;

		applyAppearance(root, { ...system, theme: 'light' });
		expect(forced()).toHaveLength(1);
		expect((forced()[0] as HTMLMetaElement).content).not.toBe(dark);
	});

	it('is, for each forced theme, the colour app.html gives that scheme, and the manifest the dark one', () => {
		const forcedFor = (theme: 'dark' | 'light') => {
			applyAppearance(root, { ...system, theme });
			return (forced()[0] as HTMLMetaElement).content;
		};
		const page = new DOMParser().parseFromString(html, 'text/html');
		const scheme = (theme: string) =>
			page
				.querySelector(`meta[name="theme-color"][media="(prefers-color-scheme: ${theme})"]`)!
				.getAttribute('content');
		const { background_color, theme_color } = JSON.parse(manifest);

		expect([forcedFor('dark'), forcedFor('light')]).toEqual([scheme('dark'), scheme('light')]);
		expect([background_color, theme_color]).toEqual([forcedFor('dark'), forcedFor('dark')]);
	});

	it('is taken away when the theme follows the system', () => {
		applyAppearance(root, { ...system, theme: 'dark' });
		applyAppearance(root, system);

		expect(forced()).toHaveLength(0);
	});
});
