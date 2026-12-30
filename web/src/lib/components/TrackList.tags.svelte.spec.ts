import { page } from 'vitest/browser';
import { beforeEach, describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import TrackList from './TrackList.svelte';

describe('TrackList.svelte filtered', () => {
	beforeEach(async () => {
		await page.viewport(1280, 800);
	});

	it('keeps its headings for a filter that leaves nothing, and leaves clearing it to the toolbar', async () => {
		render(TrackList, {
			tracks: [],
			empty: 'No songs carry these tags.',
			filtered: true,
			onsort: () => {}
		});
		await expect.element(page.getByText('No songs carry these tags.')).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Title' })).toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Clear filters' }))
			.not.toBeInTheDocument();
	});
});
