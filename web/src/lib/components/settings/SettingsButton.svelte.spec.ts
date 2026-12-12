import { createRawSnippet } from 'svelte';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import SettingsButton from './SettingsButton.svelte';

const label = createRawSnippet(() => ({ render: () => '<span>Sign out</span>' }));

describe('SettingsButton', () => {
	it('keeps its label on one line and its width when a narrow row squeezes it', async () => {
		const screen = render(SettingsButton, { children: label });
		const style = getComputedStyle(screen.getByRole('button', { name: 'Sign out' }).element());
		expect(style.flexShrink).toBe('0');
		expect(style.whiteSpace).toBe('nowrap');
	});
});
