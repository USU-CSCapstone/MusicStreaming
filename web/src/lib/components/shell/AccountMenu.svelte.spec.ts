import { page as view, userEvent } from 'vitest/browser';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

const state = vi.hoisted(() => ({
	page: {
		route: { id: '/albums' },
		url: new URL('http://localhost/albums'),
		params: {},
		data: { me: { id: '1', displayName: 'Sam', role: 'owner' } }
	}
}));
vi.mock('$app/state', () => state);
vi.mock('$app/paths', () => ({
	base: '',
	assets: '',
	asset: (file: string) => file,
	resolve: (path: string) => path,
	resolveRoute: (path: string) => path,
	match: async () => null
}));
const connectivity = vi.hoisted(() => ({
	workOffline: false,
	setWorkOffline: vi.fn((on: boolean) => void (connectivity.workOffline = on))
}));
vi.mock('$lib/connectivity.svelte', () => ({ connectivity }));
vi.mock('$lib/session', () => ({ logOut: vi.fn() }));

const { logOut } = await import('$lib/session');
const { default: AccountMenu } = await import('./AccountMenu.svelte');

const avatar = () => view.getByRole('button', { name: 'Account: Sam' });

beforeEach(() => {
	vi.clearAllMocks();
	connectivity.workOffline = false;
	vi.mocked(logOut).mockResolvedValue(null);
});

it('opens by click, naming the account and its role', async () => {
	render(AccountMenu);
	await expect.element(avatar()).toHaveAttribute('aria-haspopup', 'menu');
	await avatar().click();
	await expect.element(view.getByRole('menu', { name: 'Account' })).toBeVisible();
	await expect.element(view.getByText('Owner of this server')).toBeVisible();
	await expect
		.element(view.getByRole('menuitem', { name: 'Settings' }))
		.toHaveAttribute('href', '/settings');
});

it('opens by keyboard, moves through its items and closes on Escape', async () => {
	render(AccountMenu);
	await userEvent.tab();
	await expect.element(avatar()).toHaveFocus();
	await userEvent.keyboard('{Enter}');
	await expect.element(view.getByRole('menuitem', { name: 'Settings' })).toHaveFocus();
	await userEvent.keyboard('{ArrowDown}');
	await expect.element(view.getByRole('menuitemcheckbox', { name: 'Work offline' })).toHaveFocus();
	await userEvent.keyboard('{Escape}');
	await expect.element(view.getByRole('menu')).not.toBeInTheDocument();
	await expect.element(avatar()).toHaveFocus();
});

it('Work offline is a checkbox that follows and sets the connectivity choice', async () => {
	connectivity.workOffline = true;
	render(AccountMenu);
	await avatar().click();
	const item = view.getByRole('menuitemcheckbox', { name: 'Work offline' });
	await expect.element(item).toHaveAttribute('aria-checked', 'true');
	await item.click();
	expect(connectivity.setWorkOffline).toHaveBeenCalledWith(false);
	await expect.element(view.getByRole('menu')).not.toBeInTheDocument();
});

it('Settings closes the menu', async () => {
	// The link's own navigation would reload the test's page.
	const stay = (e: Event) => e.preventDefault();
	document.addEventListener('click', stay);
	onTestFinished(() => document.removeEventListener('click', stay));
	render(AccountMenu);
	await avatar().click();
	await view.getByRole('menuitem', { name: 'Settings' }).click();
	await expect.element(view.getByRole('menu')).not.toBeInTheDocument();
});

it('Log out closes the menu and logs the account out when nothing is unsent', async () => {
	render(AccountMenu);
	await avatar().click();
	await view.getByRole('menuitem', { name: 'Log out' }).click();
	await expect.element(view.getByRole('menu')).not.toBeInTheDocument();
	expect(logOut).toHaveBeenCalledTimes(1);
	expect(logOut).toHaveBeenCalledWith('1', false);
	expect(view.getByRole('dialog').elements()).toHaveLength(0);
});

it('Log out with unsent changes asks after the menu has closed, and acts on the answer', async () => {
	vi.mocked(logOut).mockResolvedValueOnce({ unsent: 2, setAside: 1 });
	render(AccountMenu);
	await avatar().click();
	await view.getByRole('menuitem', { name: 'Log out' }).click();
	await expect
		.element(
			view.getByText(
				"2 plays and changes haven't reached the server, 1 of them set aside. Log out anyway?"
			)
		)
		.toBeVisible();
	await expect.element(view.getByRole('menu')).not.toBeInTheDocument();

	// Cancel logs nothing out, and hands focus back to the avatar.
	await view.getByRole('button', { name: 'Cancel' }).click();
	await expect.element(view.getByRole('dialog')).not.toBeInTheDocument();
	expect(logOut).toHaveBeenCalledTimes(1);
	await expect.element(avatar()).toHaveFocus();

	vi.mocked(logOut).mockResolvedValueOnce({ unsent: 2, setAside: 1 });
	await avatar().click();
	await view.getByRole('menuitem', { name: 'Log out' }).click();
	await view.getByRole('button', { name: 'Log out anyway' }).click();
	await vi.waitFor(() => expect(logOut).toHaveBeenLastCalledWith('1', true));
});

it('Log out says it is under way while the first press is still counting', async () => {
	let finish: (value: null) => void = () => {};
	vi.mocked(logOut).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
	render(AccountMenu);
	await avatar().click();
	await view.getByRole('menuitem', { name: 'Log out' }).click();
	await avatar().click();
	const item = view.getByRole('menuitem', { name: 'Log out' });
	await expect.element(item).toHaveAttribute('aria-disabled', 'true');
	await expect.element(item).toHaveAccessibleDescription('Logging out…');
	finish(null);
	await expect.element(item).not.toHaveAttribute('aria-disabled');
});
