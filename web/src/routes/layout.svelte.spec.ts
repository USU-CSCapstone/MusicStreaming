import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createRawSnippet } from 'svelte';
import { render } from 'vitest-browser-svelte';

const route = vi.hoisted(() => ({ id: '/login' as string | null }));
const catalog = vi.hoisted(() => ({
	signOut: vi.fn(),
	connect: vi.fn(),
	disconnect: vi.fn(),
	setWorkingOffline: vi.fn(),
	setBudget: vi.fn(),
	prepareIndex: vi.fn()
}));
const queue = vi.hoisted(() => ({
	connect: vi.fn(),
	disconnect: vi.fn(),
	setWorkingOffline: vi.fn()
}));
vi.mock('$lib/catalog/client.svelte', () => ({ catalog }));
// The real connection would reach for a server that is not there, and its own timers and failures
// would move the connectivity state under a test that runs the clock by hand. A test hears a
// message through `hear`.
const listeners = vi.hoisted(() => new Set<(message: { type: string }) => void>());
const hear = (message: { type: string }) => listeners.forEach((listener) => listener(message));
vi.mock('$lib/realtime.svelte', async (original) => ({
	...(await original<typeof import('$lib/realtime.svelte')>()),
	realtime: {
		start: vi.fn(),
		stop: vi.fn(),
		on: vi.fn((listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		})
	}
}));
const navigation = vi.hoisted(() => ({
	invalidateAll: vi.fn(async () => {}),
	goto: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	pushState: vi.fn()
}));
vi.mock('$app/navigation', () => navigation);
// The account and its libraries as the server now gives them.
const server = vi.hoisted(() => ({
	me: { id: '1', role: 'user' },
	libraries: [{ id: '7' }] as { id: string }[],
	getMe: vi.fn(async () => server.me),
	listLibraries: vi.fn(async () => ({ items: server.libraries }))
}));
vi.mock('$lib/api/client', async (original) => ({
	...(await original<typeof import('$lib/api/client')>()),
	getMe: server.getMe,
	listLibraries: server.listLibraries
}));
const player = vi.hoisted(() => ({ libraryId: '', stopStreaming: vi.fn() }));
const stale = vi.hoisted(() => ({
	reloadWhenStale: vi.fn<(account: () => string | undefined, claimed: boolean) => () => void>(
		() => () => {}
	)
}));
vi.mock('$lib/stale-account', async (original) => ({
	...(await original<typeof import('$lib/stale-account')>()),
	...stale
}));
vi.mock('$lib/queue/client.svelte', () => ({ queue }));
vi.mock('$lib/player.svelte', () => ({ player }));
const told = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('$lib/image-cache', async (original) => ({
	...(await original<typeof import('$lib/image-cache')>()),
	tellServiceWorker: told
}));
vi.mock('$app/state', () => ({
	navigating: { to: null },
	page: {
		route,
		url: new URL('http://localhost/'),
		state: {},
		data: { me: null, library: null, tagTypes: [] }
	}
}));

import { connectivity } from '$lib/connectivity.svelte';
import { deviceBudget } from '$lib/downloads/device-budget.svelte';
import { playback } from '$lib/playback.svelte';
import { sender } from '$lib/sync/sender';
import Layout from './+layout.svelte';

const children = createRawSnippet(() => ({ render: () => '<p>page</p>' }));

