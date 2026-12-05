import { afterEach, expect, it, vi } from 'vitest';
import { catalog } from '$lib/catalog/client.svelte';
import { local, pin, repair, summary, unpin, usage } from './downloads.svelte';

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
