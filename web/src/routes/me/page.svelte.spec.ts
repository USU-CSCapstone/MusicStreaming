import { page as view } from 'vitest/browser';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Playlist } from '$lib/api/types';

vi.mock('$app/state', () => ({
	page: {
		route: { id: '/me' },
		url: new URL('http://localhost/me'),
		params: {},
		data: {
			me: { id: '1', username: 'sam', displayName: 'Sam', role: 'owner' },
			library: { id: '1' },
			tagTypes: []
		}
	}
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
const making = vi.hoisted(() => ({ libraries: [] as string[], held: Promise.resolve() }));
vi.mock('$lib/adding.svelte', async (actual) => ({
	...(await actual<typeof import('$lib/adding.svelte')>()),
	newPlaylist: async (library: string) => {
		making.libraries.push(library);
		await making.held;
		return { id: 'new', open: false };
	}
}));
vi.mock('$app/paths', () => ({
	base: '',
	assets: '',
	asset: (file: string) => file,
	resolve: (path: string) => path,
	resolveRoute: (path: string) => path,
	match: async () => null
}));

const PER_PAGE = 20;
const reads = vi.hoisted(() => ({ total: 0, calls: 0 }));
vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	listPlaylists: async (_f: unknown, _lib: string, query?: { cursor?: string }) => {
		reads.calls++;
		// As long as a network takes, which is what lets the end go out of view between pages.
		await new Promise((r) => setTimeout(r, 40));
		const start = Number(query?.cursor ?? 0);
		const items = Array.from({ length: Math.min(PER_PAGE, reads.total - start) }, (_, i) => ({
			id: `p${start + i}`,
			libraryId: '1',
			kind: 'saved',
			title: `Playlist ${start + i}`,
			trackCount: 1,
			image: null
		})) as Playlist[];
		const next = start + PER_PAGE;
		return { items, nextCursor: next < reads.total ? String(next) : null, total: reads.total };
	}
}));

const { default: Page } = await import('./+page.svelte');
const { shell } = await import('$lib/shell.svelte');

beforeEach(() => {
	making.libraries.length = 0;
	making.held = Promise.resolve();
	reads.total = 3;
	reads.calls = 0;
	shell.setPlaylistsOpen(true);
});

it('shows who it is, a way to Settings, and the playlists', async () => {
	render(Page);
	await expect.element(view.getByRole('heading', { name: 'Sam', level: 1 })).toBeVisible();
	await expect
		.element(view.getByRole('link', { name: 'Settings' }))
		.toHaveAttribute('href', '/settings');
	await expect.element(view.getByRole('button', { name: 'New playlist' })).toBeVisible();
	await expect.element(view.getByRole('link', { name: 'Playlist 2' })).toBeVisible();
});

it('lists the playlists whatever the sidebar’s list is doing', async () => {
	shell.setPlaylistsOpen(false);
	render(Page);
	await expect.element(view.getByRole('link', { name: 'Playlist 0' })).toBeVisible();
	expect(view.getByRole('button', { name: /playlists$/ }).elements()).toHaveLength(0);
});

it('makes a new playlist in the library with no dialog', async () => {
	render(Page);
	await view.getByRole('button', { name: 'New playlist' }).click();
	await vi.waitFor(() => expect(making.libraries).toEqual(['1']));
	expect(view.getByRole('dialog').elements()).toHaveLength(0);
});

it('makes one new playlist at a time', async () => {
	let release!: () => void;
	making.held = new Promise<void>((resolve) => (release = resolve));
	render(Page);
	const button = view.getByRole('button', { name: 'New playlist' });
	await button.click();
	await expect.element(button).toBeDisabled();
	release();
	await expect.element(button).toBeEnabled();
});

it('reads more playlists as the page scrolls to them, not all at once', async () => {
	reads.total = PER_PAGE * 40;
	// What `<main>` is: a box of the window's height that scrolls the page.
	const main = document.createElement('main');
	main.style.cssText = 'height: 400px; overflow-y: auto';
	document.body.append(main);
	render(Page, { target: main });

	await expect.element(view.getByRole('link', { name: 'Playlist 0' })).toBeVisible();
	main.scrollTop = main.scrollHeight;
	await expect.poll(() => reads.calls).toBeGreaterThan(1);
	// Nothing else is asking: wait out any further reads before counting.
	await new Promise((r) => setTimeout(r, 500));
	expect(reads.calls).toBeLessThan(10);
	main.remove();
});
