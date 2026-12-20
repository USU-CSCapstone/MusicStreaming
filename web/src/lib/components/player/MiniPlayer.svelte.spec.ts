import { page } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../app.css';

const fake = vi.hoisted(() => ({
	playback: { elsewhere: false, deviceName: 'Desk', error: null as string | null },
	controls: {
		remote: false,
		stopped: false,
		pickable: true,
		playing: false,
		track: {
			id: '41',
			title: 'Brain Stew',
			artists: [{ id: '21', name: 'Green Day' }],
			album: { id: '31', title: 'Insomniac', artists: [], image: null }
		} as unknown,
		libraryId: '11',
		position: 50,
		duration: 200,
		toggle: vi.fn(),
		next: vi.fn(),
		previous: vi.fn()
	},
	pushState: vi.fn()
}));

vi.mock('$app/state', () => ({ page: { data: { library: { id: '11' } }, state: {} } }));
vi.mock('$app/navigation', () => ({ pushState: fake.pushState, goto: vi.fn() }));
vi.mock('$lib/playback.svelte', () => ({ playback: fake.playback }));
vi.mock('$lib/controls.svelte', () => ({ controls: fake.controls }));

import { connectivity } from '$lib/connectivity.svelte';

// Reactive, so a change of state is drawn; the mock hands it out, as it is read only at import.
const controls = $state(fake.controls);
Object.assign(fake, { controls });
const { default: MiniPlayer } = await import('./MiniPlayer.svelte');
const { actionMenu } = await import('$lib/actions/menu.svelte');

const track = fake.controls.track;

beforeEach(() => {
	Object.assign(controls, { playing: false, stopped: false, remote: false, track });
	connectivity.reach();
	vi.clearAllMocks();
});

afterEach(() => actionMenu.close());

describe('MiniPlayer.svelte', () => {
	it('plays, pauses and skips, and none of that opens the player', async () => {
		render(MiniPlayer);
		const mini = page.getByRole('region', { name: 'Player' });
		await expect.element(mini.getByText('Brain Stew')).toBeVisible();

		await mini.getByRole('button', { name: 'Play', exact: true }).click();
		expect(fake.controls.toggle).toHaveBeenCalledOnce();
		controls.playing = true;
		await mini.getByRole('button', { name: 'Pause' }).click();
		expect(fake.controls.toggle).toHaveBeenCalledTimes(2);
		await mini.getByRole('button', { name: 'Next' }).click();
		expect(fake.controls.next).toHaveBeenCalledOnce();

		expect(mini.getByRole('button', { name: 'Previous' }).elements()).toHaveLength(0);
		expect(fake.pushState).not.toHaveBeenCalled();
	});

	it('opens the playing song’s actions for a finger held on it, and not the player', async () => {
		render(MiniPlayer);
		const expand = page.getByRole('button', { name: 'Expand' }).element();
		const finger = { pointerId: 1, pointerType: 'touch', isPrimary: true, bubbles: true };
		expand.dispatchEvent(new PointerEvent('pointerdown', finger));
		await new Promise((r) => setTimeout(r, 500));
		expand.dispatchEvent(new PointerEvent('pointerup', finger));
		// The hold cancels the lift, so the browser sends no click after it.
		const lift = new Event('touchend', { bubbles: true, cancelable: true });
		expand.dispatchEvent(lift);
		expect(lift.defaultPrevented).toBe(true);
		await vi.waitFor(() =>
			expect(actionMenu.current?.target).toEqual({ kind: 'track', track, play: undefined })
		);
		expect(fake.pushState).not.toHaveBeenCalled();
	});

	it('says where the music plays, and that the device is offline even with nothing playing', async () => {
		Object.assign(controls, { remote: true });
		render(MiniPlayer);
		const mini = page.getByRole('region', { name: 'Player' });
		await expect.element(mini.getByText('On Desk')).toBeVisible();

		// Hidden, it leaves the page the room.
		Object.assign(controls, { remote: false, track: null });
		await expect.element(mini).not.toBeInTheDocument();
		connectivity.lose();
		await expect.element(mini).toBeVisible();
		await expect.element(mini.getByRole('status')).toHaveTextContent('Offline');
		await expect.element(mini.getByText('Nothing playing')).toBeVisible();
	});

	it('opens the player from a tap on the song', async () => {
		render(MiniPlayer);
		// Where a finger lands on the title, not the button found by its name.
		await page.getByText('Brain Stew').click({ force: true });
		expect(fake.pushState).toHaveBeenCalledExactlyOnceWith('', { nowPlaying: expect.any(String) });
	});
});
