import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '$lib/api/root';

vi.mock('$lib/catalog/client.svelte', () => ({ catalog: { changes: 0 } }));
const fake = vi.hoisted(() => ({
	/** What each search was kept to, if anything, in the order they went out. */
	searched: [] as (string | null)[],
	/** The answer to a search everywhere. */
	everywhere: { query: 'signal', sections: ['everywhere'] },
	/** The read of the container's name: playlist 61, the only container these searches name. */
	playlist: (async () => ({ title: 'Road Trip' })) as () => Promise<unknown>,
	/** The answer to a search kept to the container. */
	kept: (async () => ({ query: 'signal', sections: ['narrowed'] })) as () => Promise<unknown>
}));
vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	getPlaylist: () => fake.playlist(),
	search: (_f: unknown, _l: string, _q: string, query: Record<string, unknown>) => {
		fake.searched.push((query.within as string | undefined) ?? null);
		return query.within ? fake.kept() : Promise.resolve(fake.everywhere);
	}
}));

const { load } = await import('./+page');

const { everywhere } = fake;
const kept = '/search?q=signal&from=playlist:61&within=playlist:61';
const offered = '/search?q=signal&from=playlist:61';
const roadTrip = { within: 'playlist:61', kind: 'playlist', name: 'Road Trip' };
const notFound = () => new ApiError(404, 'not_found', 'Not found.');
// How `readSearch` answers a search the device refuses, as it does one kept to what it no longer
// holds: unavailable offline.
const unavailable = () => new ApiError(503, 'unavailable', 'Unavailable offline.');

const loaded = (path: string) =>
	load({
		fetch,
		depends: () => {},
		parent: async () => ({ library: { id: '1' } }),
		url: new URL(path, 'http://test')
	} as unknown as Parameters<typeof load>[0]);

beforeEach(() => {
	fake.searched.length = 0;
	fake.playlist = async () => ({ title: 'Road Trip' });
	fake.kept = async () => ({ query: 'signal', sections: ['narrowed'] });
});

it('keeps a search to a container that is there', async () => {
	const data = await loaded(kept);
	expect(data).toMatchObject({ container: roadTrip, within: true });
	expect(data).toMatchObject({ results: { sections: ['narrowed'] } });
	expect(fake.searched).toEqual(['playlist:61']);
});

it('widens a search kept to a container gone, however the kept search was refused', async () => {
	// Offline, the container is read gone, and the device refuses the search kept to it.
	fake.playlist = async () => {
		throw notFound();
	};
	fake.kept = async () => {
		throw unavailable();
	};
	const data = await loaded(kept);
	expect(data).toMatchObject({ container: null, within: false, results: everywhere });
	expect(fake.searched).toEqual(['playlist:61', null]);
});

it('widens a search kept to a container the search finds out of reach', async () => {
	fake.kept = async () => {
		throw notFound();
	};
	const data = await loaded(kept);
	expect(data).toMatchObject({ container: roadTrip, within: false, results: everywhere });
});

it('fails a search kept to a container that cannot be read', async () => {
	fake.playlist = async () => {
		throw unavailable();
	};
	await expect(loaded(kept)).rejects.toMatchObject({ status: 503 });
});

it('searches at once from an offered container, and offers none it cannot read', async () => {
	let fail!: () => void;
	fake.playlist = () => new Promise((_, reject) => (fail = () => reject(unavailable())));
	const loading = loaded(offered);
	// The search is out before the container's name is read.
	await vi.waitFor(() => expect(fake.searched).toEqual([null]));
	fail();
	const data = await loading;
	expect(data).toMatchObject({ container: null, within: false, results: everywhere });
	expect(fake.searched).toHaveLength(1);
});
