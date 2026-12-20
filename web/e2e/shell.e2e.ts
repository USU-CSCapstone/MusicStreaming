import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { Server } from './server';
import { createUser, expect, login, settle, test } from './test';

// The shell's arrangement: a panel beside the page on a desktop window, over it on a phone.
// Desktop tests run at the configured 1440×900.

/** The player bar. */
const player = (page: Page) => page.getByRole('region', { name: 'Player' });
/** The queue panel. */
const queuePanel = (page: Page) => page.getByRole('complementary', { name: 'Queue' });
/** The page's scroller. */
const main = (page: Page) => page.locator('main');

/** Opens the queue panel from the player bar, and gives its box once it has slid in. */
async function openQueue(page: Page) {
	await player(page).getByRole('button', { name: 'Queue' }).click();
	await expect(queuePanel(page)).toBeVisible();
	await settle(page);
	return (await queuePanel(page).boundingBox())!;
}

/** A playlist of the album Signal `times` times: long enough to scroll. */
async function longMix(server: Server, times = 15) {
	const made = await server.api(`/libraries/${server.ids.library}/playlists`, {
		method: 'POST',
		body: {
			title: 'Long Mix',
			items: Array.from({ length: times }, () => ({ type: 'album', id: server.ids.albums.Signal }))
		}
	});
	return made.id as string;
}

/** Where the page's content ends: its box less its padding, which keeps clear of the panel. */
const contentEnd = (page: Page) =>
	main(page).evaluate(
		(el) => el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight)
	);

test('the queue narrows the page’s room, which still runs under it', async ({ page }) => {
	await page.goto('/albums');
	await expect(page.getByRole('heading', { level: 1, name: 'Albums' })).toBeVisible();
	const before = (await main(page).boundingBox())!;
	const roomBefore = await contentEnd(page);

	const panel = await openQueue(page);
	const after = (await main(page).boundingBox())!;

	// The page still spans the window; its content gives way by the panel's default 360px, the
	// gap before it included, and ends clear of the panel.
	expect(after).toEqual(before);
	expect(roomBefore - (await contentEnd(page))).toBe(360);
	expect(await contentEnd(page)).toBeLessThanOrEqual(panel.x);
});

test('a resized panel stays resized', async ({ page }) => {
	await page.goto('/albums');
	const panel = await openQueue(page);
	const edge = (await page.getByRole('separator', { name: 'Resize panel' }).boundingBox())!;
	const [x, y] = [edge.x + edge.width / 2, edge.y + edge.height / 2];

	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x - 100, y, { steps: 5 });
	await page.mouse.up();
	await expect
		.poll(async () => (await queuePanel(page).boundingBox())!.width)
		.toBe(panel.width + 100);

	await page.reload();
	expect((await openQueue(page)).width).toBe(panel.width + 100);
});

test('the player’s controls share a row', async ({ page, server }) => {
	await page.goto(`/albums/${server.ids.albums.Signal}`);
	await main(page).getByRole('button', { name: 'Play', exact: true }).click();
	await expect(player(page).getByText('Signal Part 1')).toBeVisible();
	// The raised artwork stands above the row; it is the thumb that shares it.
	await player(page).getByRole('separator', { name: 'Resize artwork' }).press('Home');
	const bar = (await player(page).boundingBox())!;

	const controls = [
		player(page).getByRole('link', { name: 'Open album' }),
		player(page).getByRole('button', { name: 'Previous' }),
		player(page).getByRole('button', { name: 'Pause' }),
		player(page).getByRole('slider', { name: 'Seek' }),
		player(page).getByRole('button', { name: 'Shuffle' }),
		player(page).getByRole('button', { name: 'Queue' }),
		player(page).getByRole('button', { name: 'Mute' })
	];
	for (const control of controls) {
		const box = (await control.boundingBox())!;
		expect(Math.abs(box.y + box.height / 2 - (bar.y + bar.height / 2))).toBeLessThan(2);
	}
	// The transport, the times and the waveform, as wide as the waveform allows and in the middle.
	const centre = (await player(page).locator('.centre').boundingBox())!;
	expect((await controls[3].boundingBox())!.width).toBe(440);
	expect(Math.abs(centre.x + centre.width / 2 - (bar.x + bar.width / 2))).toBeLessThan(2);
});

