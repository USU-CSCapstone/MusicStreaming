import { beforeEach, describe, expect, it, vi } from 'vitest';

// The root load with the real catalog, device storage and caches; only the server is a fake.
const api = vi.hoisted(() => ({
	getServerInfo: vi.fn(async () => ({ setupRequired: false })),
	getMe: vi.fn(),
	listLibraries: vi.fn(async () => ({ items: [] })),
	listTagTypes: vi.fn(async () => [])
}));
vi.mock('$lib/api/client', () => api);
vi.mock('$app/paths', () => ({ base: '', resolve: (path: string) => path }));
vi.mock('$lib/logout', () => ({ finishLogout: vi.fn(async () => {}) }));

import { catalog } from '$lib/catalog/client.svelte';
import { WIPE_OWED, owner } from '$lib/last-known';
import { load } from './+layout';

/** Runs the layout's load for the page at `route`. */
const loadAt = (route: string) =>
	load({ fetch, route: { id: route }, untrack: (f: () => unknown) => f() } as never) as Promise<{
		claimed?: unknown;
	}>;

/** Leaves an account's images on the device. */
const leaveImages = async () => (await caches.open('images-1')).put('/a', new Response('jpeg'));

beforeEach(() => {
	localStorage.clear();
	api.getMe.mockReset();
});

describe('the root load with a wipe owed', () => {
	it('wipes at the login page with no one signed in, and deletes nothing without a marker', async () => {
		api.getMe.mockRejectedValue(new Error('unauthenticated'));
		await leaveImages();
		await loadAt('/login');
		await catalog.finishWipe();
		expect(await caches.has('images-1')).toBe(true);

		localStorage.setItem(WIPE_OWED, 'all');
		await loadAt('/login');
		await catalog.finishWipe();
		expect(await caches.has('images-1')).toBe(false);
		expect(localStorage.getItem(WIPE_OWED)).toBeNull();
	});

	it('claims the device for no one while the wipe cannot finish, and for the account once it does', async () => {
		api.getMe.mockResolvedValue({ id: '2' });
		localStorage.setItem(WIPE_OWED, 'all');
		await leaveImages();
		const remove = caches.delete.bind(caches);
		const refused = vi
			.spyOn(caches, 'delete')
			.mockImplementation(async (name) =>
				name.startsWith('images-') ? Promise.reject(new Error('refused')) : remove(name)
			);
		try {
			await expect(loadAt('/')).resolves.toMatchObject({ claimed: false });
			expect(owner()).toBeNull();
			expect(localStorage.getItem(WIPE_OWED)).toBe('all');
		} finally {
			refused.mockRestore();
		}

		await expect(loadAt('/')).resolves.toMatchObject({ claimed: true });
		expect(owner()).toBe('2');
		expect(await caches.has('images-1')).toBe(false);
		expect(localStorage.getItem(WIPE_OWED)).toBeNull();
	});
});
