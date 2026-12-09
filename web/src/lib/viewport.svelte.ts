import { MediaQuery } from 'svelte/reactivity';

/** How much room the window gives the shell. */
export type ViewportSize = 'phone' | 'narrow' | 'medium' | 'wide';

const upTo767 = new MediaQuery('max-width: 767px');
const upTo899 = new MediaQuery('max-width: 899px');
const upTo1099 = new MediaQuery('max-width: 1099px');
const coarsePointer = new MediaQuery('pointer: coarse');

/**
 * Which layout the window is in: `phone` up to 767px, `narrow` under 900, `medium` under 1100,
 * else `wide`; and whether the primary pointer is a finger (`touch`), whatever the width.
 */
export const viewport = {
	get size(): ViewportSize {
		if (upTo767.current) return 'phone';
		if (upTo899.current) return 'narrow';
		return upTo1099.current ? 'medium' : 'wide';
	},
	get phone(): boolean {
		return upTo767.current;
	},
	get touch(): boolean {
		return coarsePointer.current;
	}
};