test('the player links to what is playing', async ({ page, server }) => {
	await page.goto(`/albums/${server.ids.albums.Signal}`);
	await main(page).getByRole('button', { name: 'Play', exact: true }).click();
	await expect(player(page).getByText('Signal Part 1')).toBeVisible();

	await player(page).getByRole('link', { name: 'Aurora Lane' }).click();
	await expect(page).toHaveURL(new RegExp(`/artists/${server.ids.artists['Aurora Lane']}$`));

	await player(page).getByRole('separator', { name: 'Resize artwork' }).press('Home');
	await player(page).getByRole('link', { name: 'Open album' }).click();
	await expect(page).toHaveURL(new RegExp(`/albums/${server.ids.albums.Signal}$`));

	await player(page).getByRole('separator', { name: 'Resize artwork' }).press('ArrowUp');
	await player(page).getByRole('link', { name: 'Aurora Lane' }).click();
	await player(page).getByRole('link', { name: 'Open album' }).click();
	await expect(page).toHaveURL(new RegExp(`/albums/${server.ids.albums.Signal}$`));
});

test('the largest artwork gives way on a narrow window, and the bar holds', async ({
	page,
	server
}) => {
	await page.addInitScript(() => localStorage.setItem('jewelcase.shell.art', '340'));
	for (const width of [768, 800, 1000, 1100]) {
		await page.setViewportSize({ width, height: 800 });
		await page.goto(`/albums/${server.ids.albums.Signal}`);
		await main(page).getByRole('button', { name: 'Play', exact: true }).click();
		const art = player(page).getByRole('link', { name: 'Open album' });
		await expect(art).toBeVisible();
		await settle(page);

		const drawn = (await art.boundingBox())!.width;
		expect(drawn, `${width}px`).toBeLessThan(340);
		await expectThumbOrRoom(page, drawn, width);
		await expectBarHolds(page, `${width}px`);
	}
});

/**
 * Says the bar keeps a Seek of 120px, Shuffle, Repeat and the volume's button,
 * with the centre at least the column gap from the right cell and nothing overflowing.
 */
async function expectBarHolds(page: Page, label: string) {
	// The bar lays out again as the status line and the artwork's limit follow what changed (going
	// offline, a resize): what is checked is where it comes to rest, not a frame on the way there.
	await expect
		.poll(
			async () => {
				const room = await barRoom(page);
				return {
					seek: room.seek >= 120,
					gap: room.gap >= room.columnGap,
					overflow: room.overflow <= 0,
					volume: room.volume > 0
				};
			},
			{ message: label }
		)
		.toEqual({ seek: true, gap: true, overflow: true, volume: true });
	await expect(player(page).getByRole('button', { name: 'Shuffle' }), label).toBeVisible();
	await expect(player(page).getByRole('button', { name: /^Repeat/ }), label).toBeVisible();
}

/**
 * Says the artwork is the 48px thumb with nothing to resize, or raised with at least 96px, and the
 * title gives up only what the bar lacks: it keeps its 40px floor, and is under its 120px room
 * only where the Seek is down to its 120px minimum. The widths depend on the fonts, the rule not.
 */
async function expectThumbOrRoom(page: Page, drawn: number, width: number) {
	const resize = player(page).getByRole('separator', { name: 'Resize artwork' });
	if (drawn === 48) {
		await expect(resize, `${width}px`).toHaveCount(0);
		await expect(player(page).getByRole('button', { name: /Shrink|Enlarge/ })).toHaveCount(0);
	} else {
		expect(drawn, `${width}px`).toBeGreaterThanOrEqual(96);
	}
	const title = (await player(page).locator('.meta').boundingBox())!.width;
	const seek = (await player(page).locator('.centre > .wave').boundingBox())!.width;
	expect(title, `${width}px title`).toBeGreaterThanOrEqual(40);
	if (title < 119)
		expect(seek, `${width}px seek, with the title at ${title}px`).toBeLessThanOrEqual(126);
}

