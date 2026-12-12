import { rgbaToThumbHash } from 'thumbhash';

/** The base64 ThumbHash of a 4x4 picture of one colour, as the server sends it. */
export function solid(r: number, g: number, b: number): string {
	const rgba = new Uint8Array(4 * 4 * 4);
	for (let i = 0; i < rgba.length; i += 4) rgba.set([r, g, b, 255], i);
	return btoa(String.fromCharCode(...rgbaToThumbHash(4, 4, rgba)));
}
