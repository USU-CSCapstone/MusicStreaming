import { render } from 'vitest-browser-svelte';
import { expect, test } from 'vitest';
import Icon, { iconNames } from './Icon.svelte';

test('every icon name draws', () => {
	for (const name of iconNames) {
		const { container } = render(Icon, { name });
		const svg = container.querySelector('svg');
		expect(svg, name).not.toBeNull();
		expect(svg!.children.length, name).toBeGreaterThan(0);
	}
});

test('one that is on is solid, where it has a solid form', () => {
	const drawn = (name: 'home' | 'plus', on: boolean) =>
		render(Icon, { name, on }).container.querySelector('path')!.getAttribute('d');
	expect(drawn('home', true)).not.toBe(drawn('home', false));
	expect(drawn('plus', true)).toBe(drawn('plus', false));
});