/**
 * What the player bar's cells leave: the Seek's and the volume button's widths, and the gap from
 * the centre to the right cell beside the gap the bar's columns ask for.
 */
function barRoom(page: Page) {
	return player(page).evaluate((bar) => {
		const edge = (selector: string, side: 'left' | 'right') => {
			const boxes = [...bar.querySelectorAll(`${selector} > *`)]
				.map((el) => el.getBoundingClientRect())
				.filter((box) => box.width > 0);
			return side === 'left'
				? Math.min(...boxes.map((box) => box.left))
				: Math.max(...boxes.map((box) => box.right));
		};
		return {
			seek: bar.querySelector('.wave')!.getBoundingClientRect().width,
			volume: bar.querySelector('.knob > button')!.getBoundingClientRect().width,
			gap: edge('.options', 'left') - edge('.centre', 'right'),
			columnGap: parseFloat(getComputedStyle(bar).columnGap),
			overflow: bar.scrollWidth - bar.clientWidth
		};
	});
}

test('offline, the bar holds at the narrowest windows with the artwork kept large or small', async ({
	page,
	server
}) => {
	// The audio element that last played, to see when it holds the whole song.
	await page.addInitScript(() => {
		const play = HTMLMediaElement.prototype.play;
		HTMLMediaElement.prototype.play = function () {
			(window as unknown as { audio?: HTMLMediaElement }).audio = this;
			return play.call(this);
		};
	});
	for (const kept of [340, 172]) {
		for (const width of [768, 780, 800, 1000]) {
			await page.setViewportSize({ width, height: 800 });
			await page.goto('/');
			await page.evaluate((px) => localStorage.setItem('jewelcase.shell.art', String(px)), kept);
			await page.goto(`/albums/${server.ids.albums.Signal}`);
			await main(page).getByRole('button', { name: 'Play', exact: true }).click();
			await expect(player(page).getByRole('link', { name: 'Open album' })).toBeVisible();
			// The whole song loaded: a load the connection cuts stops the player, and the bar then
			// shows the account's playback, whose song offline it cannot name.
			await expect(player(page).getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
			await expect
				.poll(() =>
					page.evaluate(() => {
						const audio = (window as unknown as { audio?: HTMLMediaElement }).audio;
						const { buffered, duration } = audio ?? {};
						return !!buffered?.length && buffered.end(buffered.length - 1) >= duration! - 0.1;
					})
				)
				.toBe(true);
			await page.context().setOffline(true);
			await expect(player(page).getByRole('status')).toHaveText('Offline');
			await settle(page);

			const label = `${width}px, kept ${kept}`;
			await expectBarHolds(page, label);
			const drawn = (await player(page).getByRole('link', { name: 'Open album' }).boundingBox())!;
			await expectThumbOrRoom(page, drawn.width, width);
			await page.context().setOffline(false);
		}
	}
});

/** Scrolls `el` into view and says whether what is drawn at its centre is it, or in it. */
function reachable(el: import('@playwright/test').Locator) {
	return el.evaluate((node) => {
		node.scrollIntoView({ block: 'nearest' });
		const box = node.getBoundingClientRect();
		const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
		return hit !== null && node.contains(hit);
	});
}

for (const [name, sidebar] of [
	['the rail', 56],
	['a wide sidebar', 248]
] as const) {
	for (const [width, height] of [
		[1440, 900],
		[1280, 720]
	]) {
		test(`the big artwork covers nothing beside ${name} at ${width}×${height}`, async ({
			page,
			server
		}) => {
			await page.setViewportSize({ width, height });
			await page.addInitScript(
				([width]) => {
					localStorage.setItem('jewelcase.shell.sidebar', String(width));
					localStorage.setItem('jewelcase.shell.art', '340');
				},
				[sidebar]
			);
			await page.goto(`/playlists/${await longMix(server)}`);
			await main(page).getByRole('button', { name: 'Play', exact: true }).click();
			const art = player(page).getByRole('link', { name: 'Open album' });
			await expect(art).toBeVisible();
			await settle(page);
			await main(page).evaluate((el) => el.scrollTo(0, el.scrollHeight));
			await settle(page);

			const under = (await art.boundingBox())!;
			// Raised at the kept size, or at 1280 smaller where the Like and ⋯ leave less room.
			if (width === 1440) expect(under.height).toBe(340);
			else {
				expect(under.height).toBeGreaterThanOrEqual(96);
				expect(under.height).toBeLessThanOrEqual(340);
			}
			const nav = page.getByRole('navigation', { name: 'Library' });
			const links = await nav.getByRole('link').all();
			const covered = [...links, ...(await main(page).locator('.track').all())];
			// What the sidebar scrolls out of sight is not under the artwork; it is reached below.
			const sidebarBox = (await nav.boundingBox())!;
			for (const el of covered) {
				const box = await el.boundingBox();
				if (!box || box.y + box.height < 0) continue;
				if (links.includes(el) && box.y + box.height > sidebarBox.y + sidebarBox.height) continue;
				const overlaps =
					box.x < under.x + under.width &&
					box.x + box.width > under.x &&
					box.y < under.y + under.height &&
					box.y + box.height > under.y;
				expect(overlaps, await el.innerText()).toBe(false);
			}
			expect(covered.length).toBeGreaterThan(15);
			// A sidebar runs down to the player bar, the artwork on its foot;
			// the rail is only as tall as its content.
			const chrome = (await page.locator('.sidebar.chrome').boundingBox())!;
			const bar = (await player(page).boundingBox())!;
			if (sidebar > 56)
				expect(Math.abs(chrome.y + chrome.height - (bar.y - 10))).toBeLessThanOrEqual(1);
			else expect(chrome.y + chrome.height).toBeLessThanOrEqual(under.y);

			// Every control of the sidebar can be reached, by scrolling it if it is short: it is a
			// scroller, not a box that only clips.
			expect(await nav.evaluate((el) => getComputedStyle(el).overflowY)).toBe('auto');
			await expect(links.at(-1)!).toBeVisible();
			for (const el of [...links, ...(await nav.getByRole('button').all())]) {
				const label = (await el.getAttribute('aria-label')) ?? (await el.innerText());
				expect(await reachable(el), label).toBe(true);
			}
		});
	}
}

/** The phone's tab bar. */
const phoneTabs = (page: Page) => page.getByRole('navigation', { name: 'Tabs' });

test('on a phone, Library leads to Genres', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/');
	await expect(phoneTabs(page).getByRole('link', { name: 'Home' })).toHaveAttribute(
		'aria-current',
		'page'
	);
	await phoneTabs(page).getByRole('link', { name: 'Library' }).click();
	await expect(page).toHaveURL(/\/library$/);
	await expect(main(page).getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
	await expect(phoneTabs(page).getByRole('link', { name: 'Library' })).toHaveAttribute(
		'aria-current',
		'page'
	);

	await main(page).getByRole('link', { name: 'Genres' }).click();
	await expect(page.getByRole('heading', { level: 1, name: 'Genres' })).toBeVisible();
	// Still inside Library.
	await expect(phoneTabs(page).getByRole('link', { name: 'Library' })).toHaveAttribute(
		'aria-current',
		'page'
	);
});

test('on a phone, the avatar tab leads to a playlist', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/');
	await phoneTabs(page).getByRole('link', { name: 'Account: owner' }).click();
	await expect(page).toHaveURL(/\/me$/);
	await expect(main(page).getByRole('heading', { level: 1, name: 'owner' })).toBeVisible();
	await expect(main(page).getByRole('link', { name: 'Settings' })).toHaveAttribute(
		'href',
		'/settings'
	);

	await main(page).getByRole('link', { name: 'Liked Songs' }).click();
	await expect(page).toHaveURL(/\/playlists\/[^/]+$/);
	await expect(main(page).getByRole('heading', { level: 1, name: 'Liked Songs' })).toBeVisible();
});

