import { cdp, page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { TrackSummary } from '$lib/api/types';
import type { LibraryState } from '$lib/catalog/protocol';
import '../../../app.css';

// The shell's one menu, opened by a song's ⋯, with what each item reaches faked at its edge.

const at = vi.hoisted(() => ({
	data: { library: { id: '11' }, tagTypes: [] },
	url: new URL('https://jewelcase.test/songs')
}));
vi.mock('$app/state', () => ({ page: at }));
vi.mock('$app/paths', () => ({
	base: '',
	assets: '',
	asset: (file: string) => file,
	resolve: (path: string, params: Record<string, string> = {}) =>
		path.replace(/\[(\w+)\]/g, (_, key) => params[key]),
	resolveRoute: (path: string) => path,
	match: async () => null
}));
const did = vi.hoisted(() => [] as unknown[][]);
vi.mock('$lib/catalog/client.svelte', () => ({
	catalog: {
		libraries: {
			'11': { onDevice: true, applying: false, indexed: true, downloads: 'ok' } as LibraryState
		},
		changes: 0,
		onChanged: () => () => {},
		changedSince: () => false,
		setStreaming: () => {}
	}
}));
vi.mock('$lib/downloads/downloads.svelte', async (actual) => ({
	...(await actual<typeof import('$lib/downloads/downloads.svelte')>()),
	pin: async (...args: string[]) => void did.push(['pin', ...args]),
	unpin: async (...args: string[]) => void did.push(['unpin', ...args])
}));
vi.mock('$lib/queueing.svelte', () => ({
	addToQueue: async (_what: unknown, _library: string, before: { type: string }) =>
		void did.push(['queue', before.type]),
	startPlacing: () => void did.push(['place'])
}));
vi.mock('$lib/marks.svelte', () => ({
	marks: {
		liked: () => false,
		note: () => {},
		like: async (_l: string, track: TrackSummary, liked: boolean) =>
			void did.push(['like', track.id, liked]),
		hide: async (_l: string, track: TrackSummary, hidden: boolean) =>
			void did.push(['hide', track.id, hidden])
	}
}));
vi.mock('$lib/adding.svelte', async (actual) => ({
	...(await actual<typeof import('$lib/adding.svelte')>()),
	newPlaylist: async (_l: string, details: { title: string }) => {
		did.push(['create', details.title]);
		return { id: 'p2', open: true };
	}
}));
vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	listPlaylists: async () => ({
		items: [{ id: 'p1', libraryId: '11', kind: 'user', title: 'Road Trip', trackCount: 2 }],
		nextCursor: null,
		total: 1
	})
}));

const { actionMenu } = await import('$lib/actions/menu.svelte');
const { trackTarget } = await import('$lib/actions/target');
const { toaster } = await import('$lib/toast.svelte');
const { default: ActionMenu } = await import('./ActionMenu.svelte');
const { default: MoreButton } = await import('./MoreButton.svelte');

const track = (id: string, title: string): TrackSummary =>
	({
		id,
		title,
		artists: [{ id: '21', name: 'Aurora Lane' }],
		album: { id: '31', title: 'Signal', artists: [], image: null },
		availability: 'available',
		liked: false
	}) as unknown as TrackSummary;
const song = track('2', 'Signal Part 2');

const more = (title: string) => page.getByRole('button', { name: `Actions for ${title}` });
const menu = () => page.getByRole('menu', { name: 'Actions for “Signal Part 2”' });
const item = (name: string | RegExp) => page.getByRole('menuitem', { name, exact: true });
const surface = () => document.querySelector<HTMLElement>('[popover]');

/** The menu's host and a ⋯ for `song`, whose Play is `play`. */
function show(play = vi.fn()) {
	render(ActionMenu);
	render(MoreButton, { props: { target: trackTarget(song, play) } });
	return play;
}

beforeEach(async () => {
	await page.viewport(1280, 800);
	did.length = 0;
});

afterEach(() => {
	toaster.dismiss();
	vi.restoreAllMocks();
});

