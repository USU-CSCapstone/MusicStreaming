import { page as view, userEvent } from 'vitest/browser';
import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { PluginSettings } from '$lib/api/plugins';
import SettingsDialog from './SettingsDialog.svelte';

it.each([
	['Escape', () => userEvent.keyboard('{Escape}')],
	['Cancel', () => view.getByRole('button', { name: 'Cancel' }).click()]
])('gives focus back to what opened it when dismissed by %s', async (_, dismiss) => {
	const opener = document.body.appendChild(document.createElement('button'));
	opener.focus();
	const dialog = render(SettingsDialog, {
		title: 'Connect Scrobbler',
		load: async () => ({ schema: { properties: {} }, values: {} }) as unknown as PluginSettings,
		save: async () => {},
		onclose: () => dialog.unmount()
	});
	await expect.element(view.getByRole('dialog', { name: 'Connect Scrobbler' })).toBeVisible();

	await dismiss();
	await expect.element(view.getByRole('dialog')).not.toBeInTheDocument();
	expect(document.activeElement).toBe(opener);
	opener.remove();
});
