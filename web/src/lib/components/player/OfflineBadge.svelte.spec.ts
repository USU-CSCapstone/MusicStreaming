import { page } from 'vitest/browser';
import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { connectivity } from '$lib/connectivity.svelte';
import OfflineBadge from './OfflineBadge.svelte';

afterEach(() => {
	connectivity.reach();
	connectivity.setWorkOffline(false);
});

describe('OfflineBadge.svelte', () => {
	it('says nothing while online, and says when the device is offline', async () => {
		connectivity.reach();
		render(OfflineBadge);
		const status = page.getByRole('status', { includeHidden: true });
		await expect.element(status).toHaveTextContent('');
		connectivity.lose();
		await expect.element(status).toHaveTextContent('Offline');
	});

	it('says working offline when the user chose it', async () => {
		connectivity.setWorkOffline(true);
		render(OfflineBadge);
		await expect.element(page.getByRole('status')).toHaveTextContent('Working offline');
	});
});
