import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cdp } from 'vitest/browser';
import '../app.css';
import { ACCENTS } from './prefs.svelte';

type Rgba = [number, number, number, number];

const root = document.documentElement;
const canvas = document.createElement('canvas');
canvas.width = canvas.height = 1;
const paint = canvas.getContext('2d', { willReadFrequently: true })!;

/** The colour a token resolves to under the current theme, as text a canvas accepts. */
function resolved(token: string): string {
	const probe = document.createElement('div');
	probe.style.cssText = `background-color: var(${token}); forced-color-adjust: none`;
	document.body.append(probe);
	const colour = getComputedStyle(probe).backgroundColor;
	probe.remove();
	return colour;
}

/** The ambient tint an element carrying `data-ambient` resolves when its hue is set to `hue`. */
function ambientTint(hue: number): string {
	const probe = document.createElement('div');
	probe.dataset.ambient = '';
	probe.style.cssText = `--ambient-hue: ${hue}; background-color: var(--ambient-tint); forced-color-adjust: none`;
	document.body.append(probe);
	const colour = getComputedStyle(probe).backgroundColor;
	probe.remove();
	return colour;
}

/** The pixel left by painting each colour, translucent ones included, over the one before. */
function stacked(...layers: string[]): Rgba {
	paint.clearRect(0, 0, 1, 1);
	for (const layer of layers) {
		paint.fillStyle = layer;
		paint.fillRect(0, 0, 1, 1);
	}
	return [...paint.getImageData(0, 0, 1, 1).data] as Rgba;
}

/** `pixel` with `layer` painted over it. */
function stackedOn(pixel: Rgba, layer: string): Rgba {
	return stacked(`rgb(${pixel[0]} ${pixel[1]} ${pixel[2]})`, layer);
}

