import { page, userEvent } from 'vitest/browser';
import { afterEach, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { SHORTCUTS, shortcuts } from '$lib/shortcuts.svelte';
import ShortcutsDialog from './ShortcutsDialog.svelte';

afterEach(() => {
	shortcuts.help = false;
});

const dialog = () => page.getByRole('dialog', { name: 'Keyboard shortcuts' });

it('is closed until asked for', async () => {
	render(ShortcutsDialog);
	await expect.element(dialog()).not.toBeInTheDocument();
});

it('names every shortcut, by group, once "?" opens it', async () => {
	render(ShortcutsDialog);
	addEventListener('keydown', shortcuts.handle);
	try {
		await userEvent.keyboard('?');
	} finally {
		removeEventListener('keydown', shortcuts.handle);
	}
	await expect.element(dialog()).toBeVisible();
	for (const { label, group, keys } of SHORTCUTS) {
		const row = dialog()
			.getByRole('region', { name: group })
			.getByRole('listitem')
			.filter({ hasText: label })
			.filter({ hasText: keys.at(-1)! });
		await expect.element(row.first()).toBeVisible();
	}
});

it('closes with Escape and with Close, and asks to be opened again', async () => {
	render(ShortcutsDialog);
	shortcuts.help = true;
	await expect.element(dialog()).toBeVisible();
	await userEvent.keyboard('{Escape}');
	await expect.element(dialog()).not.toBeInTheDocument();
	expect(shortcuts.help).toBe(false);

	shortcuts.help = true;
	await page.getByRole('button', { name: 'Close' }).click();
	await expect.element(dialog()).not.toBeInTheDocument();
	expect(shortcuts.help).toBe(false);
});
