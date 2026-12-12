// Colour contrast as the browser paints it, for specs that check a label stays readable.

export type Rgba = [number, number, number, number];

const canvas = document.createElement('canvas');
canvas.width = canvas.height = 1;
const paint = canvas.getContext('2d', { willReadFrequently: true })!;

/** The colour a token resolves to under the current theme, as text a canvas accepts. */
export function resolved(token: string): string {
	const probe = document.createElement('div');
	probe.style.cssText = `background-color: var(${token}); forced-color-adjust: none`;
	document.body.append(probe);
	const colour = getComputedStyle(probe).backgroundColor;
	probe.remove();
	return colour;
}

/** The ambient tint an element carrying `data-ambient` resolves when its hue is set to `hue`. */
export function ambientTint(hue: number): string {
	const probe = document.createElement('div');
	probe.dataset.ambient = '';
	probe.style.cssText = `--ambient-hue: ${hue}; background-color: var(--ambient-tint); forced-color-adjust: none`;
	document.body.append(probe);
	const colour = getComputedStyle(probe).backgroundColor;
	probe.remove();
	return colour;
}

/** The pixel left by painting each colour, translucent ones included, over the one before. */
export function stacked(...layers: string[]): Rgba {
	paint.clearRect(0, 0, 1, 1);
	for (const layer of layers) {
		paint.fillStyle = layer;
		paint.fillRect(0, 0, 1, 1);
	}
	return [...paint.getImageData(0, 0, 1, 1).data] as Rgba;
}

export function luminance([r, g, b]: Rgba): number {
	const [lr, lg, lb] = [r, g, b].map((v) => {
		const s = v / 255;
		return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

/** The WCAG contrast ratio of two opaque colours. */
export function contrast(a: Rgba, b: Rgba): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}
