import { page as view } from 'vitest/browser';
import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

const state = vi.hoisted(() => ({
	page: {
		route: { id: '/settings/appearance' },
		url: new URL('http://localhost/settings/appearance'),
		params: {},
		data: { me: { role: 'owner' } as { role: string } | null }
	}
}));
vi.mock('$app/state', () => state);
vi.mock('$lib/session', () => ({ logOut: vi.fn() }));
vi.mock('$app/paths', () => ({
	base: '',
	assets: '',
	asset: (file: string) => file,
	resolve: (path: string) => path,
	resolveRoute: (path: string) => path,
	match: async () => null
}));

const { logOut } = await import('$lib/session');
const { default: SettingsNav } = await import('./SettingsNav.svelte');
const { loggingOut } = await import('$lib/log-out.svelte');

afterEach(() => loggingOut.cancel());

it('names its groups and marks the section on screen', async () => {
	state.page.data.me = { role: 'owner' };
	render(SettingsNav);

	await expect.element(view.getByRole('navigation', { name: 'Settings' })).toBeVisible();
	await expect.element(view.getByRole('heading', { name: 'You' })).toBeVisible();
	await expect.element(view.getByRole('heading', { name: 'Server administration' })).toBeVisible();
	await expect
		.element(view.getByRole('link', { name: 'Appearance' }))
		.toHaveAttribute('aria-current', 'page');
	await expect
		.element(view.getByRole('link', { name: 'Audit log' }))
		.not.toHaveAttribute('aria-current');
	await expect
		.element(view.getByRole('link', { name: 'Back to library' }))
		.toHaveAttribute('href', '/albums');
});

it('shows a user no administration group', async () => {
	state.page.data.me = { role: 'user' };
	render(SettingsNav);

	await expect.element(view.getByRole('link', { name: 'Appearance' })).toBeVisible();
	expect(view.getByRole('heading', { name: 'Server administration' }).elements()).toHaveLength(0);
	expect(view.getByRole('link', { name: 'Libraries' }).elements()).toHaveLength(0);
});

it('as the rail keeps every link named', async () => {
	state.page.data.me = { role: 'owner' };
	render(SettingsNav, { rail: true });

	for (const name of ['Back to library', 'Profile', 'Hidden songs', 'Audit log']) {
		await expect.element(view.getByRole('link', { name, exact: true })).toBeVisible();
	}
});

it('Log out at its foot logs the account out and asks first about unsent changes', async () => {
	state.page.data.me = { id: '1', role: 'owner' } as never;
	vi.mocked(logOut).mockReset().mockResolvedValueOnce({ unsent: 3, setAside: 0 });
	render(SettingsNav);
	await view.getByRole('button', { name: 'Log out' }).click();
	expect(logOut).toHaveBeenCalledWith('1', false);
	await vi.waitFor(() => expect(loggingOut.left).toEqual({ unsent: 3, setAside: 0 }));
	// The question is the shell's to draw.
	expect(view.getByRole('dialog').elements()).toHaveLength(0);
});

it('Log out at its foot waits while a log out started anywhere is under way', async () => {
	state.page.data.me = { id: '1', role: 'owner' } as never;
	let finish: (value: null) => void = () => {};
	vi.mocked(logOut)
		.mockReset()
		.mockReturnValueOnce(new Promise((done) => (finish = done)));
	const elsewhere = loggingOut.start('1');
	render(SettingsNav);
	await expect.element(view.getByRole('button', { name: 'Log out' })).toBeDisabled();
	expect(logOut).toHaveBeenCalledTimes(1);
	finish(null);
	await elsewhere;
	await expect.element(view.getByRole('button', { name: 'Log out' })).toBeEnabled();
});
