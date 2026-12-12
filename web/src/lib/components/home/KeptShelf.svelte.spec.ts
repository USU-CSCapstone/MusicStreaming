import { page } from 'vitest/browser';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { KeptQueue } from '$lib/api/types';

const fake = vi.hoisted(() => ({
	kept: null as unknown,
	restore: (async () => null) as (id: string) => Promise<string | null>
}));

vi.mock('$app/state', () => ({ page: { data: { library: { id: '11' }, me: { id: '7' } } } }));
vi.mock('$app/paths', () => ({
	base: '',
	assets: '',
	asset: (file: string) => file,
	resolve: (path: string) => path,
	resolveRoute: (path: string) => path,
	match: async () => null
}));
vi.mock('$lib/queue/client.svelte', () => ({
	queue: {
		get kept() {
			return fake.kept;
		}
	}
}));
vi.mock('$lib/player.svelte', () => ({ player: { restore: (id: string) => fake.restore(id) } }));
vi.mock('$lib/queue/summaries', () => ({
	trackKey: (libraryId: string, trackId: string) => `${libraryId}/${trackId}`,
	lookup: async (refs: { libraryId: string; trackId: string }[]) =>
		new Map(
			refs.map((r) => [
				`${r.libraryId}/${r.trackId}`,
				{ id: r.trackId, title: `Song ${r.trackId}`, album: { image: null } }
			])
		)
}));
vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	getAlbum: async () => ({ title: 'Signal' })
}));

const { default: KeptShelf } = await import('./KeptShelf.svelte');

/** A kept queue that was playing song `n` of an album. */
const kept = (n: number): KeptQueue => ({
	queueId: `q${n}`,
	context: { type: 'album', id: '9' },
	lastActive: new Date().toISOString(),
	current: { libraryId: '11', trackId: String(n) },
	upNext: 4,
	history: 2
});

beforeEach(() => {
	fake.kept = [kept(1), kept(2)];
	fake.restore = async () => null;
});

it('shows each kept queue as a tile with its song and where it came from', async () => {
	render(KeptShelf);
	const shelf = page.getByRole('region', { name: 'Jump back in' });
	const first = shelf.getByRole('listitem').first();
	await expect.element(first).toHaveTextContent('Song 1');
	await expect.element(first).toHaveTextContent('Signal');
	expect(shelf.getByRole('listitem').elements()).toHaveLength(2);
});

it('restores the queue pressed, and says why one was not', async () => {
	const restore = vi.fn(async (id: string) => (id === 'q2' ? 'That queue is gone.' : null));
	fake.restore = restore;
	render(KeptShelf);
	await page.getByRole('button', { name: /Restore Song 1/ }).click();
	expect(restore).toHaveBeenCalledWith('q1');

	await page.getByRole('button', { name: /Restore Song 2/ }).click();
	await expect.element(page.getByRole('alert')).toHaveTextContent('That queue is gone.');
});

it.each([
	['none are kept', []],
	['the device has not heard yet', null]
])('has no shelf when %s', async (_, entries) => {
	fake.kept = entries;
	render(KeptShelf);
	expect(page.getByRole('region').elements()).toHaveLength(0);
});
