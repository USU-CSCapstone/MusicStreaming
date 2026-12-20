import { page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { BeforeNavigate } from '@sveltejs/kit';
import type { Lyrics } from '$lib/api/types';
import '../../../app.css';

const fake = vi.hoisted(() => ({
	queue: {
		queueId: 'q1' as string | null,
		revision: 1,
		current: null as string | null,
		counts: { manual: 0, upNext: 0, history: 0 },
		repeat: 'off' as 'off' | 'all' | 'one',
		shuffled: false,
		refusal: null as unknown,
		kept: [],
		edit: () => {},
		rows: async (): Promise<{ rows: unknown[] }> => ({ rows: [] })
	},
	player: { setShuffle: vi.fn(), setRepeat: vi.fn(), jump: () => {}, rewind: () => {} },
	playback: {
		elsewhere: false,
		deviceName: 'Desk',
		error: null as string | null,
		thisDevice: '2',
		devices: [
			{ id: '1', name: 'Desk', type: 'desktop', connected: true },
			{ id: '2', name: 'Phone', type: 'phone', connected: true }
		] as unknown[],
		state: { status: 'playing', activeDeviceId: '2', itemId: '0' } as unknown,
		moving: null,
		transfer: () => {}
	},
	realtime: { connected: true, deviceId: '2', on: () => () => {} },
	controls: {
		remote: false,
		stopped: false,
		pickable: true,
		playing: true,
		libraryId: '11',
		track: {
			id: '41',
			title: 'Brain Stew',
			artists: [{ id: '21', name: 'Green Day' }],
			album: { id: '31', title: 'Insomniac', artists: [], image: null },
			liked: false
		} as unknown,
		position: 50,
		duration: 200,
		waveform: null
	},
	lyrics: { kind: 'plain', plain: 'I’m having trouble trying to sleep', lines: null } as Lyrics,
	/** The page's shallow state, which `pushState` sets as the browser's entry would. */
	pageState: {} as { nowPlaying?: string },
	navigation: {
		pushState: vi.fn((_url: string, state: { nowPlaying?: string }) => {
			Object.assign(fake.pageState, state);
		}),
		goto: vi.fn(async () => {}),
		/** What the player asks to hear before each navigation. */
		before: [] as ((nav: BeforeNavigate) => void)[],
		beforeNavigate(callback: (nav: BeforeNavigate) => void) {
			fake.navigation.before.push(callback);
		}
	}
}));

vi.mock('$app/state', () => ({
	page: {
		data: { library: { id: '11' } },
		state: fake.pageState,
		url: new URL('https://jewelcase.test/')
	}
}));
vi.mock('$app/navigation', () => fake.navigation);
vi.mock('$lib/queue/client.svelte', () => ({ queue: fake.queue }));
vi.mock('$lib/player.svelte', () => ({ player: fake.player }));
vi.mock('$lib/realtime.svelte', () => ({ realtime: fake.realtime }));
vi.mock('$lib/playback.svelte', () => ({ playback: fake.playback }));
vi.mock('$lib/controls.svelte', () => ({ controls: fake.controls }));
vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	getLyrics: async () => fake.lyrics,
	// A menu's playlist picker lists playlists: none here, and no request to a server.
	listPlaylists: async () => ({ items: [], nextCursor: null, total: 0 })
}));

// Reactive, so a change of state is drawn; the mocks hand it out, as they are read only at import.
const queue = $state(fake.queue);
const controls = $state(fake.controls);
Object.assign(fake, { queue, controls });

const { nowPlaying } = await import('$lib/now-playing.svelte');
const { default: NowPlaying } = await import('./NowPlaying.svelte');
const { default: ActionMenu } = await import('../menu/ActionMenu.svelte');

/** Renders the player as tall as a phone's screen above its tab bar. */
async function open() {
	const view = await render(NowPlaying);
	view.container.style.height = '700px';
	return page.getByRole('region', { name: 'Now playing' });
}

// A pull or Escape that closes the player goes Back, and the real one would take the test's page
// away, even late, between one test's restored spies and the next one's. Stubbed for the whole
// file and never restored: a test's own spy wraps this, and restoring it comes back here.
history.back = () => {};

