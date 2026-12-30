import { page as view } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../app.css';

const state = vi.hoisted(() => ({
	page: {
		route: { id: '/' as string | null },
		url: new URL('http://localhost/'),
		params: {} as Record<string, string>,
		data: { me: { id: '1', username: 'sam', displayName: 'Sam', role: 'owner' } as unknown }
	}
}));
vi.mock('$app/state', () => state);
vi.mock('$app/paths', () => ({
	base: '',
	assets: '',
	asset: (file: string) => file,
	resolve: (path: string, params?: { id: string }) => path.replace('[id]', params?.id ?? ''),
	resolveRoute: (path: string) => path,
	match: async () => null
}));

const { default: TabBar } = await import('./TabBar.svelte');

const tabs = () => view.getByRole('navigation', { name: 'Tabs' });

describe('the tabs', () => {
	it('are Home, Search, Library and the account, each opening its page', async () => {
		render(TabBar);
		const links = tabs().getByRole('link');
		await expect.element(links.nth(3)).toBeVisible();
		const found = links
			.elements()
			.map((el) => [
				el.getAttribute('aria-label') ?? el.textContent?.trim(),
				el.getAttribute('href')
			]);
		expect(found).toEqual([
			['Home', '/'],
			['Search', '/search'],
			['Library', '/library'],
			['Account: Sam', '/me']
		]);
	});

	it.each([
		['/', 'Home'],
		['/search', 'Search'],
		['/library', 'Library'],
		['/albums', 'Library'],
		['/albums/[id]', 'Library'],
		['/tags/[id]', 'Library'],
		['/me', 'Account: Sam'],
		['/settings/profile', 'Account: Sam']
	])('show %s as the current tab, and only it', async (route, current) => {
		state.page.route.id = route;
		render(TabBar);
		await expect
			.element(tabs().getByRole('link', { name: current }))
			.toHaveAttribute('aria-current', 'page');
		expect(
			tabs()
				.getByRole('link')
				.elements()
				.filter((el) => el.hasAttribute('aria-current'))
		).toHaveLength(1);
	});

	it.each([
		['/', 'Home', 'Search'],
		['/me', 'Account: Sam', 'Home']
	])(
		'on %s, mark %s in the accent, bolder, and the avatar with a ring',
		async (route, current, resting) => {
			state.page.route.id = route;
			render(TabBar);
			const style = (name: string) =>
				getComputedStyle(tabs().getByRole('link', { name }).element());
			const avatar = getComputedStyle(
				tabs().getByRole('link', { name: 'Account: Sam' }).element().querySelector('.avatar')!
			);
			const accent = document.body.appendChild(document.createElement('span'));
			accent.style.color = 'var(--accent)';
			expect(style(current).color).toBe(getComputedStyle(accent).color);
			expect(style(resting).color).not.toBe(getComputedStyle(accent).color);
			accent.remove();
			expect(style(current).fontWeight).not.toBe(style(resting).fontWeight);
			expect(avatar.outlineStyle).toBe(current === 'Account: Sam' ? 'solid' : 'none');
		}
	);

	it('keep a search to the album it is started from', async () => {
		state.page.route.id = '/albums/[id]';
		state.page.params = { id: '7' };
		render(TabBar);
		await expect
			.element(tabs().getByRole('link', { name: 'Search' }))
			.toHaveAttribute('href', '/search?from=album%3A7');
	});

	it('have no account tab where there is no one signed in', async () => {
		state.page.route.id = '/';
		state.page.params = {};
		state.page.data.me = null;
		render(TabBar);
		await expect.element(tabs().getByRole('link', { name: 'Library' })).toBeVisible();
		expect(tabs().getByRole('link').elements()).toHaveLength(3);
	});
});
