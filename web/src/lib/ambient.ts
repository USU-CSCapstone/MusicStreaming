// The colour of an image, for the ambient layer behind the app: its average, as an OKLCH hue
// and a chroma held below what the layer's tint may take, so the contrast the app's colours
// are tested for holds for any artwork (`app.css`, `--ambient-chroma`).

import { thumbHashToAverageRGBA } from 'thumbhash';
import { thumbHashBytes } from './placeholder';

/** The most chroma the layer takes: `--ambient-chroma`'s value in `app.css`. */
export const MAX_CHROMA = 0.2;
/** An average with less chroma than this is grey, which has no hue worth tinting the app with. */
const GREY = 0.03;

/** An sRGB channel, 0 to 1, as light. */
function linear(v: number): number {
	return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** Linear sRGB as OKLab's a and b (Ottosson's matrices, https://bottosson.github.io/posts/oklab/). */
function oklab(r: number, g: number, b: number): { a: number; b: number } {
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
	return {
		a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
		b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
	};
}

/**
 * The hue (degrees) and chroma of a base64 ThumbHash's average colour, or null where there is no
 * placeholder, it cannot be read, or the image is near grey.
 */
export function ambientColour(placeholder: string | null): { h: number; c: number } | null {
	if (!placeholder) return null;
	let rgba;
	try {
		rgba = thumbHashToAverageRGBA(thumbHashBytes(placeholder));
	} catch {
		return null;
	}
	const { a, b } = oklab(linear(rgba.r), linear(rgba.g), linear(rgba.b));
	const c = Math.hypot(a, b);
	if (c < GREY) return null;
	const h = (Math.atan2(b, a) * 180) / Math.PI;
	return { h: (h + 360) % 360, c: Math.min(c, MAX_CHROMA) };
}

/**
 * The hue equal to `next` that lies within half a turn of `from`, so a transition from `from`
 * takes the short way round. The result may lie outside 0 to 360; CSS hue angles wrap. Exactly
 * opposite hues turn backwards.
 */
export function nearestHue(from: number, next: number): number {
	return from + ((((next - from) % 360) + 540) % 360) - 180;
}
