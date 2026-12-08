import { beforeEach, describe, expect, it } from 'vitest';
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
