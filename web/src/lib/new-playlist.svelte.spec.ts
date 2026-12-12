import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Adding } from '$lib/adding.svelte';

// Making a playlist from a New playlist button, with the making and the navigation faked.

const fake = vi.hoisted(() => ({
	made: [] as { library: string; title: string; what?: unknown }[],
	held: Promise.resolve(),
	failure: null as Error | null
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
vi.mock('$app/paths', () => ({
	resolve: (path: string, params: Record<string, string> = {}) =>
		path.replace(/\[(\w+)\]/g, (_, key) => params[key])
}));
vi.mock('$lib/adding.svelte', () => ({
	newPlaylist: async (library: string, details: { title: string }, what?: unknown) => {
		fake.made.push({ library, title: details.title, what });
		await fake.held;
		if (fake.failure) throw fake.failure;
		return { id: 'new', open: true };
	}
}));

const { goto } = await import('$app/navigation');
const { toaster } = await import('$lib/toast.svelte');
const { createUntitled, creating, takeNaming } = await import('./new-playlist.svelte');

beforeEach(() => {
	fake.made.length = 0;
	fake.held = Promise.resolve();
	fake.failure = null;
	vi.mocked(goto).mockClear();
});

afterEach(() => toaster.dismiss());

describe('createUntitled', () => {
	it('makes a playlist with the default title, holding what it was given, and opens it to be named', async () => {
		const what = { label: 'a song' } as Adding;
		await createUntitled('1', what);
		expect(fake.made).toEqual([{ library: '1', title: 'New playlist', what }]);
		expect(goto).toHaveBeenCalledWith('/playlists/new');
		expect(takeNaming('new')).toBe(true);
		expect(takeNaming('new')).toBe(false);
	});

	it('makes one at a time, busy until the page has opened', async () => {
		let release!: () => void;
		fake.held = new Promise<void>((resolve) => (release = resolve));
		const first = createUntitled('1');
		expect(creating.busy).toBe(true);
		await createUntitled('1');
		expect(fake.made).toHaveLength(1);
		release();
		await first;
		expect(creating.busy).toBe(false);
	});

	it('says in a toast when it could not, and can be tried again', async () => {
		fake.failure = new Error('The server is down.');
		await createUntitled('1');
		expect(toaster.current?.message).toBe('Couldn’t create a playlist. The server is down.');
		expect(goto).not.toHaveBeenCalled();
		expect(creating.busy).toBe(false);
	});
});
