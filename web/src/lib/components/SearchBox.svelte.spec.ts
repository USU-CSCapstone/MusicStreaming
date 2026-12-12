import { page as view, userEvent } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRawSnippet } from 'svelte';
import { render } from 'vitest-browser-svelte';

const at = vi.hoisted(() => ({
	url: new URL('http://localhost/search'),
	route: '/search',
	params: {} as Record<string, string>,
	navigatingTo: null as string | null
}));
vi.mock('$app/state', () => ({
	page: {
		data: { library: { id: '1' } },
		get url() {
			return at.url;
		},
		get route() {
			return { id: at.route };
		},
		get params() {
			return at.params;
		}
	},
	navigating: {
		get to() {
			return at.navigatingTo ? { route: { id: at.navigatingTo } } : null;
		}
	}
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/api/client', async (original) => ({
	...(await original<object>()),
	listRecentSearches: vi.fn()
}));
vi.mock('$lib/search/settler', () => ({
	settler: { settle: vi.fn(), shown: vi.fn(), leave: vi.fn() },
	searchesApplied: () => Promise.resolve(),
	changeSearches: vi.fn(() => true)
}));

const { goto } = await import('$app/navigation');
const { listRecentSearches } = await import('$lib/api/client');
const { default: SearchBox } = await import('./SearchBox.svelte');
const { default: Panel } = await import('./Panel.svelte');

const items = (...queries: string[]) => ({
	items: queries.map((query, i) => ({ id: String(i + 1), query }))
});

beforeEach(() => {
	at.url = new URL('http://localhost/search');
	at.route = '/search';
	at.params = {};
	at.navigatingTo = null;
	vi.mocked(goto).mockClear();
	vi.mocked(listRecentSearches).mockResolvedValue(items('alpha', 'beta') as never);
});

async function open() {
	render(SearchBox, {});
	const box = view.getByRole('searchbox', { name: 'Search the library' });
	await box.click();
	await expect.element(view.getByRole('region', { name: 'Recent searches' })).toBeVisible();
	return box;
}

const row = (query: string) => view.getByRole('button', { name: query, exact: true });

it('moves between the box and the recent searches with the arrow keys', async () => {
	const box = await open();
	await userEvent.keyboard('{ArrowDown}');
	await expect.element(row('alpha')).toHaveFocus();
	await userEvent.keyboard('{ArrowDown}');
	await expect.element(row('beta')).toHaveFocus();
	await userEvent.keyboard('{ArrowDown}');
	await expect.element(row('beta')).toHaveFocus();
	await userEvent.keyboard('{ArrowUp}');
	await expect.element(row('alpha')).toHaveFocus();
	await userEvent.keyboard('{ArrowUp}');
	await expect.element(box).toHaveFocus();
});

const activations = [
	['click', async (el: ReturnType<typeof row>) => el.click()],
	['Enter', async () => userEvent.keyboard('{Enter}')],
	['Space', async () => userEvent.keyboard(' ')]
] as const;

for (const [how, activate] of activations) {
	it(`returns focus to the box after picking a search by ${how}`, async () => {
		const box = await open();
		await userEvent.keyboard('{ArrowDown}');
		await activate(row('alpha'));
		await expect.element(box).toHaveFocus();
		await expect.element(box).toHaveValue('alpha');
	});

	it(`returns focus to the box after removing a search by ${how}`, async () => {
		const box = await open();
		const remove = view.getByRole('button', { name: 'Remove “alpha” from recent searches' });
		await userEvent.keyboard('{ArrowDown}');
		await userEvent.tab();
		await expect.element(remove).toHaveFocus();
		await activate(remove);
		await expect.element(box).toHaveFocus();
		await expect.element(row('alpha')).not.toBeInTheDocument();
	});

	it(`returns focus to the box after Clear all by ${how}`, async () => {
		const box = await open();
		const clear = view.getByRole('button', { name: 'Clear all' });
		await userEvent.keyboard('{ArrowDown}');
		await userEvent.tab({ shift: true });
		await expect.element(clear).toHaveFocus();
		await activate(clear);
		await expect.element(box).toHaveFocus();
		await expect
			.element(view.getByRole('region', { name: 'Recent searches' }))
			.not.toBeInTheDocument();
	});
}

