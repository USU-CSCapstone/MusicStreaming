import { page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { ART, ART_THUMB, shell } from '$lib/shell.svelte';
import { tap as touch } from '$lib/test-mouse';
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
	realtime: { connected: true, deviceId: '2', on: () => () => {} },
	playback: {
		elsewhere: false,
		deviceName: 'Desk',
		error: null as string | null,
		libraryId: '11' as string | null,
		thisDevice: '2',
		devices: [] as unknown[],
		state: null as unknown,
		moving: null,
		transfer: vi.fn()
	},
	controls: {
		item: '0',
		playHere: vi.fn(),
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
		setVolume: vi.fn(),
		/** As the real controls say: this fake's player has no library. */
		get libraryId() {
			return (this.remote ? fake.playback.libraryId : null) ?? '';
		}
	}
}));

vi.mock('$app/state', () => ({
	page: { data: { library: { id: '11' } }, url: new URL('https://jewelcase.test/') }
}));
vi.mock('$lib/realtime.svelte', () => ({ realtime: fake.realtime }));
vi.mock('$lib/playback.svelte', () => ({ playback: fake.playback }));
vi.mock('$lib/controls.svelte', () => ({ controls: fake.controls }));
vi.mock('$lib/player.svelte', () => ({ player: fake.player }));
vi.mock('$lib/queue/client.svelte', () => ({ queue: fake.queue }));
// A menu's playlist picker lists playlists: none here, and no request to a server.
vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	listPlaylists: async () => ({ items: [], nextCursor: null, total: 0 })
}));

import { connectivity } from '$lib/connectivity.svelte';

const { default: PlayerBar, META_MIN, META_ROOM, SEEK_MIN } = await import('./PlayerBar.svelte');
const { default: ActionMenu } = await import('../menu/ActionMenu.svelte');
const { marks } = await import('$lib/marks.svelte');

const device = (id: string, name: string, type: string) => ({ id, name, type, connected: true });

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
	fake.playback.transfer.mockClear();
	fake.playback.devices = [
		device('1', 'Desk', 'desktop'),
		device('2', 'Phone', 'phone'),
		device('4', 'Living Room', 'tv')
	];
	fake.playback.state = { status: 'playing', activeDeviceId: '1', itemId: '0' };
	localStorage.clear();
	shell.resizeArt(ART.start);
});

