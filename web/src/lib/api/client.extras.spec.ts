import { beforeEach, describe, expect, it, vi } from 'vitest';

const { extras } = vi.hoisted(() => ({ extras: vi.fn() }));
vi.mock('$lib/catalog/client.svelte', () => ({ catalog: {} }));
vi.mock('$lib/downloads/downloads.svelte', () => ({ extras }));
vi.mock('$lib/connectivity.svelte', () => ({
	connectivity: { state: 'online', blocked: false, lose: () => {}, reach: () => {} }
}));
vi.mock('$app/paths', () => ({ base: '', resolve: (path: string) => path }));

let getLyrics: typeof import('./client').getLyrics;
let getWaveform: typeof import('./client').getWaveform;

const SERVER_LYRICS = { kind: 'plain', lines: null, plain: 'from the server' };
const HELD = { lyrics: { kind: 'plain', lines: null, plain: 'from the device' }, waveform: null };

/** A fetch whose every answer is the server's lyrics, and a waveform of `204`. */
const server = () =>
	vi.fn(async (input: RequestInfo | URL) =>
		String(input).endsWith('/waveform')
			? new Response(null, { status: 204 })
			: Response.json(SERVER_LYRICS)
	);

/** Sets the downloads flag on or off in this browser's storage. */
const flag = (on: boolean) =>
	vi.stubGlobal('localStorage', {
		getItem: () => (on ? '1' : null),
		setItem() {},
		removeItem() {}
	});

beforeEach(async () => {
	vi.resetModules();
	extras.mockReset();
	({ getLyrics, getWaveform } = await import('./client'));
});

describe('the lyrics and waveform reads', () => {
	it('ask the device nothing with the downloads flag off', async () => {
		flag(false);
		const f = server();
		expect(await getLyrics(f, '1', '5')).toEqual(SERVER_LYRICS);
		expect(await getWaveform(f, '1', '5')).toBeNull();
		expect(extras).not.toHaveBeenCalled();
		expect(f).toHaveBeenCalledTimes(2);
	});

	it('answer from what the device holds, behind the flag, without asking the server', async () => {
		flag(true);
		extras.mockResolvedValue(HELD);
		const f = server();
		expect(await getLyrics(f, '1', '5')).toEqual(HELD.lyrics);
		// A track held with no waveform answers as a `204` does.
		expect(await getWaveform(f, '1', '5')).toBeNull();
		expect(extras).toHaveBeenCalledWith('1', '5');
		expect(f).not.toHaveBeenCalled();
	});

	it('go to the server for a track the device holds nothing of, or whose ask fails', async () => {
		flag(true);
		const f = server();
		extras.mockResolvedValueOnce(null);
		expect(await getLyrics(f, '1', '5')).toEqual(SERVER_LYRICS);
		extras.mockRejectedValueOnce(new Error('the library is not on this device'));
		expect(await getLyrics(f, '1', '5')).toEqual(SERVER_LYRICS);
		expect(f).toHaveBeenCalledTimes(2);
	});
});