it('offers nothing, and draws no frame, when there are no recent searches', async () => {
	vi.mocked(listRecentSearches).mockResolvedValue(items() as never);
	render(SearchBox, {});
	await view.getByRole('searchbox', { name: 'Search the library' }).click();
	await expect
		.element(view.getByRole('region', { name: 'Recent searches' }))
		.not.toBeInTheDocument();
	await expect.poll(() => document.querySelector('.offer') as HTMLElement | null).not.toBeNull();
	await expect.poll(() => getComputedStyle(document.querySelector('.offer')!).display).toBe('none');
});

it('emptied, stays on the search page, keeping the container offered, and offers the recent searches', async () => {
	at.url = new URL('http://localhost/search?q=foo&from=album%3A31&within=album%3A31');
	render(SearchBox, {});
	const box = view.getByRole('searchbox', { name: 'Search the library' });
	await box.fill('');
	expect(goto).toHaveBeenLastCalledWith('/search?from=album%3A31', {
		replaceState: true,
		keepFocus: true,
		noScroll: true
	});
	await expect.element(box).toHaveFocus();
	await expect.element(row('alpha')).toBeVisible();
});

describe('on another page, as the top bar’s', () => {
	beforeEach(() => {
		at.url = new URL('http://localhost/albums/31?q=not-a-search');
		at.route = '/albums/[id]';
		at.params = { id: '31' };
	});

	it('holds no query, and typing goes to search as a new entry, offering to keep to the page’s album', async () => {
		render(SearchBox, {});
		const box = view.getByRole('searchbox', { name: 'Search the library' });
		await expect.element(box).toHaveValue('');
		await box.fill('sig');
		expect(goto).toHaveBeenLastCalledWith('/search?q=sig&from=album%3A31', {
			replaceState: false,
			keepFocus: true,
			noScroll: true
		});
	});

	it('let go with Escape while empty stays on the page', async () => {
		render(SearchBox, {});
		const box = view.getByRole('searchbox', { name: 'Search the library' });
		await box.click();
		await userEvent.keyboard('{Escape}');
		await expect.element(box).not.toHaveFocus();
		expect(goto).not.toHaveBeenCalled();
	});

	it('uses Escape for itself, so an open panel stays open', async () => {
		const onclose = vi.fn();
		render(Panel, {
			title: 'Queue',
			onclose,
			children: createRawSnippet(() => ({ render: () => '<p>Body</p>' }))
		});
		render(SearchBox, {});
		const box = view.getByRole('searchbox', { name: 'Search the library' });
		await box.fill('abc');
		await userEvent.keyboard('{Escape}');
		await expect.element(box).toHaveValue('');
		await userEvent.keyboard('{Escape}');
		await expect.element(box).not.toHaveFocus();
		expect(onclose).not.toHaveBeenCalled();
	});

	it('emptied while the first navigation to search loads, asks for the empty search instead', async () => {
		render(SearchBox, {});
		const box = view.getByRole('searchbox', { name: 'Search the library' });
		await box.fill('x');
		at.navigatingTo = '/search';
		vi.mocked(goto).mockClear();
		await box.fill('');
		expect(goto).toHaveBeenLastCalledWith('/search?from=album%3A31', {
			replaceState: false,
			keepFocus: true,
			noScroll: true
		});
	});

	it('emptied with no navigation pending stays on the page', async () => {
		render(SearchBox, {});
		const box = view.getByRole('searchbox', { name: 'Search the library' });
		await box.fill('x');
		vi.mocked(goto).mockClear();
		await box.fill('');
		expect(goto).not.toHaveBeenCalled();
	});
});
