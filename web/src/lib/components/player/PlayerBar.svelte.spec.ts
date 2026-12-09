import { page } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../app.css';

const brainStew = vi.hoisted(() => ({
	id: '41',
	title: 'Brain Stew',
	artists: [{ id: '21', name: 'Green Day' }],
	album: { id: '31', title: 'Insomniac', artists: [], image: null }
}));

const fake = vi.hoisted(() => ({
	queue: { queueId: 'q' as string | null, shuffled: false, repeat: 'off' as 'off' | 'all' | 'one' },
	player: { setShuffle: vi.fn(), setRepeat: vi.fn() },
	realtime: { connected: true, on: () => () => {} },
	playback: {
		elsewhere: false,
		deviceName: 'Desk',
		error: null as string | null,
		libraryId: '11' as string | null
	},
	controls: {
		remote: true,
		stopped: true,
		pickable: true,
		playing: false,
		track: brainStew as unknown,
		position: 10,
		duration: 193,
		waveform: null,
		volume: 1,
		toggle: () => {},
		setVolume: vi.fn()
	}
}));

vi.mock('$app/state', () => ({ page: { data: { library: { id: '11' } } } }));
vi.mock('$lib/realtime.svelte', () => ({ realtime: fake.realtime }));
vi.mock('$lib/playback.svelte', () => ({ playback: fake.playback }));
vi.mock('$lib/controls.svelte', () => ({ controls: fake.controls }));
vi.mock('$lib/player.svelte', () => ({ player: fake.player }));
vi.mock('$lib/queue/client.svelte', () => ({ queue: fake.queue }));

import { connectivity } from '$lib/connectivity.svelte';

const { default: PlayerBar } = await import('./PlayerBar.svelte');

beforeEach(() => {
	Object.assign(fake.queue, { queueId: 'q', shuffled: false, repeat: 'off' });
	fake.player.setShuffle.mockClear();
	fake.player.setRepeat.mockClear();
	Object.assign(fake.controls, { remote: true, stopped: true, pickable: true, track: brainStew });
	fake.playback.error = null;
	fake.playback.libraryId = '11';
	fake.controls.volume = 1;
	fake.realtime.connected = true;
	connectivity.reach();
	fake.controls.setVolume.mockClear();
});

describe('PlayerBar.svelte', () => {
	it('plays here where playback stopped elsewhere, and says why it could not', async () => {
		fake.playback.error = 'Could not play that here.';
		render(PlayerBar);
		await expect.element(page.getByRole('button', { name: 'Play' })).toBeEnabled();
		await expect.element(page.getByRole('alert')).toHaveTextContent('Could not play that here.');
	});

	it('hearts the song playing, in the library it plays from', async () => {
		// Wide enough for the heart, which a phone's player bar has no room for.
		await page.viewport(1280, 800);
		render(PlayerBar);
		const heart = page.getByRole('region', { name: 'Player' }).getByRole('button', {
			name: 'Like “Brain Stew”'
		});
		await expect.element(heart).toHaveAttribute('aria-pressed', 'false');
	});

	it('has no heart while the library is not known', async () => {
		// Wide enough for the heart, which a phone's player bar has no room for.
		await page.viewport(1280, 800);
		fake.playback.libraryId = null;
		render(PlayerBar);
		await expect.element(page.getByRole('button', { name: 'Shuffle' })).toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: /^Like/ })).not.toBeInTheDocument();
	});

	it('cannot play where playback stopped in a library this device does not play', async () => {
		fake.controls.pickable = false;
		render(PlayerBar);
		await expect.element(page.getByRole('button', { name: 'Play' })).toBeDisabled();
	});

	it('says where playback is as the device list does, through a blip in the connection', async () => {
		Object.assign(fake.controls, { stopped: false });
		Object.assign(fake.realtime, { connected: false });
		connectivity.reach();
		render(PlayerBar);
		await expect.element(page.getByText('On Desk', { exact: true })).toBeVisible();
		connectivity.lose();
		await expect.element(page.getByText('Last on Desk')).toBeVisible();
	});

	it('says why a command failed with nothing playing here', async () => {
		fake.playback.error = 'That device is not connected.';
		Object.assign(fake.controls, { remote: false, track: null });
		render(PlayerBar);
		await expect
			.element(page.getByRole('alert'))
			.toHaveTextContent('That device is not connected.');
		await expect.element(page.getByText('Nothing playing')).not.toBeInTheDocument();
	});

	it('turns shuffle on or off, and steps Repeat from off to all to one and back', async () => {
		await page.viewport(1280, 800);
		render(PlayerBar);
		await page.getByRole('button', { name: 'Shuffle' }).click();
		expect(fake.player.setShuffle).toHaveBeenLastCalledWith(true);
		for (const [mode, next] of [
			['off', 'all'],
			['all', 'one'],
			['one', 'off']
		] as const) {
			fake.queue.repeat = mode;
			render(PlayerBar);
			await page
				.getByRole('button', { name: `Repeat ${mode}` })
				.first()
				.click();
			expect(fake.player.setRepeat).toHaveBeenLastCalledWith(next);
		}
	});

	it('a narrow bar keeps the volume', async () => {
		await page.viewport(800, 600);
		render(PlayerBar);
		const bar = page.getByRole('region', { name: 'Player' });
		await expect.element(bar.getByRole('slider', { name: 'Volume' })).toBeVisible();
		for (const name of ['Shuffle', 'Repeat off']) {
			const button = bar.getByRole('button', { name, includeHidden: true });
			await expect.element(button).toBeInTheDocument();
			await expect.element(button).not.toBeVisible();
		}
	});

	it('offers neither with no queue to change', async () => {
		await page.viewport(1280, 800);
		fake.queue.queueId = null;
		render(PlayerBar);
		await expect.element(page.getByRole('button', { name: 'Shuffle' })).toBeDisabled();
		await expect.element(page.getByRole('button', { name: 'Repeat off' })).toBeDisabled();
	});

	it('keeps an error within the bar', async () => {
		await page.viewport(1280, 800);
		fake.playback.error =
			'Could not play that here, since the device has no way to reach it. '.repeat(6);
		render(PlayerBar);
		const bar = page.getByRole('region', { name: 'Player' }).element().getBoundingClientRect();
		const status = page.getByRole('alert').element().getBoundingClientRect();
		expect(status.bottom).toBeLessThanOrEqual(bar.bottom);
		expect(status.top).toBeGreaterThanOrEqual(bar.top);
	});

	it('says nothing while this device plays', async () => {
		Object.assign(fake.controls, { remote: false, stopped: false });
		render(PlayerBar);
		await expect.element(page.getByText('Brain Stew')).toBeVisible();
		await expect.element(page.getByText('Nothing playing')).not.toBeInTheDocument();
		await expect.element(page.getByText('On Desk')).not.toBeInTheDocument();
	});

	it('cannot go back while stopped', async () => {
		render(PlayerBar);
		await expect.element(page.getByRole('button', { name: 'Previous' })).toBeDisabled();
	});

	it('unmutes to the volume it had before', async () => {
		Object.assign(fake.controls, { stopped: false, volume: 0.4 });
		render(PlayerBar);
		const mute = page.getByRole('button', { name: 'Mute' });
		await mute.click();
		expect(fake.controls.setVolume).toHaveBeenLastCalledWith(0);
		// The fake is not reactive: the same button now unmutes.
		fake.controls.volume = 0;
		await mute.click();
		expect(fake.controls.setVolume).toHaveBeenLastCalledWith(0.4);
	});
});
