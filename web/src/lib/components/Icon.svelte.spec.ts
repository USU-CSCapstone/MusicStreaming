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
