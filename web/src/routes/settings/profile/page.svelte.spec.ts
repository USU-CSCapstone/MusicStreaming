import { page } from 'vitest/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

const fake = vi.hoisted(() => ({
	calls: [] as string[],
	libraries: {} as Record<string, object>,
	passwordChanges: [] as object[],
	passwordFailure: null as Error | null
}));

vi.mock('$lib/realtime.svelte', () => ({
	realtime: {
		connected: false,
		offline: false,
		deviceId: '2',
		on: () => () => {},
		start: () => fake.calls.push('start'),
		stop: () => fake.calls.push('stop')
	}
}));
vi.mock('$lib/api/client', async (original) => ({
	...(await original<object>()),
	changeMyPassword: async (_f: unknown, body: object) => {
		fake.passwordChanges.push(body);
		if (fake.passwordFailure) throw fake.passwordFailure;
	}
}));
vi.mock('$lib/catalog/client.svelte', () => ({
	catalog: {
		signOut: async () => void fake.calls.push('wipe'),
		setStreaming: () => {},
		progress: null,
		onChanged: () => () => {},
		get libraries() {
			return fake.libraries;
		}
	}
}));
vi.mock('$lib/last-known', async (original) => ({
	...(await original<object>()),
	setLogoutPending: (on: boolean) => fake.calls.push(`marker ${on}`)
}));
const stale = vi.hoisted(() => ({ reloadIfStale: vi.fn(() => false) }));
vi.mock('$lib/stale-account', () => stale);
// The server is never heard from, so the page stays where it is for the test to look at.
vi.mock('$lib/logout', () => ({
	finishLogout: () => {
		fake.calls.push('told');
		return new Promise(() => {});
	}
}));
vi.mock('$app/state', () => ({
	page: {
		route: { id: '/settings/profile' },
		get data() {
			return {
				me: { id: '1', displayName: 'Owner', username: 'owner', role: 'owner' },
				tagTypes: []
			};
		}
	}
}));

const { default: Profile } = await import('./+page.svelte');
const { loggingOut } = await import('$lib/log-out.svelte');
const { connectivity } = await import('$lib/connectivity.svelte');
const { sender } = await import('$lib/sync/sender');
const { ApiError } = await import('$lib/api/root');
const { memoryEnv } = await import('$lib/sync/store');

beforeEach(() => {
	fake.calls.length = 0;
	stale.reloadIfStale.mockReset().mockReturnValue(false);
	fake.passwordChanges = [];
	fake.passwordFailure = null;
	localStorage.clear();
	// The wait for the server is never over, so the page does not go to the login page.
	vi.useFakeTimers({ toFake: ['setTimeout'] });
});
// `loggingOut` is the app's one flow and outlives each test. A log out confirmed here never
// finishes (the wait above never ends), so it stays busy for the rest of the file: a later test
// that presses Log out would be ignored. Put such a test before the one that confirms.
afterEach(() => {
	loggingOut.cancel();
	vi.useRealTimers();
	vi.restoreAllMocks();
	sender.stop();
	connectivity.setWorkOffline(false);
});

/** Waits, a frame at a time, for `done`: the clock's timers are faked, so a poll could not. */
async function until(done: () => boolean) {
	while (!done()) await new Promise((next) => requestAnimationFrame(next));
}

it('asks before deleting what has not reached the server, and deletes only on yes', async () => {
	connectivity.setWorkOffline(true);
	const env = memoryEnv();
	await env.open('1').put('dead', { key: 'd', rev: 'r', owner: 'tab', createdAt: 1, tries: 20 });
	sender.start('1', { env });
	sender.enqueue('play', { playId: 'p1' } as never);
	render(Profile);
	await page.getByRole('button', { name: 'Log out' }).click();
	await until(() => loggingOut.left !== null);
	expect(loggingOut.left).toEqual({ unsent: 2, setAside: 1 });
	expect(fake.calls).toEqual([]);

	// No is no: nothing is deleted, and the button is back.
	loggingOut.cancel();
	expect(fake.calls).toEqual([]);
	await expect.element(page.getByRole('button', { name: 'Log out', exact: true })).toBeVisible();

	await page.getByRole('button', { name: 'Log out', exact: true }).click();
	await until(() => loggingOut.left !== null);
	void loggingOut.confirm();
	await until(() => fake.calls.includes('told'));
	expect(fake.calls).toEqual(['stop', 'marker true', 'wipe', 'told']);
});

/** Fills the change-password form: the current password, the new one, and the new one again. */
async function fillPassword(current: string, next: string, again: string) {
	await page.getByLabelText('Current password').fill(current);
	await page.getByLabelText('New password', { exact: true }).fill(next);
	await page.getByLabelText('New password again').fill(again);
	await page.getByRole('button', { name: 'Change password' }).click();
}

it('changes the password, clears the form and says the other devices were signed out', async () => {
	render(Profile);
	await expect
		.element(page.getByLabelText('Current password'))
		.toHaveAttribute('autocomplete', 'current-password');
	await expect
		.element(page.getByLabelText('New password', { exact: true }))
		.toHaveAttribute('autocomplete', 'new-password');
	await fillPassword('old one', 'a brand new passphrase', 'a brand new passphrase');
	await expect
		.element(page.getByRole('status'))
		.toHaveTextContent('Your password was changed and your other devices were signed out.');
	expect(fake.passwordChanges).toEqual([
		{ currentPassword: 'old one', newPassword: 'a brand new passphrase' }
	]);
	await expect.element(page.getByLabelText('Current password')).toHaveValue('');
	await expect.element(page.getByLabelText('New password', { exact: true })).toHaveValue('');
	await expect.element(page.getByLabelText('New password again')).toHaveValue('');
});

it.each([
	[403, 'wrong_password', 'Your current password is not correct.'],
	[429, 'rate_limited', 'Too many wrong passwords. Wait a moment and try again.']
])(
	'shows the server’s %i %s message, and keeps the form and the session',
	async (status, code, detail) => {
		fake.passwordFailure = new ApiError(status, code, detail);
		render(Profile);
		await fillPassword('wrong', 'a brand new passphrase', 'a brand new passphrase');
		await expect.element(page.getByRole('alert')).toHaveTextContent(detail);
		await expect.element(page.getByLabelText('Current password')).toHaveValue('wrong');
		await expect.element(page.getByRole('status')).not.toBeInTheDocument();
		expect(fake.calls).not.toContain('wipe');
	}
);

it('shows a weak password’s message as the server sends it', async () => {
	const detail = 'This is a top-10 common password. Choose a longer or less predictable password.';
	fake.passwordFailure = new ApiError(422, 'weak_password', detail);
	render(Profile);
	await fillPassword('old one', 'password', 'password');
	await expect.element(page.getByRole('alert')).toHaveTextContent(detail);
});

it('refuses new passwords that differ, without sending', async () => {
	render(Profile);
	await fillPassword('old one', 'a brand new passphrase', 'a different one');
	await expect
		.element(page.getByRole('alert'))
		.toHaveTextContent('The new passwords do not match.');
	expect(fake.passwordChanges).toEqual([]);
});