/** The phone's player. */
const nowPlaying = (page: Page) => page.getByRole('region', { name: 'Now playing' });

/** Plays the album on a phone of `width`×`height` and opens the phone's player from the mini-player. */
async function openPhonePlayer(page: Page, server: Server, width = 390, height = 844) {
	await page.setViewportSize({ width, height });
	await page.goto(`/albums/${server.ids.albums.Signal}`);
	await main(page).getByRole('button', { name: 'Play', exact: true }).click();
	await expect(player(page).getByText('Signal Part 1')).toBeVisible();
	await player(page).getByRole('button', { name: 'Expand' }).click();
	await expect(nowPlaying(page)).toBeVisible();
	await settle(page);
}

test('Back closes the phone’s player', async ({ page, server }) => {
	const album = new RegExp(`/albums/${server.ids.albums.Signal}$`);
	await openPhonePlayer(page, server);
	await expect(page).toHaveURL(album);
	await expect(nowPlaying(page)).toBeFocused();
	// What it covers cannot be reached either.
	for (const covered of [
		main(page).getByRole('button', { name: 'Play', exact: true }),
		player(page).getByRole('button', { name: 'Expand' })
	]) {
		await covered.focus();
		await expect(covered).not.toBeFocused();
	}

	await page.goBack();
	await expect(nowPlaying(page)).toBeHidden();
	await expect(page).toHaveURL(album);
	await expect(main(page).getByRole('heading', { level: 1, name: 'Signal' })).toBeVisible();
	await expect(player(page).getByRole('button', { name: 'Expand' })).toBeFocused();

	// A tab, and a link in the player, close it and leave no entry for it: Back goes to the album.
	const tabs = page.getByRole('navigation', { name: 'Tabs' });
	for (const [go, to] of [
		[() => tabs.getByRole('link', { name: 'Library' }), /\/library$/],
		[
			() => nowPlaying(page).getByRole('link', { name: 'Aurora Lane' }),
			new RegExp(`/artists/${server.ids.artists['Aurora Lane']}$`)
		]
	] as const) {
		await player(page).getByRole('button', { name: 'Expand' }).click();
		await expect(nowPlaying(page)).toBeVisible();
		await go().click();
		await expect(page).toHaveURL(to);
		await expect(nowPlaying(page)).toBeHidden();
		await page.goBack();
		await expect(page).toHaveURL(album);
		await expect(nowPlaying(page)).toBeHidden();
	}
});

