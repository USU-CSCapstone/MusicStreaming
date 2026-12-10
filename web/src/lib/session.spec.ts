import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => [] as string[]);

vi.mock('$lib/realtime.svelte', () => ({ realtime: { stop: () => calls.push('stop') } }));
vi.mock('$lib/catalog/client.svelte', () => ({
	catalog: { signOut: async () => void calls.push('wipe') }
}));
const stale = vi.hoisted(() => ({ reloadIfStale: vi.fn(() => false) }));
vi.mock('$lib/stale-account', () => stale);
vi.mock('$lib/last-known', () => ({
	setLogoutPending: (on: boolean) => calls.push(`marker ${on}`)
}));
// The server is never heard from, so the page stays where it is for the test to look at.
vi.mock('$lib/logout', () => ({
	finishLogout: () => {
		calls.push('told');
		return new Promise(() => {});
	}
}));

const { logOut } = await import('./session');
const { sender } = await import('$lib/sync/sender');
const { connectivity } = await import('$lib/connectivity.svelte');
const { memoryEnv } = await import('$lib/sync/store');

beforeEach(() => {
	calls.length = 0;
	stale.reloadIfStale.mockReset().mockReturnValue(false);
	vi.useFakeTimers({ toFake: ['setTimeout'] });
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	sender.stop();
	connectivity.setWorkOffline(false);
});

const WIPED = ['stop', 'marker true', 'wipe', 'told'];

/** Leaves `n` plays waiting in a log that cannot reach the server. */
function leaveUnsent(n: number, env = memoryEnv()) {
	connectivity.setWorkOffline(true);
	sender.start('1', { env });
	for (let i = 0; i < n; i++) sender.enqueue('play', { playId: `p${i}` } as never);
}

it('wipes the device before it tells the server, so a server out of reach cannot keep the session on it', async () => {
	sender.start('1', { env: memoryEnv() });
	void logOut('1');
	// Realtime stops first, so its sign-out cannot race the login redirect; the marker is down
	// before the wipe, in case the page closes part-way.
	await vi.waitFor(() => expect(calls).toEqual(WIPED));
});

it('reloads instead of logging out when another account owns the device', async () => {
	stale.reloadIfStale.mockReturnValue(true);
	expect(await logOut('1')).toBeNull();
	expect(stale.reloadIfStale).toHaveBeenCalledExactlyOnceWith('1');
	expect(calls).toEqual([]);
});

it('reloads instead of logging out when another account signs in while it waits for what is unsent', async () => {
	vi.spyOn(sender, 'flush').mockImplementation(
		async () => void stale.reloadIfStale.mockReturnValue(true)
	);
	expect(await logOut('1')).toBeNull();
	expect(stale.reloadIfStale).toHaveBeenCalledTimes(2);
	expect(calls).toEqual([]);
});

it('reloads instead of logging out anyway when the device changed hands meanwhile', async () => {
	leaveUnsent(1);
	expect(await logOut('1')).toEqual({ unsent: 1, setAside: 0 });
	stale.reloadIfStale.mockReturnValue(true);
	expect(await logOut('1', true)).toBeNull();
	expect(calls).toEqual([]);
});

it('answers what has not reached the server instead of deleting it, and deletes only when asked anyway', async () => {
	leaveUnsent(2);
	expect(await logOut('1')).toEqual({ unsent: 2, setAside: 0 });
	expect(calls).toEqual([]);
	expect(await sender.pending()).toBe(2);

	void logOut('1', true);
	await vi.waitFor(() => expect(calls).toEqual(WIPED));
});

it('counts what was set aside among what has not reached the server', async () => {
	const env = memoryEnv();
	await env.open('1').put('dead', { key: 'd', rev: 'r', owner: 'tab', createdAt: 1, tries: 20 });
	leaveUnsent(1, env);
	expect(await logOut('1')).toEqual({ unsent: 2, setAside: 1 });
});

it('tries to send what is waiting first, and logs out without asking once it is sent', async () => {
	const posted: string[] = [];
	let answers = 0;
	/** A server that is busy for its first answer, then accepts the plays it is sent. */
	const fetcher = (async (_input: RequestInfo | URL, init: RequestInit = {}) => {
		// The first try is refused as the server being busy, so the play waits for its time.
		if (answers++ === 0) return new Response('{}', { status: 503 });
		for (const item of JSON.parse(String(init.body)).items) posted.push(item.playId);
		return new Response(null, { status: 204 });
	}) as typeof fetch;
	sender.start('1', { env: memoryEnv(), fetch: fetcher });
	sender.enqueue('play', { playId: 'p1' } as never);
	await vi.waitFor(() => expect(answers).toBe(1));
	void logOut('1');
	await vi.waitFor(() => expect(calls).toEqual(WIPED));
	expect(posted).toEqual(['p1']);
});
