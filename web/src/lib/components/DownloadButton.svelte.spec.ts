import { page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { DownloadStatus, LibraryState } from '$lib/catalog/protocol';

const libraries = vi.hoisted(() => ({}) as Record<string, LibraryState>);
/** What the device says of each entity, by ID; an entity not in it is not answered. */
const known = vi.hoisted(() => ({}) as Record<string, DownloadStatus>);
vi.mock('$lib/catalog/client.svelte', () => ({
	catalog: {
		libraries,
		onChanged: () => () => {},
		download: async ({ ids }: { ids: string[] }) =>
			JSON.stringify(ids.filter((id) => known[id]).map((id) => known[id]))
	}
}));
const pin = vi.hoisted(() => vi.fn<(...args: string[]) => Promise<void>>());
const unpin = vi.hoisted(() => vi.fn<(...args: string[]) => Promise<void>>());
vi.mock('$lib/downloads/downloads.svelte', () => ({ pin, unpin }));

const { RELOAD_MS } = await import('$lib/live.svelte');
/** Waits out what the store keeps of an entity no longer shown. */
const forgotten = () => new Promise((resolve) => setTimeout(resolve, RELOAD_MS + 50));
const { toaster } = await import('$lib/toast.svelte');
const { default: DownloadButton } = await import('./DownloadButton.svelte');

const entity = { kind: 'album', library: '11', id: '31', label: '“Signal”' } as const;
const here: LibraryState = { onDevice: true, applying: false, indexed: true, downloads: 'ok' };
const download = () => page.getByRole('menuitem', { name: /^Download/ });
const remove = () => page.getByRole('menuitem', { name: 'Remove download' });

beforeEach(() => {
	libraries['11'] = here;
	for (const id of Object.keys(known)) delete known[id];
	pin.mockResolvedValue();
	unpin.mockResolvedValue();
});

afterEach(async () => {
	// The store keeps its answers for `RELOAD_MS` after nothing is shown; the next test starts without them.
	await forgotten();
	toaster.dismiss();
	vi.resetAllMocks();
});

describe('DownloadButton.svelte', () => {
	it('is a menu item that downloads the entity on a click or Enter, and says nothing when it works', async () => {
		const onact = vi.fn();
		render(DownloadButton, { ...entity, onact });
		await download().click();
		expect(pin).toHaveBeenLastCalledWith('album', '11', '31');
		expect(onact).toHaveBeenCalledOnce();

		(download().element() as HTMLElement).focus();
		await userEvent.keyboard('{Enter}');
		expect(pin).toHaveBeenCalledTimes(2);
		expect(toaster.current).toBeNull();
	});

	it('removes the download with the entity it was given', async () => {
		render(DownloadButton, { ...entity, kind: 'track', id: '5' });
		await remove().click();
		expect(unpin).toHaveBeenLastCalledWith('track', '11', '5');
	});

	it('shows both items while it is not known to be kept', async () => {
		render(DownloadButton, entity);
		await expect.element(download()).toBeVisible();
		await expect.element(remove()).toBeVisible();
	});

	it('shows only the one that applies once the device’s download states say whether the entity is kept', async () => {
		const status = (pinned: boolean): DownloadStatus => ({
			id: '31',
			pinned,
			total: 12,
			wanted: pinned ? 12 : 0,
			done: 0,
			active: 0,
			unplayable: 0
		});
		const asked = async (pinned: boolean) => {
			known['31'] = status(pinned);
			return render(DownloadButton, entity);
		};
		const names = () =>
			page
				.getByRole('menuitem')
				.elements()
				.map((el) => el.textContent?.trim());

		const view = await asked(false);
		await expect.poll(names).toEqual(['Download']);
		view.unmount();
		await forgotten();

		const kept = await asked(true);
		await expect.poll(names).toEqual(['Remove download']);
		// Unmounted here, so the store forgets the answer before the next test.
		kept.unmount();
	});

	it.each([
		['has no room for the library', { noRoom: { need: 9, free: 1 }, onDevice: false }, /no room/],
		['cannot keep its downloads', { downloads: 'unavailable' }, /can’t be kept/],
		['does not hold the library yet', { onDevice: false }, /until this library is on this device/]
	] as const)('is disabled, with the reason said, when the device %s', async (_, state, reason) => {
		libraries['11'] = { ...here, ...state };
		render(DownloadButton, entity);
		const target = download();
		await expect.element(target).toHaveAttribute('aria-disabled', 'true');
		await expect.element(page.getByText(reason)).toBeVisible();
		await expect.element(target).toHaveAccessibleDescription(reason);

		// Still reached by the keyboard, and does nothing.
		(target.element() as HTMLElement).focus();
		await userEvent.keyboard('{Enter}');
		(target.element() as HTMLElement).click();
		expect(pin).not.toHaveBeenCalled();
	});

	it('says downloads can’t be kept where the browser cannot run the catalog, whatever the library’s state', async () => {
		delete libraries['11'];
		const locks = Object.getOwnPropertyDescriptor(Navigator.prototype, 'locks')!;
		Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
		try {
			render(DownloadButton, entity);
			await expect.element(download()).toHaveAttribute('aria-disabled', 'true');
			await expect.element(page.getByText(/can’t be kept/)).toBeVisible();
		} finally {
			Reflect.deleteProperty(navigator, 'locks');
			expect(Object.getOwnPropertyDescriptor(Navigator.prototype, 'locks')).toEqual(locks);
		}
	});

	it('is disabled for a library the catalog has no state for', async () => {
		delete libraries['11'];
		render(DownloadButton, entity);
		await expect.element(download()).toHaveAttribute('aria-disabled', 'true');
		await expect.element(page.getByText(/until this library is on this device/)).toBeVisible();
	});

	it('says in a toast that a download or a removal failed', async () => {
		pin.mockRejectedValue(new Error('no room'));
		unpin.mockRejectedValue(new Error('gone'));
		render(DownloadButton, entity);
		await download().click();
		await expect.poll(() => toaster.current?.message).toBe('Couldn’t download “Signal”. no room');
		await remove().click();
		await expect
			.poll(() => toaster.current?.message)
			.toBe('Couldn’t remove the download of “Signal”. gone');
	});
});
