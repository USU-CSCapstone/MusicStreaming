import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { createRawSnippet } from 'svelte';
import { render } from 'vitest-browser-svelte';
import DetailHeader from './DetailHeader.svelte';

/**
 * A playlist header's buttons beside Play: Edit, Pin, Delete, Remove download and the menu, at
 * their widths.
 */
const actions = createRawSnippet(() => ({
	render: () =>
		`<span style="display: contents">${[82, 38, 38, 170, 38]
			.map((width) => `<button type="button" style="flex: none; width: ${width}px"></button>`)
			.join('')}</span>`
}));

describe('DetailHeader.svelte', () => {
	it('keeps every button within reach on a phone, on more rows where one cannot hold them', async () => {
		await page.viewport(360, 800);
		const { container } = render(DetailHeader, {
			kind: 'Playlist',
			title: 'Signal Mix',
			image: null,
			seed: '1',
			icon: 'album',
			onplay: () => {},
			actions
		});
		const buttons = [...container.querySelectorAll('.buttons button')];
		expect(buttons).toHaveLength(6);
		// A row too wide for the screen is centred past both edges, and its left end cannot be scrolled to.
		for (const button of buttons) {
			const { left, right } = button.getBoundingClientRect();
			expect(left).toBeGreaterThanOrEqual(0);
			expect(right).toBeLessThanOrEqual(innerWidth);
		}
	});

	it('shows the outlines of a stack above its cover', async () => {
		const { container } = render(DetailHeader, {
			kind: 'Playlist',
			title: 'Signal Mix',
			image: null,
			seed: '1',
			icon: 'playlist',
			shape: 'stack'
		});
		// Each shadow is `color x y blur spread`; one that shows above the cover reaches higher
		// than it is spread inwards.
		const outlines = getComputedStyle(container.querySelector('.art .art')!)
			.boxShadow.split(/,\s*(?![^(]*\))/)
			.map((shadow) => (shadow.match(/-?\d+(?:\.\d+)?px/g) ?? []).map(parseFloat))
			.filter(([, y, , spread]) => y < 0 && -y > -spread);
		expect(outlines.length).toBe(2);
	});
});