function luminance([r, g, b]: Rgba): number {
	const [lr, lg, lb] = [r, g, b].map((v) => {
		const s = v / 255;
		return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function contrast(a: Rgba, b: Rgba): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}

/** Whether a token is the same whatever lies under it. */
function opaque(token: string): boolean {
	const colour = resolved(token);
	const [over, under] = [stacked('white', colour), stacked('black', colour)];
	return over.every((v, i) => v === under[i]);
}

async function emulate(features: Record<string, string>) {
	await cdp().send('Emulation.setEmulatedMedia', {
		features: Object.entries(features).map(([name, value]) => ({ name, value }))
	});
}

const HUES = Array.from({ length: 24 }, (_, i) => i * 15);
const THEMES = ['dark', 'light'] as const;

beforeAll(() => {
	document.body.style.margin = '0';
});

afterEach(async () => {
	delete root.dataset.theme;
	delete root.dataset.accent;
	delete root.dataset.transparency;
	await emulate({});
});

describe.each(THEMES)('the %s theme', (theme) => {
	/** Forces the theme against the opposite system scheme, so only `data-theme` can have chosen it. */
	const use = async () => {
		await emulate({ 'prefers-color-scheme': theme === 'dark' ? 'light' : 'dark' });
		root.dataset.theme = theme;
		const [base, text] = [resolved('--material-base'), resolved('--text')];
		const dark = luminance(stacked(base)) < luminance(stacked(text));
		expect(dark, 'the theme overrides the system').toBe(theme === 'dark');
	};

	it('text and muted text reach 4.5:1 on base, the materials and their solid forms over the ambient layer at its most saturated', async () => {
		await use();
		for (const hue of HUES) {
			const base = [resolved('--material-base'), ambientTint(hue)];
			const surfaces = {
				base: stacked(...base),
				chrome: stacked(...base, resolved('--material-chrome')),
				content: stacked(...base, resolved('--material-content')),
				chromeSolid: stacked(...base, resolved('--chrome-solid')),
				contentSolid: stacked(...base, resolved('--content-solid')),
				overlaySolid: stacked(...base, resolved('--overlay-solid'))
			};
			for (const [name, surface] of Object.entries(surfaces)) {
				for (const fill of [null, '--fill', '--fill-hover']) {
					const under = fill ? stackedOn(surface, resolved(fill)) : surface;
					for (const text of ['--text', '--muted']) {
						const ratio = contrast(stacked(resolved(text)), under);
						expect(ratio, `${text} on ${name}${fill ?? ''} at hue ${hue}`).toBeGreaterThanOrEqual(
							4.5
						);
					}
				}
			}
		}
	});

	it('text and muted text reach 4.5:1 on the overlay over pure white and pure black', async () => {
		await use();
		for (const under of ['white', 'black']) {
			const overlay = stacked(under, resolved('--material-overlay'));
			for (const fill of [null, '--fill', '--fill-hover']) {
				const surface = fill ? stackedOn(overlay, resolved(fill)) : overlay;
				for (const text of ['--text', '--muted']) {
					const ratio = contrast(stacked(resolved(text)), surface);
					expect(ratio, `${text} on ${fill ?? 'overlay'} over ${under}`).toBeGreaterThanOrEqual(
						4.5
					);
				}
			}
		}
	});

	it('every accent reaches 4.5:1 under its on-accent colour', async () => {
		await use();
		for (const accent of ACCENTS) {
			root.dataset.accent = accent;
			const ratio = contrast(stacked(resolved('--on-accent')), stacked(resolved('--accent')));
			expect(ratio, accent).toBeGreaterThanOrEqual(4.5);
		}
	});

	it('danger and warn reach 4.5:1 on base', async () => {
		await use();
		for (const status of ['--danger', '--warn']) {
			const ratio = contrast(stacked(resolved(status)), stacked(resolved('--material-base')));
			expect(ratio, status).toBeGreaterThanOrEqual(4.5);
		}
	});
});

describe('the ambient layer', () => {
	it('an element carrying data-ambient resolves its tint from the hue set on it', () => {
		expect(ambientTint(30)).not.toBe(ambientTint(200));
	});
});

describe('solid materials', () => {
	const materials = ['--material-chrome', '--material-overlay', '--material-content'];

	it('are translucent by default', () => {
		for (const material of materials) expect(opaque(material), material).toBe(false);
	});

	it('reduced transparency makes chrome opaque', async () => {
		await emulate({ 'prefers-reduced-transparency': 'reduce' });

		for (const material of materials) expect(opaque(material), material).toBe(true);
		expect(getComputedStyle(root).getPropertyValue('--overlay-filter').trim()).toBe('none');
	});

	it('the in-app setting makes every material opaque', () => {
		root.dataset.transparency = 'reduced';

		for (const material of materials) expect(opaque(material), material).toBe(true);
		expect(getComputedStyle(root).getPropertyValue('--overlay-filter').trim()).toBe('none');
	});

	it('more contrast makes every material opaque', async () => {
		await emulate({ 'prefers-contrast': 'more' });

		for (const material of materials) expect(opaque(material), material).toBe(true);
	});

	it('forced colors make every material opaque', async () => {
		await emulate({ 'forced-colors': 'active' });

		for (const material of materials) expect(opaque(material), material).toBe(true);
	});
});

describe('forced colors', () => {
	it.each([
		['aria-current', 'page'],
		['aria-pressed', 'true'],
		['aria-selected', 'true']
	])('outline a control with %s="%s", and not one without', async (attribute, value) => {
		await emulate({ 'forced-colors': 'active' });
		const on = document.body.appendChild(document.createElement('button'));
		const off = document.body.appendChild(document.createElement('button'));
		on.setAttribute(attribute, value);
		off.setAttribute(attribute, 'false');

		expect([getComputedStyle(on).outlineStyle, getComputedStyle(off).outlineStyle]).toEqual([
			'solid',
			'none'
		]);
		on.remove();
		off.remove();
	});
});
