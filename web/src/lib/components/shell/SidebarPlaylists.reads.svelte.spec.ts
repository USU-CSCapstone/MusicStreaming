// What reading the list tracks, with the real read path: a read made on the device or at the
// server looks at connectivity and the catalog before its first answer, and a list that has
// loaded must not be read again for it.

import { page as view } from 'vitest/browser';
import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Kind } from '$lib/catalog/kinds';

vi.mock('$lib/catalog/client.svelte', async () => {
	const { Changes } = await import('$lib/catalog/changes');
	const { SvelteMap } = await import('svelte/reactivity');
	const changes = new Changes();
	// What the catalog's owner last said: any change of it is a state message.
	const owner = new SvelteMap<string, number>([['version', 0]]);
	return {
		catalog: {
			outdated: false,
			onChanged: () => () => {},
			onDevice: () => owner.get('version') === undefined,
			waitForDevice: async () => false,
			get changes() {
				return changes.count;
			},
			changedSince: (count: number, library: string, kinds: readonly Kind[]) =>
				changes.since(count, library, kinds),
			say: () => owner.set('version', (owner.get('version') ?? 0) + 1)
		}
	};
});
vi.mock('$app/state', () => ({
	page: { route: { id: '/albums' }, url: new URL('http://localhost/albums'), params: {}, data: {} }
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/paths', () => ({
	base: '',
	assets: '',
	asset: (file: string) => file,
	resolve: (path: string) => path,
	resolveRoute: (path: string) => path,
	match: async () => null
}));

const { connectivity } = await import('$lib/connectivity.svelte');
const { catalog } = (await import('$lib/catalog/client.svelte')) as unknown as {
	catalog: { say: () => void };
};
const { default: SidebarPlaylists } = await import('./SidebarPlaylists.svelte');

const page = {
	items: [
		{ id: 'a', libraryId: '1', kind: 'saved', title: 'Road Trip', trackCount: 2, image: null }
	],
	nextCursor: null,
	total: 1
};

afterEach(() => {
	connectivity.reach();
	vi.unstubAllGlobals();
});

it('a list that has loaded is not read again when connectivity or the catalog changes', async () => {
	const server = vi.fn(async () => Response.json(page));
	vi.stubGlobal('fetch', server);
	render(SidebarPlaylists, { library: '1' });
	await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();
	expect(server).toHaveBeenCalledTimes(1);

	connectivity.lose();
	catalog.say();
	connectivity.reach();
	catalog.say();
	await new Promise((resolve) => setTimeout(resolve, 200));

	expect(server).toHaveBeenCalledTimes(1);
	await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();
});

it('a list that could not be read is read again once the server can be reached', async () => {
	const server = vi
		.fn()
		.mockRejectedValueOnce(new TypeError('unreachable'))
		.mockImplementation(async () => Response.json(page));
	vi.stubGlobal('fetch', server);
	render(SidebarPlaylists, { library: '1' });
	await expect.element(view.getByText('Unavailable offline')).toBeVisible();
	expect(connectivity.state).toBe('unreachable');

	connectivity.reach();

	await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();
	expect(server).toHaveBeenCalledTimes(2);
});
