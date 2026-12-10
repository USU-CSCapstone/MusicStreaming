import { page } from 'vitest/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

const fake = vi.hoisted(() => ({
	signedOutOthers: 0,
	failure: null as Error | null
}));

vi.mock('$lib/realtime.svelte', () => ({
	realtime: { connected: false, offline: false, deviceId: '2', on: () => () => {} }
}));
vi.mock('$lib/api/client', async (original) => ({
	...(await original<object>()),
	signOutMyOtherDevices: async () => {
		fake.signedOutOthers++;
		if (fake.failure) throw fake.failure;
	}
}));
vi.mock('$app/state', () => ({
	page: {
		route: { id: '/settings/devices' },
		get data() {
			return {
				me: { id: '1', displayName: 'Owner', username: 'owner', role: 'owner' },
				tagTypes: []
			};
		}
	}
}));

const { default: Devices } = await import('./+page.svelte');
const { playback } = await import('$lib/playback.svelte');
const { ApiError } = await import('$lib/api/root');

beforeEach(() => {
	fake.signedOutOthers = 0;
	fake.failure = null;
	playback.devices = [];
});
afterEach(() => vi.restoreAllMocks());

const device = (id: string, name: string) =>
	({ id, name, type: 'desktop', connected: true, firstSeenAt: '', lastSeenAt: '' }) as never;

it('offers to sign out all other devices only when another is signed in', async () => {
	playback.devices = [device('2', 'Phone')];
	render(Devices);
	await expect.element(page.getByRole('list', { name: 'Devices' })).toBeVisible();
	await expect
		.element(page.getByRole('button', { name: 'Sign out all other devices' }))
		.not.toBeInTheDocument();
	playback.devices = [device('2', 'Phone'), device('1', 'Desk')];
	await expect
		.element(page.getByRole('button', { name: 'Sign out all other devices' }))
		.toBeVisible();
});

it("shows the server's reason in the dialog when signing out the others fails", async () => {
	playback.devices = [device('2', 'Phone'), device('1', 'Desk')];
	fake.failure = new ApiError(500, undefined, 'Internal Server Error');
	render(Devices);
	await page.getByRole('button', { name: 'Sign out all other devices' }).click();
	await page
		.getByRole('dialog')
		.getByRole('button', { name: 'Sign out all other devices' })
		.click();
	await expect.element(page.getByRole('alert')).toHaveTextContent(/^Internal Server Error$/);
});

it('asks before signing out all other devices, and signs them out only on yes', async () => {
	playback.devices = [device('2', 'Phone'), device('1', 'Desk')];
	render(Devices);
	await page.getByRole('button', { name: 'Sign out all other devices' }).click();
	await expect.element(page.getByRole('dialog')).toBeVisible();
	expect(fake.signedOutOthers).toBe(0);

	await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
	await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
	expect(fake.signedOutOthers).toBe(0);

	await page.getByRole('button', { name: 'Sign out all other devices' }).click();
	await page
		.getByRole('dialog')
		.getByRole('button', { name: 'Sign out all other devices' })
		.click();
	await vi.waitFor(() => expect(fake.signedOutOthers).toBe(1));
	await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
});