describe('ActionMenu.svelte', () => {
	it('closes the shared menu when its host goes, so the next host does not show it', async () => {
		const host = render(ActionMenu);
		actionMenu.open(trackTarget(song), document.body.appendChild(document.createElement('button')));
		await expect.element(menu()).toBeVisible();

		await host.unmount();
		expect(actionMenu.current).toBeNull();
	});

	it('lists a song’s actions in their groups, starting on the first', async () => {
		show();
		await more('Signal Part 2').click();
		await expect.element(item('Play')).toHaveFocus();
		// Each item's name, and a line where one group ends.
		const shown = [...menu().element().querySelectorAll('hr, [role="menuitem"]')].map((el) =>
			el instanceof HTMLHRElement ? '—' : el.textContent?.trim()
		);
		expect(shown).toEqual([
			'Play',
			'—',
			'Queue next',
			'Queue last',
			'Add to Up Next…',
			'—',
			'Add to Liked Songs',
			'Hide song',
			'—',
			'Download',
			'Remove download',
			'—',
			'Go to album',
			'Go to artist',
			'Copy album link',
			'—',
			'New playlist…',
			'—',
			expect.stringMatching(/^Road Trip/)
		]);
		await expect.element(item('Go to album')).toHaveAttribute('href', '/albums/31');
		await expect.element(item('Go to artist')).toHaveAttribute('href', '/artists/21');
	});

	it.each([
		['Queue next', ['queue', 'manualStart']],
		['Queue last', ['queue', 'manualEnd']],
		['Add to Up Next…', ['place']],
		['Add to Liked Songs', ['like', '2', true]],
		['Hide song', ['hide', '2', true]],
		['Download', ['pin', 'track', '11', '2']],
		['Remove download', ['unpin', 'track', '11', '2']]
	])('runs %s and closes', async (name, done) => {
		show();
		await more('Signal Part 2').click();
		await item(name).click();
		await expect.element(menu()).not.toBeInTheDocument();
		await vi.waitFor(() => expect(did).toEqual([done]));
	});

	it('closes on Back, which may leave the URL as it was (the phone’s player closing)', async () => {
		show();
		await more('Signal Part 2').click();
		await expect.element(menu()).toBeVisible();
		dispatchEvent(new PopStateEvent('popstate'));
		await expect.element(menu()).not.toBeInTheDocument();
	});

	it('plays the song from its Play', async () => {
		const play = show();
		await more('Signal Part 2').click();
		await item('Play').click();
		expect(play).toHaveBeenCalledOnce();
		await expect.element(menu()).not.toBeInTheDocument();
	});

	it('copies the album’s link', async () => {
		const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
		show();
		await more('Signal Part 2').click();
		await item('Copy album link').click();
		await vi.waitFor(() => expect(toaster.current?.message).toBe('Link copied'));
		expect(writeText).toHaveBeenCalledWith(`${location.origin}/albums/31`);
	});

	it('makes a playlist from New playlist…, its title typed into its dialog', async () => {
		show();
		await more('Signal Part 2').click();
		await item('New playlist…').click();
		const details = page.getByRole('dialog', { name: 'New playlist' });
		await expect.element(details.getByRole('textbox', { name: 'Title' })).toHaveFocus();
		await userEvent.keyboard('Road Mix');
		await details.getByRole('button', { name: 'Create' }).click();
		await vi.waitFor(() => expect(did).toEqual([['create', 'Road Mix']]));
		await expect.element(menu()).not.toBeInTheDocument();
	});

	it('keeps the browser’s own menu off the menu, but lets it show in its dialog’s fields', async () => {
		show();
		await more('Signal Part 2').click();
		/** Sends a right-click to `el` and says whether the browser's own menu was stopped. */
		const prevented = (el: Element) => {
			const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
			el.dispatchEvent(e);
			return e.defaultPrevented;
		};
		// Windows sends one as the menu key lifts, to the item with focus.
		expect(prevented(item('Play').element())).toBe(true);
		await item('New playlist…').click();
		const title = page.getByRole('dialog', { name: 'New playlist' }).getByRole('textbox', {
			name: 'Title'
		});
		await expect.element(title).toHaveFocus();
		expect(prevented(title.element())).toBe(false);
	});

	it('closes from its ⋯ pressed again, and gives focus back to it after Escape', async () => {
		show();
		await more('Signal Part 2').click();
		await expect.element(more('Signal Part 2')).toHaveAttribute('aria-expanded', 'true');
		await more('Signal Part 2').click();
		await expect.element(menu()).not.toBeInTheDocument();
		await expect.element(more('Signal Part 2')).toHaveAttribute('aria-expanded', 'false');

		await more('Signal Part 2').click();
		await expect.element(item('Play')).toHaveFocus();
		await userEvent.keyboard('{Escape}');
		await expect.element(menu()).not.toBeInTheDocument();
		await expect.element(more('Signal Part 2')).toHaveFocus();
	});

	it('opens another song’s menu in place of the one open', async () => {
		// Above the other, clear of the menu that opens under it.
		render(MoreButton, { props: { target: trackTarget(track('1', 'Signal Part 1')) } });
		show();
		await more('Signal Part 2').click();
		await expect.element(menu()).toBeVisible();
		await more('Signal Part 1').click();
		await expect
			.element(page.getByRole('menu', { name: 'Actions for “Signal Part 1”' }))
			.toBeVisible();
		await expect.element(menu()).not.toBeInTheDocument();
	});

	it('a phone shows a sheet headed by the song’s artwork, title and artists', async () => {
		await page.viewport(390, 800);
		show();
		await more('Signal Part 2').click();
		await expect.element(menu()).toBeVisible();
		await Promise.all(
			surface()!
				.getAnimations({ subtree: true })
				.map((a) => a.finished)
		);
		const panel = surface()!.querySelector('.panel')!;
		expect(panel.getBoundingClientRect()).toMatchObject({ left: 0, right: 390, bottom: 800 });
		const head = panel.querySelector('.header')!;
		expect(head.textContent).toMatch(/Signal Part 2\s*Aurora Lane/);
		// The artwork is a thumbnail beside the names, which leaves the actions the sheet's room.
		const art = head.querySelector('.art')!.getBoundingClientRect();
		const title = head.querySelector('.title')!.getBoundingClientRect();
		expect(art.width).toBe(48);
		expect(art.height).toBe(48);
		expect(title.left).toBeGreaterThan(art.right);
		expect(head.getBoundingClientRect().height).toBeLessThan(80);
	});

	it('heads nothing beside its anchor on a wider window', async () => {
		show();
		await more('Signal Part 2').click();
		await expect.element(menu()).toBeVisible();
		expect(surface()!.querySelector('.header')).toBeNull();
	});

	it('a hold’s menu beside the finger stays open as it lifts, on a window wider than a phone', async () => {
		render(ActionMenu);
		const target = document.body.appendChild(document.createElement('div'));
		target.style.cssText = 'position:fixed;left:300px;top:100px;width:80px;height:40px';
		// As a hold does, the lift's `touchend` is cancelled, so no mouse events or click follow it.
		target.addEventListener('touchend', (e) => e.preventDefault(), { passive: false });
		const point = { x: 310, y: 110 };
		await cdp().send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
		actionMenu.open(trackTarget(song), point, true);
		await expect.element(menu()).toBeVisible();
		await cdp().send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await new Promise((r) => setTimeout(r, 150));
		expect(actionMenu.current).not.toBeNull();
		await expect.element(menu()).toBeVisible();
		target.remove();
	});
});