describe('the app layout', () => {
	it('has a page of an account reload once the device is another’s, reading the account as it is then', async () => {
		route.id = '/login';
		stale.reloadWhenStale.mockClear();
		const view = await render(Layout, {
			data: { me: { id: '1' }, library: null, libraries: [], tagTypes: [], claimed: true },
			children
		} as never);
		expect(stale.reloadWhenStale).toHaveBeenCalledOnce();
		const [account, claimed] = stale.reloadWhenStale.mock.calls[0];
		expect(claimed).toBe(true);
		expect(account()).toBe('1');
		await view.rerender({
			data: { me: { id: '2' }, library: null, libraries: [], tagTypes: [], claimed: true },
			children
		} as never);
		expect(account()).toBe('2');
		expect(stale.reloadWhenStale).toHaveBeenCalledOnce();
	});

	it('leaves the catalog’s election, and keeps its files, where nobody is signed in', async () => {
		route.id = '/login';
		await render(Layout, {
			data: { me: null, library: null, libraries: [], tagTypes: [] },
			children
		} as never);

		expect(catalog.disconnect).toHaveBeenCalled();
		expect(catalog.signOut).not.toHaveBeenCalled();
		expect(catalog.connect).not.toHaveBeenCalled();
	});

	it('keeps and connects nothing of a session on a device it could not claim, and still takes its changes to send', async () => {
		route.id = '/';
		catalog.connect.mockClear();
		queue.connect.mockClear();
		told.mockClear();
		await render(Layout, {
			data: {
				me: { id: '975' },
				library: { id: '7' },
				libraries: ['7'],
				tagTypes: [],
				claimed: false
			},
			children
		} as never);
		await new Promise((resolve) => setTimeout(resolve, 50));

		expect(catalog.connect).not.toHaveBeenCalled();
		expect(queue.connect).not.toHaveBeenCalled();
		expect(told).not.toHaveBeenCalled();
		// A change is taken to send, from memory: no log of the account is opened on the device.
		expect(sender.enqueue('play', { playId: 'p' } as never, { now: false })?.key).toBeTruthy();
		// Once the change is written, it is in no database.
		await sender.idle();
		expect(await sender.pending()).toBe(1);
		const logs = (await indexedDB.databases()).map((db) => db.name);
		expect(logs).not.toContain('jewelcase-outbox-975');
	});

	it('keeps the changes of a session on a device claimed for it in the device’s log', async () => {
		route.id = '/';
		await render(Layout, {
			data: {
				me: { id: '976' },
				library: { id: '7' },
				libraries: ['7'],
				tagTypes: [],
				claimed: true
			},
			children
		} as never);
		onTestFinished(() => void indexedDB.deleteDatabase('jewelcase-outbox-976'));

		expect(sender.enqueue('play', { playId: 'p' } as never, { now: false })?.key).toBeTruthy();
		await vi.waitFor(async () =>
			expect((await indexedDB.databases()).map((db) => db.name)).toContain('jewelcase-outbox-976')
		);
	});

	it('builds no search index on a device it could not claim, offline', async () => {
		route.id = '/';
		catalog.prepareIndex.mockClear();
		connectivity.setWorkOffline(true);
		onTestFinished(() => {
			connectivity.setWorkOffline(false);
			player.stopStreaming.mockClear();
		});
		await render(Layout, {
			data: {
				me: { id: '1' },
				library: { id: '7' },
				libraries: ['7'],
				tagTypes: [],
				claimed: false
			},
			children
		} as never);
		await new Promise((resolve) => setTimeout(resolve, 50));

		expect(catalog.prepareIndex).not.toHaveBeenCalled();
	});

	it.each(['/invite', '/reset'])(
		'shows %s on its own, without the sidebar or player',
		async (id) => {
			route.id = id;
			const { container } = await render(Layout, {
				data: { me: null, library: null, tagTypes: [] },
				children
			} as never);

			expect(container.textContent).toContain('page');
			expect(container.querySelector('.app')).toBeNull();
		}
	);

	it('tells both workers when Work offline is turned on and off', async () => {
		route.id = '/login';
		await render(Layout, {
			data: { me: null, library: null, libraries: [], tagTypes: [] },
			children
		} as never);
		await vi.waitFor(() => expect(queue.setWorkingOffline).toHaveBeenLastCalledWith(false));

		expect(player.stopStreaming).not.toHaveBeenCalled();
		connectivity.setWorkOffline(true);
		await vi.waitFor(() => expect(queue.setWorkingOffline).toHaveBeenLastCalledWith(true));
		expect(player.stopStreaming).toHaveBeenCalled();
		expect(catalog.setWorkingOffline).toHaveBeenLastCalledWith(true);

		connectivity.setWorkOffline(false);
		await vi.waitFor(() => expect(catalog.setWorkingOffline).toHaveBeenLastCalledWith(false));
		expect(queue.setWorkingOffline).toHaveBeenLastCalledWith(false);
	});

	it('tells the catalog’s worker the budget for the downloads as it changes', async () => {
		route.id = '/login';
		await render(Layout, {
			data: { me: null, library: null, libraries: [], tagTypes: [] },
			children
		} as never);
		await vi.waitFor(() => expect(catalog.setBudget).toHaveBeenLastCalledWith(null));

		deviceBudget.set(1_000_000);
		onTestFinished(() => deviceBudget.set(null));
		await vi.waitFor(() => expect(catalog.setBudget).toHaveBeenLastCalledWith(1_000_000));
	});

	it('keeps the workers running when Work offline is turned on and off, though connecting reads it', async () => {
		route.id = '/';
		// As the queue's own `connect` does, to tell a new worker at once.
		queue.connect.mockImplementation(() => void connectivity.workOffline);
		try {
			await render(Layout, {
				data: {
					me: { id: '1' },
					library: { id: '7' },
					libraries: ['7'],
					tagTypes: [],
					claimed: true
				},
				children
			} as never);
			await vi.waitFor(() => expect(catalog.connect).toHaveBeenCalled());
			catalog.connect.mockClear();
			catalog.disconnect.mockClear();
			queue.connect.mockClear();
			queue.disconnect.mockClear();

			connectivity.setWorkOffline(true);
			await vi.waitFor(() => expect(catalog.setWorkingOffline).toHaveBeenLastCalledWith(true));
			connectivity.setWorkOffline(false);
			await vi.waitFor(() => expect(catalog.setWorkingOffline).toHaveBeenLastCalledWith(false));
			await new Promise((resolve) => setTimeout(resolve, 50));
			expect(catalog.disconnect).not.toHaveBeenCalled();
			expect(catalog.connect).not.toHaveBeenCalled();
			expect(queue.disconnect).not.toHaveBeenCalled();
			expect(queue.connect).not.toHaveBeenCalled();
		} finally {
			queue.connect.mockReset();
			connectivity.setWorkOffline(false);
			catalog.prepareIndex.mockClear();
		}
	});

	it('keeps the catalog connected when the load runs again for the same account', async () => {
		route.id = '/';
		const shown = await render(Layout, {
			data: {
				me: { id: '1' },
				library: { id: '7' },
				libraries: ['7'],
				tagTypes: [],
				claimed: true
			},
			children
		} as never);
		await vi.waitFor(() => expect(catalog.connect).toHaveBeenCalled());
		catalog.connect.mockClear();
		catalog.disconnect.mockClear();

		// As `invalidateAll` does: the same account, read again.
		await shown.rerender({
			data: { me: { id: '1' }, library: { id: '7' }, libraries: ['7'], tagTypes: [], claimed: true }
		} as never);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(catalog.disconnect).not.toHaveBeenCalled();
		expect(catalog.connect).not.toHaveBeenCalled();
	});

	it('keeps the realtime connection when the load runs again for the same account', async () => {
		route.id = '/';
		const { realtime } = await import('$lib/realtime.svelte');
		const shown = await render(Layout, {
			data: {
				me: { id: '1' },
				library: { id: '7' },
				libraries: ['7'],
				tagTypes: [],
				claimed: true
			},
			children
		} as never);
		await vi.waitFor(() => expect(realtime.start).toHaveBeenCalled());
		vi.mocked(realtime.start).mockClear();
		vi.mocked(realtime.stop).mockClear();

		// As `invalidateAll` does, which a connection saying hello may run: a new connection each
		// time would say hello again.
		await shown.rerender({
			data: { me: { id: '1' }, library: { id: '7' }, libraries: ['7'], tagTypes: [], claimed: true }
		} as never);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(realtime.stop).not.toHaveBeenCalled();
		expect(realtime.start).not.toHaveBeenCalled();
	});

	it('shows the playback kept for the account without starting its workers over', async () => {
		route.id = '/';
		localStorage.setItem(
			'jewelcase-playback:1',
			JSON.stringify({
				deviceId: '7',
				devices: [{ id: '7', name: 'Desk', type: 'desktop', connected: true }],
				player: { status: 'paused', activeDeviceId: '7', itemId: null, positionMs: 0 }
			})
		);
		catalog.connect.mockClear();
		const errors = vi.spyOn(console, 'error');
		try {
			await render(Layout, {
				data: {
					me: { id: '1' },
					library: { id: '7' },
					libraries: ['7'],
					tagTypes: [],
					claimed: true
				},
				children
			} as never);
			await vi.waitFor(() => expect(playback.devices).toHaveLength(1));
			// The state it shows changing, as realtime changes it, is no change of account.
			playback.state = { ...playback.state!, status: 'playing' };
			await new Promise((resolve) => setTimeout(resolve, 50));
			expect(catalog.connect).toHaveBeenCalledOnce();
			expect(errors).not.toHaveBeenCalled();
		} finally {
			localStorage.removeItem('jewelcase-playback:1');
			errors.mockRestore();
		}
	});

	it('has the search index of the library on screen built once the app is offline, and not before', async () => {
		route.id = '/';
		await render(Layout, {
			data: {
				me: { id: '1' },
				library: { id: '7' },
				libraries: ['7'],
				tagTypes: [],
				claimed: true
			},
			children
		} as never);
		await vi.waitFor(() => expect(catalog.connect).toHaveBeenCalled());
		expect(catalog.prepareIndex).not.toHaveBeenCalled();

		connectivity.setWorkOffline(true);
		await vi.waitFor(() => expect(catalog.prepareIndex).toHaveBeenCalledWith('7'));
		connectivity.setWorkOffline(false);
	});

	it('has it built only once a lost connection stays lost, not for a moment’s drop such as a server restart', async () => {
		route.id = '/';
		await render(Layout, {
			data: {
				me: { id: '1' },
				library: { id: '7' },
				libraries: ['7'],
				tagTypes: [],
				claimed: true
			},
			children
		} as never);
		catalog.prepareIndex.mockClear();
		vi.useFakeTimers();
		try {
			connectivity.lose();
			await vi.advanceTimersByTimeAsync(10_000);
			connectivity.reach();
			await vi.advanceTimersByTimeAsync(30_000);
			expect(catalog.prepareIndex).not.toHaveBeenCalled();

			connectivity.lose();
			await vi.advanceTimersByTimeAsync(29_000);
			expect(catalog.prepareIndex).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1_000);
			expect(catalog.prepareIndex).toHaveBeenCalledWith('7');
		} finally {
			vi.useRealTimers();
			connectivity.reach();
		}
	});

	it('has it built at once when the browser loses its network, though the connection was already lost', async () => {
		route.id = '/';
		await render(Layout, {
			data: {
				me: { id: '1' },
				library: { id: '7' },
				libraries: ['7'],
				tagTypes: [],
				claimed: true
			},
			children
		} as never);
		catalog.prepareIndex.mockClear();
		const network = vi.spyOn(navigator, 'onLine', 'get');
		vi.useFakeTimers();
		try {
			connectivity.lose();
			await vi.advanceTimersByTimeAsync(10_000);
			network.mockReturnValue(false);
			window.dispatchEvent(new Event('offline'));
			await vi.advanceTimersByTimeAsync(0);
			expect(catalog.prepareIndex).toHaveBeenCalledWith('7');
		} finally {
			vi.useRealTimers();
			network.mockRestore();
			window.dispatchEvent(new Event('online'));
			connectivity.reach();
		}
	});

	it('runs the root load again once when the account’s access changes', async () => {
		route.id = '/';
		await render(Layout, {
			data: {
				me: { id: '1' },
				library: { id: '7' },
				libraries: ['7'],
				tagTypes: [],
				claimed: true
			},
			children
		} as never);
		await vi.waitFor(() => expect(catalog.connect).toHaveBeenCalled());
		navigation.invalidateAll.mockClear();

		hear({ type: 'accessChanged' });
		hear({ type: 'devices' });
		expect(navigation.invalidateAll).toHaveBeenCalledOnce();
	});

	it('keeps the page as loaded at a connection that finds the account and its library as they were', async () => {
		route.id = '/';
		await render(Layout, {
			data: {
				me: { id: '1', role: 'user' },
				library: { id: '7' },
				libraries: ['7'],
				tagTypes: [],
				claimed: true
			},
			children
		} as never);
		await vi.waitFor(() => expect(catalog.connect).toHaveBeenCalled());
		navigation.invalidateAll.mockClear();
		server.getMe.mockClear();

		// The first, and a later one, as after the phone wakes or the server restarts: running the
		// load again would build every list the page made from it over, from its first page.
		hear({ type: 'hello' });
		hear({ type: 'hello' });
		await vi.waitFor(() => expect(server.getMe).toHaveBeenCalledTimes(2));
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(navigation.invalidateAll).not.toHaveBeenCalled();
	});

	it('runs the root load again at a connection that finds the role or the library changed', async () => {
		route.id = '/';
		await render(Layout, {
			data: {
				me: { id: '1', role: 'user' },
				library: { id: '7' },
				libraries: ['7'],
				tagTypes: [],
				claimed: true
			},
			children
		} as never);
		await vi.waitFor(() => expect(catalog.connect).toHaveBeenCalled());
		navigation.invalidateAll.mockClear();
		try {
			server.me = { id: '1', role: 'admin' };
			hear({ type: 'hello' });
			await vi.waitFor(() => expect(navigation.invalidateAll).toHaveBeenCalledOnce());

			server.me = { id: '1', role: 'user' };
			server.libraries = [];
			hear({ type: 'hello' });
			await vi.waitFor(() => expect(navigation.invalidateAll).toHaveBeenCalledTimes(2));
		} finally {
			server.me = { id: '1', role: 'user' };
			server.libraries = [{ id: '7' }];
		}
	});

	it('tells the service worker the libraries listed at load, at every load, and when a connection finds them changed', async () => {
		route.id = '/';
		const data = {
			me: { id: '1', role: 'user' },
			library: { id: '7' },
			tagTypes: [],
			claimed: true
		};
		const view = await render(Layout, { data: { ...data, libraries: ['7'] }, children } as never);
		await vi.waitFor(() => expect(told).toHaveBeenLastCalledWith('1', ['7']));

		// As hearing `accessChanged` runs the load again.
		await view.rerender({ data: { ...data, libraries: ['7', '8'] } } as never);
		await vi.waitFor(() => expect(told).toHaveBeenLastCalledWith('1', ['7', '8']));

		told.mockClear();
		navigation.invalidateAll.mockClear();
		hear({ type: 'hello' });
		await vi.waitFor(() => expect(server.listLibraries).toHaveBeenCalled());
		await vi.waitFor(() => expect(told).toHaveBeenLastCalledWith('1', ['7']));
		expect(navigation.invalidateAll).not.toHaveBeenCalled();
	});
});
