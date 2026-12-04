import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
	getServerInfo: vi.fn(async () => ({ setupRequired: false })),
	getMe: vi.fn(),
	listLibraries: vi.fn(),
	listTagTypes: vi.fn()
}));
vi.mock('$lib/api/client', () => api);
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));
const catalog = vi.hoisted(() => ({
	signOut: vi.fn(async () => true),
	finishWipe: vi.fn(async () => true)
}));
vi.mock('$lib/catalog/client.svelte', () => ({ catalog }));
const kept = vi.hoisted(() => ({
	owner: null as string | null,
	pending: false,
	claim: vi.fn(),
	remember: vi.fn()
}));
vi.mock('$lib/last-known', () => ({
	owner: () => kept.owner,
	claim: kept.claim,
	remember: kept.remember,
	logoutPending: () => kept.pending
}));
const logout = vi.hoisted(() => ({ finishLogout: vi.fn(async () => {}) }));
vi.mock('$lib/logout', () => logout);

import { load } from './+layout';

/** Runs the layout's load for the page at `route`. */
const loadAt = (route: string) =>
	load({ fetch, route: { id: route }, untrack: (f: () => unknown) => f() } as never) as Promise<{
		me: unknown;
	}>;

beforeEach(() => {
	kept.owner = null;
	kept.pending = false;
	for (const mock of [api.getMe, api.listLibraries, api.listTagTypes]) mock.mockReset();
	api.listLibraries.mockResolvedValue({ items: [] });
	catalog.signOut.mockReset().mockResolvedValue(true);
	catalog.finishWipe.mockReset().mockResolvedValue(true);
	kept.claim.mockClear();
	kept.remember.mockClear();
	logout.finishLogout.mockClear();
});

describe('the app layout load', () => {
	it('sends a signed-in visit to the login page home, so it never wipes a valid session', async () => {
		api.getMe.mockResolvedValue({ id: '1' });
		await expect(loadAt('/login')).rejects.toMatchObject({ status: 307, location: '/' });
	});

	it('shows the login page where there is no session', async () => {
		api.getMe.mockRejectedValue(new Error('unauthenticated'));
		await expect(loadAt('/login')).resolves.toMatchObject({ me: null });
	});

	it('shows only the login page while a logout is waiting to be told, and never asks who is signed in', async () => {
		kept.pending = true;
		await expect(loadAt('/login')).resolves.toMatchObject({ me: null });
		await expect(loadAt('/albums')).rejects.toMatchObject({ status: 307, location: '/login' });
		expect(api.getMe).not.toHaveBeenCalled();
		expect(logout.finishLogout).toHaveBeenCalledTimes(2);
		// The logout's wipe is finished as at every load, and not run again.
		expect(catalog.finishWipe).toHaveBeenCalledTimes(2);
		expect(catalog.signOut).not.toHaveBeenCalled();
	});

	it.each(['/login', '/invite', '/reset', '/albums'])(
		'finishes a wipe still owed at the head of the load of %s',
		async (route) => {
			api.getMe.mockRejectedValue(new Error('unauthenticated'));
			await loadAt(route).catch(() => {});
			expect(catalog.finishWipe).toHaveBeenCalledTimes(1);
		}
	);

	it('claims the device only once an owed wipe is finished', async () => {
		api.getMe.mockResolvedValue({ id: '2' });
		const order: string[] = [];
		catalog.finishWipe.mockImplementation(async () => {
			await new Promise((resolve) => setTimeout(resolve));
			order.push('wiped');
			return true;
		});
		kept.claim.mockImplementation(() => void order.push('claimed'));
		await expect(loadAt('/')).resolves.toMatchObject({ claimed: true });
		expect(order).toEqual(['wiped', 'claimed']);
	});

	it('adopts no one while an owed wipe cannot finish, and serves the session from the server', async () => {
		api.getMe.mockResolvedValue({ id: '2' });
		api.listLibraries.mockResolvedValue({ items: [{ id: '7' }] });
		api.listTagTypes.mockResolvedValue([]);
		catalog.finishWipe.mockResolvedValue(false);
		await expect(loadAt('/')).resolves.toMatchObject({
			me: { id: '2' },
			library: { id: '7' },
			claimed: false
		});
		expect(kept.claim).not.toHaveBeenCalled();
		expect(catalog.signOut).not.toHaveBeenCalled();
	});

	it('claims nothing where the wipe of another account’s data does not finish', async () => {
		kept.owner = '1';
		api.getMe.mockResolvedValue({ id: '2' });
		catalog.signOut.mockResolvedValue(false);
		await expect(loadAt('/')).resolves.toMatchObject({ claimed: false });
		expect(kept.claim).not.toHaveBeenCalled();
		expect(kept.remember).not.toHaveBeenCalled();
	});

	it.each(['/invite', '/reset'])(
		'shows %s without asking who is signed in, so an ended session’s files stay',
		async (route) => {
			kept.owner = '1';
			await expect(loadAt(route)).resolves.toEqual({
				me: null,
				library: null,
				libraries: [],
				tagTypes: [],
				claimed: false
			});
			expect(api.getMe).not.toHaveBeenCalled();
			expect(catalog.signOut).not.toHaveBeenCalled();
			expect(kept.claim).not.toHaveBeenCalled();
		}
	);

	it.each(['/invite', '/reset'])(
		'sends %s to setup on a new server, and to the login page while a logout waits',
		async (route) => {
			api.getServerInfo.mockResolvedValueOnce({ setupRequired: true });
			await expect(loadAt(route)).rejects.toMatchObject({ status: 307, location: '/setup' });
			kept.pending = true;
			await expect(loadAt(route)).rejects.toMatchObject({ status: 307, location: '/login' });
		}
	);

	it('wipes what another account left before this one connects', async () => {
		kept.owner = '1';
		api.getMe.mockResolvedValue({ id: '2' });
		const order: string[] = [];
		catalog.signOut.mockImplementation(async () => (order.push('wiped'), true));
		api.listLibraries.mockImplementation(async () => (order.push('libraries'), { items: [] }));

		await loadAt('/');
		// The first answer may be the last account's; the one that is used comes after the wipe.
		expect(order).toEqual(['libraries', 'wiped', 'libraries']);
		expect(kept.remember).toHaveBeenCalledWith({ me: { id: '2' } });
		expect(kept.claim).toHaveBeenCalledWith('2');
	});

	it('keeps what the same account left, and claims a device nobody owned', async () => {
		kept.owner = '1';
		api.getMe.mockResolvedValue({ id: '1' });
		await loadAt('/');
		expect(catalog.signOut).not.toHaveBeenCalled();
		expect(kept.claim).not.toHaveBeenCalled();
		// The usual start asks for the libraries once, beside who is signed in.
		expect(api.listLibraries).toHaveBeenCalledTimes(1);

		kept.owner = null;
		await loadAt('/');
		expect(catalog.signOut).not.toHaveBeenCalled();
		expect(kept.claim).toHaveBeenCalledWith('1');
	});

	it('gives every library the account is listed, for the service worker', async () => {
		api.getMe.mockResolvedValue({ id: '1' });
		api.listLibraries.mockResolvedValue({ items: [{ id: '7' }, { id: '8' }] });
		api.listTagTypes.mockResolvedValue([]);
		await expect(loadAt('/')).resolves.toMatchObject({
			library: { id: '7' },
			libraries: ['7', '8']
		});
	});
});
