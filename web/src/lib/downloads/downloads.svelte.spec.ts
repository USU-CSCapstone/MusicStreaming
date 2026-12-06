import { afterEach, describe, expect, it, vi } from 'vitest';
import { catalog } from '$lib/catalog/client.svelte';
import { extras, local, lostLocal, pin, repair, summary, unpin, usage } from './downloads.svelte';

afterEach(() => vi.restoreAllMocks());

it('asks the browser to keep the device’s storage at the first pin only, not waiting for it', async () => {
	vi.spyOn(catalog, 'download').mockResolvedValue('');
	const persist = vi.spyOn(navigator.storage, 'persist').mockReturnValue(new Promise(() => {}));

	await pin('album', '1', '101');
	await pin('album', '1', '102');
	expect(persist).toHaveBeenCalledTimes(1);
});

it('sends each call as the request it is and gives back what the owner answered', async () => {
	const download = vi.spyOn(catalog, 'download').mockImplementation(async (request) => {
		if (request.type === 'local') return '{"etag":"\\"e\\""}';
		if (request.type === 'repair') return '"unplayable"';
		if (request.type === 'downloadsSummary') return '{"wanted":3}';
		if (request.type === 'downloadsUsage') return '[{"kind":"album","id":"101"}]';
		return '';
	});

	await pin('album', '1', '101');
	await unpin('library', '1', '1');
	expect(await summary('1')).toEqual({ wanted: 3 });
	expect(await usage('1')).toEqual([{ kind: 'album', id: '101' }]);
	expect(await local('1', '9')).toEqual({ etag: '"e"' });
	expect(await repair('1', '9', '"e"', true)).toBe('unplayable');
	expect(download.mock.calls.map(([request]) => request)).toEqual([
		{ type: 'pin', library: '1', kind: 'album', id: '101' },
		{ type: 'unpin', library: '1', kind: 'library', id: '1' },
		{ type: 'downloadsSummary', library: '1' },
		{ type: 'downloadsUsage', library: '1' },
		{ type: 'local', library: '1', track: '9' },
		{ type: 'repair', library: '1', track: '9', etag: '"e"', decode: true }
	]);
});

it('says there is no copy when the owner answers null', async () => {
	vi.spyOn(catalog, 'download').mockResolvedValue('null');
	expect(await local('1', '9')).toBeNull();
});

describe('asks the device for a copy or extras', () => {
	const zero = { active: 0, done: 0, total: 0, bytes: 0 };

	it('not at all once the owner said it holds no file', async () => {
		vi.spyOn(catalog, 'progress', 'get').mockReturnValue({ ...zero, holdsFile: false });
		const download = vi.spyOn(catalog, 'download').mockResolvedValue('{"etag":"\\"e\\""}');

		expect(await local('1', '9')).toBeNull();
		expect(await extras('1', '9')).toBeNull();
		expect(download).not.toHaveBeenCalled();
	});

	it.each([
		['while the owner has said nothing', null],
		['for files held only in their grace, which `done` leaves out', { ...zero, holdsFile: true }]
	])('%s', async (_, progress) => {
		vi.spyOn(catalog, 'progress', 'get').mockReturnValue(progress);
		const download = vi.spyOn(catalog, 'download').mockResolvedValue('null');

		await local('1', '9');
		await extras('1', '9');
		expect(download.mock.calls.map(([request]) => request.type)).toEqual(['local', 'extras']);
	});
});

describe('a copy of a track the server lost', () => {
	it('is asked for only once an owner of a library the device keeps serves', async () => {
		let serves!: (on: boolean) => void;
		vi.spyOn(catalog, 'waitForDevice').mockReturnValue(
			new Promise((resolve) => (serves = resolve))
		);
		const download = vi.spyOn(catalog, 'download').mockResolvedValue('{"etag":"\\"e\\""}');

		const copy = lostLocal('1', '9');
		await Promise.resolve();
		expect(download).not.toHaveBeenCalled();
		serves(true);
		expect(await copy).toEqual({ etag: '"e"' });
		expect(catalog.waitForDevice).toHaveBeenCalledWith('1');
	});

	it('is not asked for where the device does not keep the library', async () => {
		vi.spyOn(catalog, 'waitForDevice').mockResolvedValue(false);
		const download = vi.spyOn(catalog, 'download');

		expect(await lostLocal('1', '9')).toBeNull();
		expect(download).not.toHaveBeenCalled();
	});
});