describe('PlayerBar.svelte', () => {
	it('plays here where playback stopped elsewhere, and says why it could not', async () => {
		fake.playback.error = 'Could not play that here.';
		render(PlayerBar);
		await expect.element(page.getByRole('button', { name: 'Play', exact: true })).toBeEnabled();
		await expect.element(page.getByRole('alert')).toHaveTextContent('Could not play that here.');
	});

	it('links the artwork to the album and the artist to the artist', async () => {
		await page.viewport(1280, 800);
		render(PlayerBar);
		const bar = page.getByRole('region', { name: 'Player' });

		await expect
			.element(bar.getByRole('link', { name: 'Open album' }))
			.toHaveAttribute('href', expect.stringMatching(/\/albums\/31$/));
		await expect
			.element(bar.getByRole('link', { name: 'Green Day' }))
			.toHaveAttribute('href', expect.stringMatching(/\/artists\/21$/));
	});

	it('hearts the song playing, in the library it plays from', async () => {
		await page.viewport(1280, 800);
		render(PlayerBar);
		const heart = page.getByRole('region', { name: 'Player' }).getByRole('button', {
			name: 'Like “Brain Stew”'
		});
		await expect.element(heart).toHaveAttribute('aria-pressed', 'false');
	});

	it('sits the heart and ⋯ just after the title and artists, not at the cell\u2019s far edge', async () => {
		// Wide enough that the cell has room to spare.
		await page.viewport(2400, 800);
		render(PlayerBar);
		const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
		await expect.element(page.getByRole('button', { name: /^Like/ })).toBeVisible();
		const gap = parseFloat(getComputedStyle(document.querySelector('.now')!).columnGap);
		expect(rect('.song-actions').left - rect('.meta').right).toBeCloseTo(gap, 0);
		// A cell with room to spare leaves it after the Like and ⋯, not before.
		expect(rect('.now').right - rect('.song-actions').right).toBeGreaterThan(40);
	});

	it('keeps the heart and ⋯ inside the cell, the title cut short, when the title is long', async () => {
		await page.viewport(1280, 800);
		fake.controls.track = {
			...brainStew,
			title: 'A title far longer than the room it is given '.repeat(4)
		};
		render(PlayerBar);
		await expect.element(page.getByRole('button', { name: /^Like/ })).toBeVisible();
		const title = document.querySelector<HTMLElement>('.title')!;
		expect(title.scrollWidth).toBeGreaterThan(title.clientWidth);
		const now = document.querySelector('.now')!.getBoundingClientRect();
		expect(
			document.querySelector('.song-actions')!.getBoundingClientRect().right
		).toBeLessThanOrEqual(now.right);
	});

	it('draws no empty column after the title while the library is not known', async () => {
		await page.viewport(1280, 800);
		fake.playback.libraryId = null;
		render(PlayerBar);
		await expect.element(page.getByText('Brain Stew', { exact: true })).toBeVisible();
		const width = (selector: string) =>
			document.querySelector(selector)!.getBoundingClientRect().width;
		expect(width('.info')).toBe(width('.meta'));
	});

	it('opens the playing song\u2019s actions from a ⋯ named apart from its row\u2019s', async () => {
		await page.viewport(1280, 800);
		render(ActionMenu);
		render(PlayerBar);
		const bar = page.getByRole('region', { name: 'Player' });

		await expect
			.element(bar.getByRole('button', { name: 'Actions for Brain Stew' }))
			.not.toBeInTheDocument();
		await bar.getByRole('button', { name: 'Actions for the playing song' }).click();
		await expect.element(page.getByRole('menuitem', { name: 'Queue next' })).toBeVisible();
	});

	it('likes from the ⋯ in the library the song plays from, when that is the page\u2019s', async () => {
		await page.viewport(1280, 800);
		const like = vi.spyOn(marks, 'like').mockResolvedValue();
		render(ActionMenu);
		render(PlayerBar);
		await page
			.getByRole('region', { name: 'Player' })
			.getByRole('button', { name: 'Actions for the playing song' })
			.click();
		await page.getByRole('menuitem', { name: 'Add to Liked Songs' }).click();
		expect(like).toHaveBeenCalledExactlyOnceWith('11', expect.objectContaining({ id: '41' }), true);
	});

	it('has no ⋯ for a song playing from a library other than the page\u2019s, but still its heart', async () => {
		await page.viewport(1280, 800);
		fake.playback.libraryId = '99';
		render(PlayerBar);
		const bar = page.getByRole('region', { name: 'Player' });
		await expect.element(bar.getByRole('button', { name: /^Like/ })).toBeVisible();
		await expect
			.element(bar.getByRole('button', { name: 'Actions for the playing song' }))
			.not.toBeInTheDocument();
	});

	it('opens the playing song\u2019s actions on a right-click on its artwork, only from the page\u2019s library', async () => {
		await page.viewport(1280, 800);
		// The thumb, in the bar: raised, the artwork stands above the top of the test's page.
		shell.resizeArt(ART_THUMB);
		render(ActionMenu);
		render(PlayerBar);
		const art = page
			.getByRole('region', { name: 'Player' })
			.getByRole('link', { name: 'Open album' });
		await art.click({ button: 'right' });
		await expect.element(page.getByRole('menuitem', { name: 'Queue next' })).toBeVisible();
		await userEvent.keyboard('{Escape}');

		fake.playback.libraryId = '99';
		const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
		art.element().dispatchEvent(menu);
		expect(menu.defaultPrevented).toBe(false);
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
	});

	it('has no heart while the library is not known', async () => {
		await page.viewport(1280, 800);
		fake.playback.libraryId = null;
		render(PlayerBar);
		await expect.element(page.getByRole('button', { name: 'Shuffle' })).toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: /^Like/ })).not.toBeInTheDocument();
	});

	it('cannot play where playback stopped in a library this device does not play', async () => {
		fake.controls.pickable = false;
		render(PlayerBar);
		await expect.element(page.getByRole('button', { name: 'Play', exact: true })).toBeDisabled();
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

	it('a narrow bar keeps the volume, Shuffle and Repeat', async () => {
		await page.viewport(800, 600);
		render(PlayerBar);
		const bar = page.getByRole('region', { name: 'Player' });
		for (const control of [
			bar.getByRole('button', { name: 'Mute' }),
			bar.getByRole('button', { name: 'Shuffle' }),
			bar.getByRole('button', { name: 'Repeat off' })
		]) {
			await expect.element(control).toBeVisible();
		}
	});

	it('shows the volume slider upright above its button while it is hovered or focused', async () => {
		Object.assign(fake.controls, { remote: false, stopped: false, volume: 0.25 });
		// The bar sits at the foot of the window, as in the shell, with room above it.
		document.body.style.paddingTop = '300px';
		onTestFinished(() => {
			document.body.style.paddingTop = '';
		});
		render(PlayerBar);
		const bar = page.getByRole('region', { name: 'Player' });
		const mute = bar.getByRole('button', { name: 'Mute' });
		const slider = bar.getByRole('slider', { name: 'Volume' });
		// Hidden, it is out of the accessibility tree, so it is found by its markup.
		const shown = () =>
			bar
				.element()
				.querySelector('input[aria-label="Volume"]')!
				.checkVisibility({ opacityProperty: true });
		expect(shown()).toBe(false);

		await mute.hover();
		await expect.element(slider).toBeVisible();
		const box = slider.element().getBoundingClientRect();
		const button = mute.element().getBoundingClientRect();
		expect(box.height).toBeGreaterThan(box.width);
		expect(box.bottom).toBeLessThanOrEqual(button.top);
		// Its low end is at the bottom: a press near the bottom sets a low volume.
		await userEvent.click(slider, { position: { x: box.width / 2, y: box.height - 4 } });
		expect(fake.controls.setVolume.mock.lastCall?.[0]).toBeLessThan(0.2);
		// A press sets the level under the pointer, and the bar is filled as far as the volume.
		await userEvent.click(slider, { position: { x: box.width / 2, y: box.height * 0.2 } });
		expect(fake.controls.setVolume.mock.lastCall?.[0]).toBeCloseTo(0.8, 1);
		const fill = getComputedStyle(
			slider.element().parentElement!.querySelector('.bar')!,
			'::after'
		);
		expect(new DOMMatrix(fill.transform).d).toBeCloseTo(0.25);

		await userEvent.unhover(mute);
		await page.getByRole('button', { name: 'Shuffle' }).hover();
		await expect.poll(shown).toBe(false);
		// From the keyboard: the button shows it, and Tab from the button reaches it.
		(mute.element() as HTMLElement).focus();
		await userEvent.tab();
		await userEvent.tab({ shift: true });
		await expect.element(mute).toHaveFocus();
		await expect.element(slider).toBeVisible();
		await userEvent.tab();
		await expect.element(slider).toHaveFocus();

		// Shift+Tab from what follows the bar lands on the slider, which is faded out, not gone.
		const after = document.createElement('button');
		document.body.append(after);
		onTestFinished(() => after.remove());
		after.focus();
		await userEvent.tab({ shift: true });
		await expect.element(slider).toHaveFocus();
		await expect.poll(shown).toBe(true);
	});

	describe('with no hover, the volume slider', () => {
		const tap = async (el: Element) => {
			const { x, y, width, height } = el.getBoundingClientRect();
			await touch(x + width / 2, y + height / 2);
		};
		const shown = () =>
			document
				.querySelector('input[aria-label="Volume"]')!
				.checkVisibility({ opacityProperty: true });

		beforeEach(() => {
			Object.assign(fake.controls, { remote: false, stopped: false, volume: 0.4 });
			document.body.style.paddingTop = '300px';
			onTestFinished(() => {
				document.body.style.paddingTop = '';
			});
		});

		it('opens on a finger\u2019s tap on the speaker without muting, and the next tap mutes', async () => {
			render(PlayerBar);
			const mute = page.getByRole('button', { name: 'Mute' }).element();
			expect(shown()).toBe(false);
			await tap(mute);
			await expect.poll(shown).toBe(true);
			expect(fake.controls.setVolume).not.toHaveBeenCalled();
			await tap(mute);
			await expect.poll(() => fake.controls.setVolume.mock.lastCall?.[0]).toBe(0);
			expect(shown()).toBe(true);
		});

		it('mutes at once for a mouse click', async () => {
			render(PlayerBar);
			await page.getByRole('button', { name: 'Mute' }).click();
			expect(fake.controls.setVolume).toHaveBeenLastCalledWith(0);
		});

		it('closes on a tap elsewhere even where the speaker never took focus', async () => {
			render(PlayerBar);
			const mute = page.getByRole('button', { name: 'Mute' }).element();
			const outside = document.createElement('button');
			document.body.append(outside);
			onTestFinished(() => outside.remove());
			const open = () => document.querySelector('.knob')!.classList.contains('open');

			// A tap on WebKit opens it without focusing the button, so no focusout will close it.
			mute.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
			(mute as HTMLElement).click();
			await expect.poll(open).toBe(true);
			expect(document.activeElement).not.toBe(mute);
			outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
			await expect.poll(open).toBe(false);
		});

		it('closes on a tap elsewhere, on Escape and when focus leaves', async () => {
			render(PlayerBar);
			const mute = page.getByRole('button', { name: 'Mute' }).element();
			const outside = document.createElement('button');
			outside.textContent = 'Elsewhere';
			Object.assign(outside.style, { position: 'fixed', left: '0', top: '0' });
			document.body.append(outside);
			onTestFinished(() => outside.remove());
			// This test's browser hovers and a tap leaves its pointer on the speaker, which would show
			// the slider anyway; what a tap opened is the knob's own state.
			const open = () => document.querySelector('.knob')!.classList.contains('open');

			await tap(mute);
			await expect.poll(open).toBe(true);
			await tap(outside);
			await expect.poll(open).toBe(false);

			await tap(mute);
			await expect.poll(open).toBe(true);
			await userEvent.keyboard('{Escape}');
			await expect.poll(open).toBe(false);

			await tap(mute);
			await expect.poll(open).toBe(true);
			(mute as HTMLElement).focus();
			outside.focus();
			await expect.poll(open).toBe(false);
			expect(fake.controls.setVolume).not.toHaveBeenCalled();
		});
	});

	describe('with the artwork kept large', () => {
		const boxes = (selector: string) =>
			[...document.querySelectorAll(`${selector} > *`)]
				.map((el) => el.getBoundingClientRect())
				.filter((box) => box.width > 0);
		/** The right edge of the furthest child of `selector` that is drawn. */
		const right = (selector: string) => Math.max(...boxes(selector).map((box) => box.right));
		const left = (selector: string) => Math.min(...boxes(selector).map((box) => box.left));
		const width = (selector: string) =>
			document.querySelector(selector)!.getBoundingClientRect().width;

		/** What the bar holds, as plain facts a poll can wait on. */
		function layout() {
			const bar = document.querySelector<HTMLElement>('section.bar')!;
			return {
				seek: width('.wave') >= SEEK_MIN,
				fits: bar.scrollWidth <= bar.clientWidth,
				leftOffCentre: right('.now') <= left('.centre'),
				centreOffRight: right('.centre') <= left('.options'),
				gapKept: left('.options') - right('.centre') >= parseFloat(getComputedStyle(bar).columnGap),
				rightInside: right('.options') <= bar.clientWidth,
				modes: ['Shuffle', 'Repeat off'].every(
					(name) => bar.querySelector(`[aria-label="${name}"]`)!.getBoundingClientRect().width > 0
				),
				volume: width('.knob > button') > 0
			};
		}
		const holds = {
			seek: true,
			modes: true,
			volume: true,
			fits: true,
			leftOffCentre: true,
			centreOffRight: true,
			gapKept: true,
			rightInside: true
		};

		/** Draws the bar `barWidth` wide on a desktop window, with the artwork kept at `kept`. */
		async function drawn(barWidth: number, kept = ART.max) {
			await page.viewport(1280, 800);
			Object.assign(document.body.style, { margin: '0', width: `${barWidth}px` });
			shell.resizeArt(kept);
			fake.controls.track = { ...brainStew, title: 'A title far longer than the room it is given' };
			render(PlayerBar);
			await expect.poll(layout).toEqual(holds);
		}

		afterEach(() => {
			document.body.style.cssText = '';
			connectivity.setWorkOffline(false);
		});

		/**
		 * Says the title gives up only what the bar lacks: it keeps its floor, and is under its room
		 * only where the Seek is down to its minimum (a few px over for the widths measured rounded
		 * up). The widths depend on the fonts, the rule not.
		 */
		async function expectTitleGivesUpOnlyWhatBarLacks() {
			await expect
				.poll(() => ({ title: width('.meta'), seek: width('.wave') }))
				.toSatisfy(
					({ title, seek }: { title: number; seek: number }) =>
						title >= META_MIN && (title >= META_ROOM - 1 || seek <= SEEK_MIN + 6),
					'the title keeps its floor and is under its room only with the Seek at its minimum'
				);
		}

		/** The widths the shell gives the bar: 22px under its window's. */
		const windows = [768, 780, 800, 1000, 1100, 1280];

		it.each([768, 800, 1000, 1100, 1280])(
			'keeps a Seek and overlaps nothing at %ipx',
			async (w) => {
				await page.viewport(w, 800);
				shell.resizeArt(ART.max);
				render(PlayerBar);
				await expect.poll(layout).toEqual(holds);
				expect(shell.artSize, 'the kept size is not overwritten').toBe(ART.max);
			}
		);

		it.each(windows.flatMap((w) => [ART.max, ART.start].map((kept) => [w - 22, kept])))(
			'holds a %ipx bar with the artwork kept at %i, online',
			async (bar, kept) => {
				await drawn(bar, kept);
				expect(shell.artSize).toBe(kept);
				await expectTitleGivesUpOnlyWhatBarLacks();
			}
		);

		it.each([768, 780, 800].flatMap((w) => [ART.max, ART.start].map((kept) => [w - 22, kept])))(
			'draws the thumb in a %ipx bar with the artwork kept at %i, and the title keeps its room',
			async (bar, kept) => {
				await drawn(bar, kept);
				expect(shell.artRaised).toBe(false);
				await expectTitleGivesUpOnlyWhatBarLacks();
			}
		);

		it('keeps the title its room beside a thumb the user chose, at 1100px', async () => {
			await drawn(1100 - 22);
			shell.resizeArt(ART_THUMB);
			expect(shell.artRaised).toBe(false);
			await expect.poll(() => width('.meta')).toBeGreaterThanOrEqual(119);
		});

		it.each(
			[768, 780, 800, 1000].flatMap((w) => [ART.max, ART.start].map((kept) => [w - 22, kept]))
		)('holds a %ipx bar with the artwork kept at %i, offline', async (bar, kept) => {
			connectivity.lose();
			await drawn(bar, kept);
			await expect.element(page.getByRole('status')).toHaveTextContent('Offline');
			await expectTitleGivesUpOnlyWhatBarLacks();
			expect(width('.meta')).toBeLessThanOrEqual(META_ROOM);
		});

		it.each([746, 978])(
			'holds a %ipx bar offline with text wider than this machine draws, as another machine may',
			async (bar) => {
				// As wide as CI's fonts draw this, and some: the bar must keep its gaps there too.
				document.body.style.letterSpacing = '0.15em';
				connectivity.lose();
				await drawn(bar, ART.max);
				await expectTitleGivesUpOnlyWhatBarLacks();
			}
		);

		it('gives the title what the narrowest offline bar has left, more than its floor', async () => {
			connectivity.lose();
			await drawn(768 - 22);
			await expect.poll(() => width('.meta')).toBeGreaterThan(META_MIN);
			expect(width('.meta')).toBeLessThan(META_ROOM);
		});

		it('holds the narrowest bar while working offline', async () => {
			connectivity.setWorkOffline(true);
			await drawn(768 - 22);
			await expect.element(page.getByRole('status')).toHaveTextContent('Working offline');
			await expect.element(page.getByRole('status')).toHaveAttribute('title', 'Working offline');
			await expect.element(page.getByRole('status')).toHaveAccessibleName('Working offline');
		});

		it('keeps the title readable wherever the artwork is raised', async () => {
			for (const w of [1100, 1280]) {
				document.body.style.cssText = `margin:0;width:${w - 22}px`;
				const view = render(PlayerBar);
				await expect.poll(layout).toEqual(holds);
				expect(shell.artRaised, `${w}px`).toBe(true);
				expect(width('.meta'), `${w}px`).toBeGreaterThanOrEqual(META_ROOM - 1);
				view.unmount();
			}
		});

		it('keeps the right cell as wide as its content, so measuring it cannot feed back', async () => {
			await drawn(1700);
			const options = document.querySelector('.options')!.getBoundingClientRect();
			expect(options.left).toBeCloseTo(left('.options'), 0);
			expect(options.right).toBeCloseTo(right('.options'), 0);
		});

		it('draws the thumb where the bar has no room for the artwork, and the artwork when it has', async () => {
			await drawn(768 - 22);
			expect(shell.artRaised).toBe(false);
			const link = page.getByRole('link', { name: 'Open album' });
			expect(link.element().getBoundingClientRect().width).toBe(ART_THUMB);
			await expect
				.element(page.getByRole('separator', { name: 'Resize artwork' }))
				.not.toBeInTheDocument();
			expect([shell.artExpanded, shell.artSize]).toEqual([true, ART.max]);

			document.body.style.cssText = 'margin:0;width:1340px';
			await expect.poll(() => link.element().getBoundingClientRect().width).toBe(ART.max);
			await expect
				.element(page.getByRole('separator', { name: 'Resize artwork' }))
				.toBeInTheDocument();
		});

		it('draws it smaller on a narrow bar, and at the kept size again on a wide one', async () => {
			await drawn(1100 - 22);
			const link = page.getByRole('link', { name: 'Open album' });
			expect(link.element().getBoundingClientRect().width).toBeLessThan(ART.max);
			const handle = page.getByRole('separator', { name: 'Resize artwork' });
			expect(link.element().getBoundingClientRect().width).toBe(shell.artDrawn);
			await expect.element(handle).toHaveAttribute('aria-valuenow', String(shell.artDrawn));
			await expect.element(handle).toHaveAttribute('aria-valuemax', String(shell.artMax));

			document.body.style.cssText = 'margin:0;width:1400px';
			await expect.poll(() => link.element().getBoundingClientRect().width).toBe(ART.max);
		});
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

	describe('Devices', () => {
		const devices = () => page.getByRole('list', { name: 'Devices' });

		it('lists the devices from its button and moves playback from the keyboard', async () => {
			await page.viewport(1280, 800);
			render(PlayerBar);
			const button = page.getByRole('region', { name: 'Player' }).getByRole('button', {
				name: 'Devices',
				exact: true
			});
			await expect.element(button).toHaveAttribute('aria-expanded', 'false');
			await button.click();
			await expect.element(page.getByRole('group', { name: 'Devices' })).toBeVisible();
			await expect.element(devices().getByRole('listitem').nth(0)).toHaveTextContent(/Phone/);
			await expect.element(button).toHaveAttribute('aria-expanded', 'true');
			// Every device fits without a scrollbar.
			const pop = page.getByRole('group', { name: 'Devices' }).element();
			expect(pop.scrollHeight).toBeLessThanOrEqual(pop.clientHeight);

			// Tab stays inside it: this device's Play here, then Living Room's Play there.
			const there = page.getByRole('button', { name: 'Play there, on Living Room' });
			await userEvent.tab();
			await expect.element(page.getByRole('button', { name: 'Play here' })).toHaveFocus();
			await userEvent.tab();
			await expect.element(there).toHaveFocus();
			await userEvent.keyboard('{Enter}');
			expect(fake.playback.transfer).toHaveBeenCalledWith('4');
			await expect.element(devices()).toBeVisible();
		});

		it('leaves an open queue panel open, and closes with its button or Escape', async () => {
			await page.viewport(1280, 800);
			shell.open('queue');
			onTestFinished(() => shell.close());
			render(PlayerBar);
			const button = page.getByRole('button', { name: 'Devices', exact: true });
			await button.click();
			await expect.element(devices()).toBeVisible();
			expect(shell.panel).toBe('queue');

			await button.click();
			await expect.element(devices()).not.toBeInTheDocument();
			await button.click();
			await expect.element(devices()).toBeVisible();
			await userEvent.keyboard('{Escape}');
			await expect.element(devices()).not.toBeInTheDocument();
			await expect.element(button).toHaveFocus();
			expect(shell.panel).toBe('queue');
		});

		it('says the list may be out of date while offline', async () => {
			await page.viewport(1280, 800);
			fake.realtime.connected = false;
			connectivity.lose();
			render(PlayerBar);
			await page.getByRole('button', { name: 'Devices', exact: true }).click();
			await expect.element(page.getByText('Offline, so this may be out of date')).toBeVisible();
		});
	});
});