beforeEach(async () => {
	await page.viewport(390, 844);
	Object.assign(fake.queue, { queueId: 'q1', repeat: 'off', shuffled: false });
	controls.position = 50;
	fake.navigation.before.length = 0;
	nowPlaying.choose('upNext');
	fake.pageState.nowPlaying = undefined;
	nowPlaying.show();
	vi.clearAllMocks();
});

afterEach(() => vi.restoreAllMocks());

/** A finger down on `target`, moved down `dy` in steps; the sheet's translate as it was before the lift. */
async function pullOn(target: Element, dy: number) {
	const t = (y: number) => new Touch({ identifier: 1, target, clientX: 100, clientY: 300 + y });
	const send = (type: string, y: number) =>
		target.dispatchEvent(
			new TouchEvent(type, {
				touches: type === 'touchend' ? [] : [t(y)],
				changedTouches: [t(y)],
				bubbles: true,
				cancelable: true
			})
		);
	send('touchstart', 0);
	for (let i = 1; i <= 8; i++) send('touchmove', (dy * i) / 8);
	await new Promise((r) => setTimeout(r, 20));
	const during = (document.querySelector('.sheet') as HTMLElement).style.translate;
	send('touchend', dy);
	return during;
}

describe('NowPlaying.svelte', () => {
	it('reads an entry of an earlier opening as closed, and opening again pushes a new one', () => {
		expect(nowPlaying.open).toBe(true);
		const opened = fake.pageState.nowPlaying;

		// The page's data loaded again and closed the player; the entry kept its token.
		fake.pageState.nowPlaying = undefined;
		nowPlaying.show();
		expect(fake.navigation.pushState).toHaveBeenCalledOnce();
		expect(fake.pageState.nowPlaying).not.toBe(opened);
		expect(nowPlaying.open).toBe(true);

		// Back to the first opening's entry: it is not this opening's.
		fake.pageState.nowPlaying = opened;
		expect(nowPlaying.open).toBe(false);
	});

	it('opens the playing song’s actions on a right-click of its artwork, and none from another library', async () => {
		render(ActionMenu);
		await open();
		const art = page.getByRole('link', { name: 'Open album' });
		await art.click({ button: 'right' });
		await expect
			.element(page.getByRole('menu', { name: 'Actions for “Brain Stew”' }))
			.toBeVisible();
		await userEvent.keyboard('{Escape}');

		controls.libraryId = '99';
		onTestFinished(() => {
			controls.libraryId = '11';
		});
		const asked = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
		art.element().dispatchEvent(asked);
		expect(asked.defaultPrevented).toBe(false);
		expect(document.querySelector('[role="menu"]')).toBeNull();
	});

	describe('Escape', () => {
		/** Spies on `history.back`, which the browser's Back would answer with a `popstate`. */
		const spyBack = () =>
			vi
				.spyOn(history, 'back')
				.mockImplementation(() => dispatchEvent(new PopStateEvent('popstate')));

		it('closes the player as Back does, leaving no entry', async () => {
			await open();
			const back = spyBack();
			await userEvent.keyboard('{Escape}');
			expect(back).toHaveBeenCalledOnce();
			expect(fake.navigation.pushState).not.toHaveBeenCalled();
			expect(fake.navigation.goto).not.toHaveBeenCalled();
		});

		it.each([
			[
				'a dialog over it',
				() => {
					const over = document.body.appendChild(document.createElement('dialog'));
					over.show();
					over.appendChild(document.createElement('button')).focus();
					return () => over.remove();
				}
			],
			[
				'a popover over it',
				() => {
					const over = document.body.appendChild(document.createElement('div'));
					over.popover = 'manual';
					over.showPopover();
					over.appendChild(document.createElement('button')).focus();
					return () => over.remove();
				}
			],
			[
				'a text field',
				() => {
					const field = document.body.appendChild(document.createElement('input'));
					field.focus();
					return () => field.remove();
				}
			],
			[
				'a drag the queue cancelled with the same key',
				() => {
					const cancel = (e: KeyboardEvent) => e.key === 'Escape' && e.preventDefault();
					addEventListener('keydown', cancel, true);
					return () => removeEventListener('keydown', cancel, true);
				}
			]
		])('stays open where it is %s', async (_, put) => {
			await open();
			const back = spyBack();
			const remove = put();
			await userEvent.keyboard('{Escape}');
			remove();
			expect(back).not.toHaveBeenCalled();
		});
	});

	it('leaving goes back once', async () => {
		await open();
		// The browser moves back to the entry before the player's, as Back does.
		const back = vi
			.spyOn(history, 'back')
			.mockImplementation(() => dispatchEvent(new PopStateEvent('popstate')));
		const to = new URL('/songs', location.href);
		const cancel = vi.fn();
		const [beforeNavigate] = fake.navigation.before;

		beforeNavigate({ type: 'link', to: { url: to }, willUnload: false, cancel } as never);

		await vi.waitFor(() => expect(fake.navigation.goto).toHaveBeenCalledOnce());
		expect(cancel).toHaveBeenCalledOnce();
		expect(back).toHaveBeenCalledOnce();
		expect(fake.navigation.goto).toHaveBeenCalledWith(to, { replaceState: false });
		expect(back.mock.invocationCallOrder[0]).toBeLessThan(
			fake.navigation.goto.mock.invocationCallOrder[0]
		);
	});

	it('goes back once for two navigations before the browser has moved, to the last one', async () => {
		await open();
		const back = vi
			.spyOn(history, 'back')
			.mockImplementation(
				() => void setTimeout(() => dispatchEvent(new PopStateEvent('popstate')))
			);
		const [beforeNavigate] = fake.navigation.before;
		const songs = new URL('/songs', location.href);
		const albums = new URL('/albums', location.href);

		for (const url of [songs, albums]) {
			beforeNavigate({ type: 'link', to: { url }, willUnload: false, cancel: () => {} } as never);
		}

		await vi.waitFor(() => expect(fake.navigation.goto).toHaveBeenCalled());
		expect(back).toHaveBeenCalledOnce();
		expect(fake.navigation.goto).toHaveBeenCalledOnce();
		expect(fake.navigation.goto).toHaveBeenCalledWith(albums, { replaceState: false });
	});

	it('replaces the page already shown when its own tab is chosen', async () => {
		await open();
		vi.spyOn(history, 'back').mockImplementation(() =>
			dispatchEvent(new PopStateEvent('popstate'))
		);
		const to = new URL(location.href);
		const [beforeNavigate] = fake.navigation.before;

		beforeNavigate({ type: 'link', to: { url: to }, willUnload: false, cancel: () => {} } as never);

		await vi.waitFor(() => expect(fake.navigation.goto).toHaveBeenCalledOnce());
		expect(fake.navigation.goto).toHaveBeenCalledWith(to, { replaceState: true });
	});

	it.each([
		{ type: 'popstate', willUnload: false },
		{ type: 'link', willUnload: true }
	])('lets a $type navigation through (unloading: $willUnload)', async ({ type, willUnload }) => {
		await open();
		const back = vi.spyOn(history, 'back').mockImplementation(() => {});
		const cancel = vi.fn();
		const [beforeNavigate] = fake.navigation.before;

		beforeNavigate({ type, to: { url: new URL(location.href) }, willUnload, cancel } as never);

		expect(cancel).not.toHaveBeenCalled();
		expect(back).not.toHaveBeenCalled();
		expect(fake.navigation.goto).not.toHaveBeenCalled();
	});

	it('takes focus when it opens and gives it back when it closes', async () => {
		const opener = document.createElement('button');
		document.body.append(opener);
		opener.focus();
		const view = await render(NowPlaying);
		await expect.element(page.getByRole('region', { name: 'Now playing' })).toHaveFocus();

		await view.unmount();
		await vi.waitFor(() => expect(document.activeElement).toBe(opener));
		opener.remove();
	});

	it("puts the Queue last icon in the player's padding, the list's scroller reaching its edges", async () => {
		fake.queue.counts = { manual: 0, upNext: 2, history: 0 };
		onTestFinished(() => {
			fake.queue.counts = { manual: 0, upNext: 0, history: 0 };
		});
		const player = await open();
		const line = player.getByRole('separator', { name: 'Queue last adds songs here' });
		await expect.element(line).toBeInTheDocument();
		const area = document.querySelector('.tabs-area')!;
		const edges = area.getBoundingClientRect();
		const scroller = document.querySelector('.scroll')!.getBoundingClientRect();
		const icon = line.element().querySelector('svg')!.getBoundingClientRect();
		const gutter = parseFloat(getComputedStyle(area).paddingLeft);
		expect(gutter).toBeGreaterThan(0);
		expect(scroller.left).toBe(edges.left);
		expect(scroller.right).toBe(edges.right);
		expect(icon.left).toBeGreaterThanOrEqual(edges.left);
		expect(icon.right).toBeLessThanOrEqual(line.element().getBoundingClientRect().left);
		expect(icon.right).toBeLessThanOrEqual(edges.left + gutter);
	});

	it('opens the playing song\u2019s actions from a ⋯ centred under Play/Pause', async () => {
		render(ActionMenu);
		const player = await open();
		const more = player.getByRole('button', { name: 'Actions for the playing song' });
		const play = player.getByRole('button', { name: /^(Play|Pause)$/ });

		const centre = (el: Element) => {
			const box = el.getBoundingClientRect();
			return box.left + box.width / 2;
		};
		await expect.element(more).toBeVisible();
		expect(Math.abs(centre(more.element()) - centre(play.element()))).toBeLessThanOrEqual(1);

		await more.click();
		await expect.element(page.getByRole('menuitem', { name: 'Queue next' })).toBeVisible();
	});

	it('opens the same Devices popover as the bar, as a sheet', async () => {
		const player = await open();
		await player.getByRole('button', { name: 'Devices', exact: true }).click();
		const sheet = page.getByRole('group', { name: 'Devices' });
		await expect.element(sheet).toBeVisible();
		await expect.element(sheet.getByRole('list', { name: 'Devices' })).toBeVisible();
		await expect.element(sheet.getByRole('listitem').nth(0)).toHaveTextContent(/Phone/);
		expect(sheet.element().getBoundingClientRect().width).toBe(innerWidth);
		// The list fills the sheet's width, not a desktop popover's.
		const list = sheet.getByRole('list', { name: 'Devices' }).element().getBoundingClientRect();
		const panel = sheet.element().querySelector('.panel')!;
		const style = getComputedStyle(panel);
		const inner =
			panel.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
		expect(list.width).toBeGreaterThanOrEqual(inner - 1);

		await userEvent.keyboard('{Escape}');
		await expect.element(sheet).not.toBeInTheDocument();
		await expect
			.element(player.getByRole('button', { name: 'Devices', exact: true }))
			.toHaveFocus();
	});

	it('has no ⋯ for a song playing from a library other than the page\u2019s', async () => {
		controls.libraryId = '99';
		const player = await open();
		await expect.element(player.getByRole('button', { name: 'Pause' })).toBeVisible();
		await expect
			.element(player.getByRole('button', { name: 'Actions for the playing song' }))
			.not.toBeInTheDocument();
		controls.libraryId = '11';
	});

	it('shuffles and steps through the repeat modes', async () => {
		const player = await open();
		await player.getByRole('button', { name: 'Shuffle' }).click();
		expect(fake.player.setShuffle).toHaveBeenCalledWith(true);
		queue.shuffled = true;
		await expect
			.element(player.getByRole('button', { name: 'Shuffle' }))
			.toHaveAttribute('aria-pressed', 'true');
		await player.getByRole('button', { name: 'Shuffle' }).click();
		expect(fake.player.setShuffle).toHaveBeenLastCalledWith(false);

		for (const [mode, next] of [
			['off', 'all'],
			['all', 'one'],
			['one', 'off']
		] as const) {
			queue.repeat = mode;
			await player.getByRole('button', { name: `Repeat ${mode}` }).click();
			expect(fake.player.setRepeat).toHaveBeenLastCalledWith(next);
		}

		queue.queueId = null;
		await expect.element(player.getByRole('button', { name: 'Shuffle' })).toBeDisabled();
		await expect.element(player.getByRole('button', { name: /^Repeat/ })).toBeDisabled();
	});

	it('has the queue’s tabs and Lyrics below its first screen, each tab its own landmark', async () => {
		const player = await open();
		const region = player.element();
		const tabs = page.getByRole('tablist', { name: 'Queue' });
		expect(tabs.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
			region.getBoundingClientRect().bottom
		);
		const switcher = page.getByRole('group', { name: 'Switch queue' });
		expect(switcher.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
			tabs.element().getBoundingClientRect().top
		);
		await switcher.getByRole('button', { name: /^Queues, now/ }).click();
		await expect.element(page.getByRole('group', { name: 'Queues' })).toBeVisible();
		await userEvent.keyboard('{Escape}');
		await expect.element(tabs).toHaveTextContent(/^Queue\s*0\s*History\s*0\s*Lyrics$/);
		await expect.element(page.getByRole('complementary', { name: 'Queue' })).toBeInTheDocument();

		await page.getByRole('tab', { name: 'Lyrics' }).click();
		await expect.element(page.getByRole('complementary', { name: 'Lyrics' })).toBeVisible();
		await expect
			.element(page.getByRole('complementary', { name: 'Queue' }))
			.not.toBeInTheDocument();
		await expect.element(page.getByText('I’m having trouble trying to sleep')).toBeVisible();
	});

	it('follows the song in its lyrics without moving the player', async () => {
		fake.lyrics = {
			kind: 'synced',
			plain: null,
			lines: Array.from({ length: 60 }, (_, i) => ({ startMs: i * 1000, text: `Line ${i}` }))
		};
		const player = await open();
		await page.getByRole('tab', { name: 'Lyrics' }).click();
		await expect
			.element(page.getByRole('button', { name: 'Line 50' }))
			.toHaveAttribute('aria-current', 'true');
		const region = player.element();
		region.scrollTo({ top: 0 });
		await vi.waitFor(() => expect(region.scrollTop).toBe(0));
		const lyrics = page.getByRole('complementary', { name: 'Lyrics' }).element();
		await vi.waitFor(() => expect(lyrics.scrollTop).toBeGreaterThan(1000));
		const before = lyrics.scrollTop;

		controls.position = 10;
		await expect
			.element(page.getByRole('button', { name: 'Line 10' }))
			.toHaveAttribute('aria-current', 'true');
		await vi.waitFor(() => expect(lyrics.scrollTop).toBeLessThan(before / 2));
		expect(region.scrollTop).toBe(0);
	});

	it('scrolls to the tab it is asked for, however often', async () => {
		const player = await open();
		const region = player.element();
		const tabsTop = () =>
			page.getByRole('tablist', { name: 'Queue' }).element().getBoundingClientRect().top;
		const top = region.getBoundingClientRect().top;

		nowPlaying.show('history');
		await expect
			.element(page.getByRole('tab', { name: /History/ }))
			.toHaveAttribute('aria-selected', 'true');
		await vi.waitFor(() => expect(tabsTop() - top).toBeLessThan(region.clientHeight / 4));

		region.scrollTo({ top: 0 });
		await vi.waitFor(() => expect(tabsTop()).toBeGreaterThanOrEqual(top + region.clientHeight));
		nowPlaying.show('history');
		await vi.waitFor(() => expect(tabsTop() - top).toBeLessThan(region.clientHeight / 4));
		expect(fake.navigation.pushState).not.toHaveBeenCalled();
	});

	it('is pulled down from its first screen, and moves with the finger', async () => {
		const player = await open();
		const region = player.element() as HTMLElement;
		region.scrollTo({ top: 0 });
		await vi.waitFor(() => expect(region.scrollTop).toBe(0));
		expect(await pullOn(region, 200)).not.toBe('');
	});

	it('scrolls back, not closes, when a finger moves down from within its queue', async () => {
		const player = await open();
		const region = player.element() as HTMLElement;
		nowPlaying.show('history');
		await vi.waitFor(() => expect(region.scrollTop).toBeGreaterThan(0));
		expect(await pullOn(page.getByRole('tablist', { name: 'Queue' }).element(), 200)).toBe('');
	});

	it('leaves a drag in the Devices sheet to the sheet', async () => {
		const player = await open();
		await player.getByRole('button', { name: 'Devices', exact: true }).click();
		const list = page
			.getByRole('group', { name: 'Devices' })
			.getByRole('list', { name: 'Devices' });
		await expect.element(list).toBeVisible();
		expect(await pullOn(list.element(), 200)).toBe('');
	});
});