test('Back with Devices open in the phone’s player closes both', async ({ page, server }) => {
	const album = new RegExp(`/albums/${server.ids.albums.Signal}$`);
	await openPhonePlayer(page, server);
	await nowPlaying(page).getByRole('button', { name: 'Devices', exact: true }).click();
	const devices = page.getByRole('group', { name: 'Devices' });
	await expect(devices).toBeVisible();

	await page.goBack();
	await expect(devices).toBeHidden();
	await expect(nowPlaying(page)).toBeHidden();
	await expect(page).toHaveURL(album);
	// One Back was all it took: the page is as it was, the player can be opened again.
	await player(page).getByRole('button', { name: 'Expand' }).click();
	await expect(nowPlaying(page)).toBeVisible();
	await expect(devices).toBeHidden();
});

test.describe('on a touch screen', () => {
	test.use({ hasTouch: true });

	test('a pull down on the phone’s player closes it, and one too short or upward leaves it', async ({
		page,
		server
	}) => {
		const album = new RegExp(`/albums/${server.ids.albums.Signal}$`);
		await openPhonePlayer(page, server);
		const cdp = await page.context().newCDPSession(page);
		const art = (await nowPlaying(page).getByRole('link', { name: 'Open album' }).boundingBox())!;
		const x = art.x + art.width / 2;
		const y = art.y + art.height / 3;
		/** A finger down on the artwork, moved `dy` in steps, then lifted. */
		async function stroke(dy: number) {
			const at = (by: number) => [{ x, y: y + by }];
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
			for (let i = 1; i <= 8; i++) {
				await cdp.send('Input.dispatchTouchEvent', {
					type: 'touchMove',
					touchPoints: at((dy * i) / 8)
				});
				await page.waitForTimeout(16);
			}
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		}

		// Short of the threshold, slowly: it slides back, still open, on the album's page.
		const sheet = nowPlaying(page).locator('..');
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
		for (let by = 10; by <= 60; by += 10) {
			await cdp.send('Input.dispatchTouchEvent', {
				type: 'touchMove',
				touchPoints: [{ x, y: y + by }]
			});
			await page.waitForTimeout(60);
		}
		// It follows the finger, under the tab bar, which stays over it.
		await expect(sheet).toHaveCSS('translate', '0px 60px');
		const tabs = page.getByRole('navigation', { name: 'Tabs' });
		const bar = (await tabs.boundingBox())!;
		const hit = await page.evaluate(
			([hx, hy]) => document.elementFromPoint(hx, hy)?.closest('nav')?.getAttribute('aria-label'),
			[bar.x + 4, bar.y + 4]
		);
		expect(hit).toBe('Tabs');
		await page.waitForTimeout(300);
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await expect(sheet).not.toHaveAttribute('style', /translate/);
		await expect(nowPlaying(page)).toBeVisible();

		// Upward, it scrolls toward the queue instead, and the player stays.
		await stroke(-200);
		await expect.poll(() => nowPlaying(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
		await expect(nowPlaying(page)).toBeVisible();
		await nowPlaying(page).evaluate((el) => el.scrollTo({ top: 0 }));
		await settle(page);

		// Far enough down, it closes to the mini-player, which leaves no entry behind.
		await stroke(260);
		await expect(nowPlaying(page)).toBeHidden();
		await expect(page).toHaveURL(album);
		await expect(player(page).getByRole('button', { name: 'Expand' })).toBeVisible();
		await page.goBack();
		await expect(page).not.toHaveURL(album);
	});

	test('the playing song’s ⋯ in the phone’s player opens its sheet, and Back closes the sheet with the player', async ({
		page,
		context,
		server
	}) => {
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		const album = `/albums/${server.ids.albums.Signal}`;
		await openPhonePlayer(page, server);
		const more = nowPlaying(page).getByRole('button', { name: 'Actions for the playing song' });
		const menu = page.getByRole('menu', { name: 'Actions for “Signal Part 1”' });

		// The sheet is mounted outside what the open player makes inert, so it can be used.
		await more.tap();
		await menu.getByRole('menuitem', { name: 'Copy album link' }).tap();
		await expect(page.getByRole('status').filter({ hasText: 'Link copied' })).toBeVisible();
		const origin = new URL(page.url()).origin;
		expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${origin}${album}`);
		await expect(menu).toBeHidden();
		await expect(nowPlaying(page)).toBeVisible();

		// Back closes the player, and the sheet opened over it goes too rather than acting on a
		// player no longer there.
		await more.tap();
		await expect(menu).toBeVisible();
		await page.goBack();
		await expect(nowPlaying(page)).toBeHidden();
		await expect(page).toHaveURL(new RegExp(`${album}$`));
		await expect(menu).toBeHidden();
	});
});

test('a player closed by a refresh of the page’s data is not found open again by Back or a tab', async ({
	browser,
	server
}) => {
	const user = await createUser(server, [server.ids.library]);
	const context = await browser.newContext({ baseURL: server.url });
	try {
		const page = await context.newPage();
		await login(page, server.url, user.username, user.password);
		await openPhonePlayer(page, server);
		const album = new RegExp(`/albums/${server.ids.albums.Signal}$`);

		// A change of role loads the page's data again, which closes the player where it stands.
		await server.api(`/admin/users/${user.id}/role`, {
			method: 'PUT',
			body: { role: 'admin', password: server.password }
		});
		await expect(nowPlaying(page)).toBeHidden();

		await player(page).getByRole('button', { name: 'Expand' }).click();
		await expect(nowPlaying(page)).toBeVisible();
		await page.goBack();
		await expect(nowPlaying(page)).toBeHidden();
		await expect(page).toHaveURL(album);
		await settle(page);

		await player(page).getByRole('button', { name: 'Expand' }).click();
		await expect(nowPlaying(page)).toBeVisible();
		await page
			.getByRole('navigation', { name: 'Tabs' })
			.getByRole('link', { name: 'Library' })
			.click();
		await expect(page).toHaveURL(/\/library$/);
		await expect(nowPlaying(page)).toBeHidden();
	} finally {
		await context.close();
	}
});

test('a window that grows past a phone’s closes the phone’s player', async ({ page, server }) => {
	await openPhonePlayer(page, server);
	await page.setViewportSize({ width: 1000, height: 844 });
	await expect(nowPlaying(page)).toBeHidden();
	await expect(player(page).getByRole('button', { name: 'Queue' })).toBeVisible();
	await settle(page);

	// Its history entry went with it: back at a phone's width it is not open again.
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(player(page).getByRole('button', { name: 'Expand' })).toBeVisible();
	await settle(page);
	await expect(nowPlaying(page)).toBeHidden();
});

test('the phone’s player starts with the artwork', async ({ page, server }) => {
	for (const [width, height] of [
		[360, 640],
		[390, 844],
		[430, 932],
		[667, 375]
	]) {
		const size = `${width}×${height}`;
		await openPhonePlayer(page, server, width, height);
		const shown = nowPlaying(page);
		const box = (await shown.boundingBox())!;
		const art = (await shown.getByRole('link', { name: 'Open album' }).boundingBox())!;

		// Over the page and the mini-player, down to the tab bar, which stays.
		const bar = (await page.getByRole('navigation', { name: 'Tabs' }).boundingBox())!;
		expect(box.y, size).toBeLessThanOrEqual((await main(page).boundingBox())!.y);
		expect(Math.abs(box.y + box.height - bar.y), size).toBeLessThan(1);
		expect(bar.y + bar.height, size).toBeLessThanOrEqual(height);

		// Nothing is drawn above the artwork, and every control is on the first screen.
		const drawn = await shown.evaluate((region) =>
			[...region.querySelectorAll('.screen :is(a, button, span, svg, img, [role="slider"])')]
				.map((el) => el.getBoundingClientRect())
				.filter((r) => r.width > 0 && r.height > 0)
				.map((r) => ({ top: r.top, bottom: r.bottom, left: r.left, right: r.right }))
		);
		expect(Math.min(...drawn.map((r) => r.top)), size).toBe(art.y);
		for (const r of drawn) {
			expect(r.bottom, size).toBeLessThanOrEqual(box.y + box.height);
			expect(r.left, size).toBeGreaterThanOrEqual(box.x);
			expect(r.right, size).toBeLessThanOrEqual(box.x + box.width);
		}
		expect(art.width, size).toBeGreaterThanOrEqual(Math.min(width, height) / 3);
		for (const name of ['Shuffle', 'Previous', 'Pause', 'Next', 'Devices']) {
			await expect(shown.getByRole('button', { name, exact: true }), size).toBeInViewport();
		}
		// Repeat by any mode: the account's mode is whatever an earlier test in the worker left.
		await expect(shown.getByRole('button', { name: /^Repeat/ }), size).toBeInViewport();
		await expect(shown.getByRole('slider', { name: 'Seek' }), size).toBeInViewport();

		// The tabs start below the first screen and fill the second.
		const tablist = shown.getByRole('tablist', { name: 'Queue' });
		expect((await tablist.boundingBox())!.y, size).toBeGreaterThanOrEqual(box.y + box.height);
		await tablist.getByRole('tab', { name: 'Lyrics' }).click();
		await settle(page);
		const area = (await tablist.locator('xpath=../..').boundingBox())!;
		expect(Math.abs(area.y - box.y), size).toBeLessThan(1);
		expect(Math.abs(area.height - box.height), size).toBeLessThan(1);
		await expect(page.getByRole('complementary', { name: 'Lyrics' }), size).toBeInViewport();
		expect(await shown.evaluate((el) => el.scrollWidth <= el.clientWidth), size).toBe(true);
		await page.goBack();
		await expect(shown, size).toBeHidden();
	}
});

test('the page under the phone’s player keeps its place', async ({ page, server }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`/playlists/${await longMix(server, 30)}`);
	await main(page).getByRole('button', { name: 'Play', exact: true }).click();
	const expand = player(page).getByRole('button', { name: 'Expand' });
	await expect(expand).toBeVisible();
	await settle(page);
	await main(page).evaluate((el) => el.scrollTo(0, 600));
	await settle(page);
	const scrolled = () => main(page).evaluate((el) => el.scrollTop);
	const place = await scrolled();
	expect(place).toBe(600);
	await expand.click();
	await expect(nowPlaying(page)).toBeVisible();

	// Scrolling the player past either end goes no further.
	const box = (await nowPlaying(page).boundingBox())!;
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	for (const dy of [-2000, 3000, 3000]) {
		await page.mouse.wheel(0, dy);
		await settle(page);
	}
	expect(await scrolled()).toBe(place);
	await expect(page.getByRole('tablist', { name: 'Queue' })).toBeInViewport();

	await page.goBack();
	await expect(nowPlaying(page)).toBeHidden();
	expect(await scrolled()).toBe(place);
});

test('opening the queue keeps your place', async ({ page, server }) => {
	await page.goto(`/playlists/${await longMix(server)}`);
	const row = main(page).locator('.track').nth(30);
	await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
	const before = (await row.boundingBox())!;

	await openQueue(page);

	// The narrower page lays out taller above the row, and the scroll follows it.
	expect(Math.abs((await row.boundingBox())!.y - before.y)).toBeLessThan(2);
});

test('artwork loads as it scrolls into view, with the queue open', async ({ device }) => {
	// A server of its own, as the cover is added to its files for the scanner to find.
	const { page, server } = device;
	await page.setViewportSize({ width: 1440, height: 900 });
	const cover = join(server.home, 'music/Aurora Lane/Signal/cover.jpg');
	execFileSync('ffmpeg', [
		'-v',
		'error',
		'-y',
		'-f',
		'lavfi',
		'-i',
		'color=c=red:s=64x64',
		'-frames:v',
		'1',
		cover
	]);
	await expect
		.poll(
			async () =>
				(await server.api(`/libraries/${server.ids.library}/albums/${server.ids.albums.Signal}`))
					.image
		)
		.toBeTruthy();
	await page.goto(`/playlists/${await longMix(server, 80)}`);
	await openQueue(page);
	const art = main(page).locator('.track').last().locator('img.loaded');
	await expect(art).toHaveCount(0);

	await main(page)
		.locator('.track')
		.last()
		.evaluate((el) => el.scrollIntoView({ block: 'center' }));

	await expect(art).toHaveCount(1);
});

test('a narrow sidebar is a rail', async ({ page }) => {
	await page.goto('/albums');
	const sidebar = page.getByRole('navigation', { name: 'Library' });
	// The floating bar the navigation sits in, whose width is the column's.
	const bar = sidebar.locator('xpath=../..');
	const edge = page.getByRole('separator', { name: 'Resize sidebar' });
	const wide = (await bar.boundingBox())!;
	expect(wide.width).toBe(248);
	await expect(sidebar.getByText('Your playlists')).toBeVisible();

	const box = (await edge.boundingBox())!;
	const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x - 200, y, { steps: 5 });
	await page.mouse.up();

	// Only as tall as its content, and every link is still there by name.
	await expect.poll(async () => (await bar.boundingBox())!.width).toBe(56);
	expect((await bar.boundingBox())!.height).toBeLessThan(wide.height - 100);
	await expect(sidebar.getByRole('link', { name: 'Albums' })).toBeVisible();
	await expect(sidebar.getByRole('link', { name: 'Liked Songs' })).toBeVisible();

	await page.reload();
	await expect.poll(async () => (await bar.boundingBox())!.width).toBe(56);

	const back = (await page.getByRole('separator', { name: 'Resize sidebar' }).boundingBox())!;
	await page.mouse.move(back.x + back.width / 2, y);
	await page.mouse.down();
	await page.mouse.move(back.x + back.width / 2 + 200, y, { steps: 5 });
	await page.mouse.up();
	await expect.poll(async () => (await bar.boundingBox())!.width).toBe(256);
	await expect(sidebar.getByText('Your playlists')).toBeVisible();
});
