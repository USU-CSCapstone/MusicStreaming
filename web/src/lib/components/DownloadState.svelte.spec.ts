import { page } from 'vitest/browser';
import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { DownloadStatus } from '$lib/catalog/protocol';
import DownloadState from './DownloadState.svelte';

/** A status with `counts` and every other count zero. */
const status = (counts: Partial<DownloadStatus>): DownloadStatus => ({
	id: '31',
	pinned: false,
	total: 0,
	wanted: 0,
	done: 0,
	active: 0,
	unplayable: 0,
	...counts
});

it('says partly downloaded with its counts for an album with one track pinned of twelve', async () => {
	render(DownloadState, { status: status({ total: 12, wanted: 1, done: 1 }), text: true });
	await expect.element(page.getByText('Partly downloaded: 1 of 12 songs')).toBeVisible();
});

it('says downloaded, and how many songs it cannot play, when its remaining track is unplayable', async () => {
	const view = render(DownloadState, {
		status: status({ pinned: true, total: 12, wanted: 12, done: 11, unplayable: 1 }),
		text: true
	});
	await expect
		.element(page.getByText('Downloaded, but 1 song can’t be played on this device'))
		.toBeVisible();
	view.unmount();

	render(DownloadState, {
		status: status({ pinned: true, total: 12, wanted: 12, done: 12 }),
		text: true
	});
	await expect.element(page.getByText('Downloaded', { exact: true })).toBeVisible();
});

it('says downloading and waiting', async () => {
	const view = render(DownloadState, {
		status: status({ pinned: true, total: 12, wanted: 12, active: 1 }),
		text: true
	});
	await expect.element(page.getByText('Downloading')).toBeVisible();
	view.unmount();

	render(DownloadState, { status: status({ pinned: true, total: 12, wanted: 12 }), text: true });
	await expect.element(page.getByText('Waiting to download')).toBeVisible();
});

it('names the state for a screen reader without showing words, and is no live region', async () => {
	const { container } = render(DownloadState, {
		status: status({ pinned: true, total: 12, wanted: 12, done: 12 })
	});
	await expect.element(page.getByText('Downloaded')).toHaveClass('visually-hidden');
	expect(container.querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull();
});

it('shows nothing for an entity that is not downloaded or not known', async () => {
	const none = render(DownloadState, { status: status({ total: 12 }), text: true });
	expect(none.container.querySelector('.state')).toBeNull();
	none.unmount();

	const unknown = render(DownloadState, { text: true });
	expect(unknown.container.querySelector('.state')).toBeNull();
});
