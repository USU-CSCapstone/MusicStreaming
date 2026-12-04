import { page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { LibraryState } from '$lib/catalog/protocol';

const libraries = vi.hoisted(() => ({}) as Record<string, LibraryState>);
vi.mock('$lib/catalog/client.svelte', () => ({ catalog: { libraries } }));
const pin = vi.hoisted(() => vi.fn<(...args: string[]) => Promise<void>>());
const unpin = vi.hoisted(() => vi.fn<(...args: string[]) => Promise<void>>());
vi.mock('$lib/downloads/downloads.svelte', () => ({ pin, unpin }));

const { toaster } = await import('$lib/toast.svelte');
const { default: DownloadButton } = await import('./DownloadButton.svelte');

const entity = { kind: 'album', library: '11', id: '31', label: '“Signal”' } as const;
const here: LibraryState = { onDevice: true, applying: false, indexed: true, downloads: 'ok' };
const download = () => page.getByRole('button', { name: /^Download/ });
const remove = () => page.getByRole('button', { name: 'Remove download' });

beforeEach(() => {
	localStorage.setItem('jewelcase.downloads', '1');
	libraries['11'] = here;
	pin.mockResolvedValue();
	unpin.mockResolvedValue();
});

afterEach(() => {
	localStorage.clear();
	toaster.dismiss();
	vi.resetAllMocks();
});

describe('DownloadButton.svelte', () => {
	it('is a real button that downloads the entity on a click or Enter, and says nothing when it works', async () => {
		const onact = vi.fn();
		render(DownloadButton, { ...entity, as: 'button', onact });
		await download().click();
		expect(pin).toHaveBeenLastCalledWith('album', '11', '31');
		expect(onact).toHaveBeenCalledOnce();

		(download().element() as HTMLElement).focus();
		await userEvent.keyboard('{Enter}');
		expect(pin).toHaveBeenCalledTimes(2);
		expect(toaster.current).toBeNull();
	});

	it('removes the download with the entity it was given', async () => {
		render(DownloadButton, { ...entity, kind: 'track', id: '5', as: 'item' });
		await page.getByRole('menuitem', { name: 'Remove download' }).click();
		expect(unpin).toHaveBeenLastCalledWith('track', '11', '5');
	});

	it('shows both items of a menu and only Download on a header while it is not known to be kept', async () => {
		const menu = render(DownloadButton, { ...entity, as: 'item' });
		await expect.element(page.getByRole('menuitem', { name: /^Download/ })).toBeVisible();
		await expect.element(page.getByRole('menuitem', { name: 'Remove download' })).toBeVisible();
		menu.unmount();

		render(DownloadButton, { ...entity, as: 'button' });
		await expect.element(download()).toBeVisible();
		expect(remove().elements()).toHaveLength(0);
	});

	it('shows only the one that applies once it is known whether the entity is kept', async () => {
		const kept = render(DownloadButton, { ...entity, as: 'item', pinned: true });
		await expect.element(page.getByRole('menuitem', { name: 'Remove download' })).toBeVisible();
		expect(page.getByRole('menuitem', { name: /^Download/ }).elements()).toHaveLength(0);
		kept.unmount();

		const header = render(DownloadButton, { ...entity, as: 'button', pinned: true });
		await expect.element(remove()).toBeVisible();
		expect(download().elements()).toHaveLength(0);
		header.unmount();

		render(DownloadButton, { ...entity, as: 'item', pinned: false });
		await expect.element(page.getByRole('menuitem', { name: /^Download/ })).toBeVisible();
		expect(page.getByRole('menuitem', { name: 'Remove download' }).elements()).toHaveLength(0);
	});

	it.each([
		['has no room for the library', { noRoom: { need: 9, free: 1 }, onDevice: false }, /no room/],
		['cannot keep its downloads', { downloads: 'unavailable' }, /can’t be kept/],
		['does not hold the library yet', { onDevice: false }, /until this library is on this device/]
	] as const)(
		'is disabled, with the reason said, when the device %s, on a header and in a menu',
		async (_, state, reason) => {
			libraries['11'] = { ...here, ...state };
			for (const as of ['button', 'item'] as const) {
				const view = render(DownloadButton, { ...entity, as });
				const button = as === 'item' ? page.getByRole('menuitem') : page.getByRole('button');
				const target = button.first();
				await expect.element(target).toHaveAttribute('aria-disabled', 'true');
				await expect.element(page.getByText(reason)).toBeVisible();
				await expect.element(target).toHaveAccessibleDescription(reason);

				// Still reached by the keyboard, and does nothing.
				(target.element() as HTMLElement).focus();
				await userEvent.keyboard('{Enter}');
				(target.element() as HTMLElement).click();
				expect(pin).not.toHaveBeenCalled();
				view.unmount();
			}
		}
	);

	it('is disabled for a library the catalog has no state for', async () => {
		delete libraries['11'];
		render(DownloadButton, { ...entity, as: 'button' });
		await expect.element(download()).toHaveAttribute('aria-disabled', 'true');
		await expect.element(page.getByText(/until this library is on this device/)).toBeVisible();
	});

	it('says in a toast that a download or a removal failed', async () => {
		pin.mockRejectedValue(new Error('no room'));
		unpin.mockRejectedValue(new Error('gone'));
		render(DownloadButton, { ...entity, as: 'item' });
		await page.getByRole('menuitem', { name: /^Download/ }).click();
		await expect.poll(() => toaster.current?.message).toBe('Couldn’t download “Signal”. no room');
		await page.getByRole('menuitem', { name: 'Remove download' }).click();
		await expect
			.poll(() => toaster.current?.message)
			.toBe('Couldn’t remove the download of “Signal”. gone');
	});

	it('shows nothing with the flag off', async () => {
		localStorage.clear();
		render(DownloadButton, { ...entity, as: 'item' });
		render(DownloadButton, { ...entity, as: 'button' });
		expect(page.getByRole('button').elements()).toHaveLength(0);
		expect(page.getByRole('menuitem').elements()).toHaveLength(0);
	});
});
