import { page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { TrackSummary } from '$lib/api/types';
import type { TrackSort } from '$lib/sorting';
import { player } from '$lib/player.svelte';
import ActionMenu from './menu/ActionMenu.svelte';
import TrackList from './TrackList.svelte';

// A menu's playlist picker lists playlists: none here, and no request to a server.
vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	listPlaylists: async () => ({ items: [], nextCursor: null, total: 0 })
}));

const track = (id: string, title: string): TrackSummary => ({
	id,
	title,
	artists: [{ id: '21', name: 'Aurora Lane' }],
	album: { id: '31', title: 'Signal', artists: [], image: null },
	discNumber: 1,
	trackNumber: Number(id),
	durationUs: 2_000_000,
	releaseDate: '2023',
	tags: {},
	explicit: false,
	audio: { codec: 'flac', lossless: true },
	availability: 'available',
	sortKeys: { title: title.toLowerCase(), artist: 'aurora lane', album: 'signal' },
	liked: false
});
const tracks = [track('1', 'Signal Part 1'), track('2', 'Signal Part 2')];

const heading = (name: string | RegExp) => page.getByRole('button', { name });

describe('TrackList.svelte header', () => {
	beforeEach(async () => {
		await page.viewport(1280, 800);
	});

	it('heads every column, and a click steps its sort', async () => {
		const onsort = vi.fn<(sort: TrackSort) => void>();
		const list = render(TrackList, { tracks, onsort });
		for (const name of ['Title', 'Artist', 'Album', 'Year']) {
			await expect.element(heading(name)).toBeVisible();
		}
		await expect.element(heading('Duration')).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Date added' })).not.toBeInTheDocument();

		await heading('Artist').click();
		expect(onsort).toHaveBeenLastCalledWith({ field: 'artist', order: 'asc' });

		await list.rerender({ sort: { field: 'artist', order: 'asc' } });
		await heading('Artist, sorted ascending').click();
		expect(onsort).toHaveBeenLastCalledWith({ field: 'artist', order: 'desc' });

		await list.rerender({ sort: { field: 'artist', order: 'desc' } });
		await heading('Artist, sorted descending').click();
		expect(onsort).toHaveBeenLastCalledWith(null);
		await expect.element(page.getByText('Unsorted')).toBeInTheDocument();

		// Another column starts over.
		await heading('Year').click();
		expect(onsort).toHaveBeenLastCalledWith({ field: 'year', order: 'asc' });
	});

	it('heads date added on a playlist', async () => {
		const added = ['2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z'];
		const onsort = vi.fn();
		render(TrackList, { tracks, added, onsort });
		await heading('Date added').click();
		expect(onsort).toHaveBeenLastCalledWith({ field: 'added', order: 'asc' });
	});

	it("heads no album or year on an album's own page", async () => {
		render(TrackList, { tracks, variant: 'album', onsort: () => {} });
		await expect.element(heading('Title')).toBeVisible();
		await expect.element(heading('Artist')).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Album' })).not.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Year' })).not.toBeInTheDocument();
	});

	it('only labels the columns of a list that does not sort', async () => {
		render(TrackList, { tracks });
		await expect.element(page.getByRole('group', { name: 'Sort songs' })).toBeVisible();
		expect(page.getByRole('group').getByRole('button').elements()).toHaveLength(0);
	});

	it('is not shown where the columns do not fit', async () => {
		await page.viewport(600, 800);
		render(TrackList, { tracks, onsort: () => {} });
		await expect.element(page.getByText('Signal Part 1')).toBeVisible();
		// Hidden, so out of reach by role.
		await expect.element(page.getByText('Title', { exact: true })).not.toBeVisible();
	});

	it('leaves the menu to narrow lists', async () => {
		render(TrackList, { tracks, onsort: () => {} });
		await expect.element(heading('Title')).toBeVisible();
		await expect.element(page.getByText('Sort', { exact: true })).not.toBeVisible();
	});
});

describe('TrackList.svelte sort menu', () => {
	const sortButton = (name: string) => page.getByRole('button', { name, exact: true });
	const item = (name: string) => page.getByRole('menuitemradio', { name: new RegExp(`^${name}`) });

	beforeEach(async () => {
		await page.viewport(400, 800);
	});

	it('steps the sort as the headings do', async () => {
		const onsort = vi.fn<(sort: TrackSort) => void>();
		const list = render(TrackList, { tracks, onsort });

		await sortButton('Sort').click();
		await expect.element(item('Duration')).toBeVisible();
		await item('Artist').click();
		expect(onsort).toHaveBeenLastCalledWith({ field: 'artist', order: 'asc' });
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();

		await list.rerender({ sort: { field: 'artist', order: 'asc' } });
		await sortButton('Sort, by artist ascending').click();
		await expect.element(item('Artist')).toHaveAttribute('aria-checked', 'true');
		await expect.element(item('Title')).toHaveAttribute('aria-checked', 'false');
		await item('Artist').click();
		expect(onsort).toHaveBeenLastCalledWith({ field: 'artist', order: 'desc' });

		await list.rerender({ sort: { field: 'artist', order: 'desc' } });
		await sortButton('Sort, by artist descending').click();
		await item('Artist').click();
		expect(onsort).toHaveBeenLastCalledWith(null);
	});

	it('offers date added on a playlist, and only its own columns on an album', async () => {
		const added = ['2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z'];
		const playlist = render(TrackList, { tracks, added, onsort: () => {} });
		await sortButton('Sort').click();
		await expect.element(item('Date added')).toBeVisible();
		await userEvent.keyboard('{Escape}');
		playlist.unmount();

		render(TrackList, { tracks, variant: 'album', onsort: () => {} });
		await sortButton('Sort').click();
		expect(
			page
				.getByRole('menuitemradio')
				.elements()
				.map((e) => e.textContent?.trim())
		).toEqual(['Title', 'Artist', 'Duration']);
	});

	it('works from the keyboard, and gives focus back on close', async () => {
		const onsort = vi.fn();
		render(TrackList, { tracks, sort: { field: 'year', order: 'asc' }, onsort });
		await sortButton('Sort, by year ascending').click();
		// Focus starts on the sort in use.
		await expect.element(item('Year')).toHaveFocus();
		await userEvent.keyboard('{ArrowDown}');
		await expect.element(item('Duration')).toHaveFocus();
		await userEvent.keyboard('{Escape}');
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
		await expect.element(sortButton('Sort, by year ascending')).toHaveFocus();
		expect(onsort).not.toHaveBeenCalled();
	});

	it('closes when Tab leaves it, and the same press moves on past it', async () => {
		render(TrackList, { tracks, onsort: () => {} });
		await sortButton('Sort').click();
		await expect.element(item('Title')).toHaveFocus();
		await userEvent.keyboard('{Tab}');
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
		await expect.element(sortButton('Signal Part 1')).toHaveFocus();

		await sortButton('Sort').click();
		await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
		// The element before the menu in the page is its own button.
		await expect.element(sortButton('Sort')).toHaveFocus();
	});

	it('Escape closes only the menu, and the selection stays', async () => {
		// Wide enough to be a menu beside its button, narrow enough for the list to offer it.
		await page.viewport(800, 800);
		render(TrackList, { tracks, editable: true, onsort: () => {} });
		await page.getByRole('button', { name: 'Signal Part 2', exact: true }).click();
		const row = page.getByRole('listitem').filter({ hasText: 'Signal Part 2' });
		await expect.element(row).toHaveClass(/selected/);

		await sortButton('Sort').click();
		await expect.element(item('Title')).toHaveFocus();
		await userEvent.keyboard('{Escape}');
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
		await expect.element(row).toHaveClass(/selected/);

		await userEvent.keyboard('{Escape}');
		await expect.element(row).not.toHaveClass(/selected/);
	});

	it('closes when its button is pressed again', async () => {
		await page.viewport(800, 800);
		render(TrackList, { tracks, onsort: () => {} });
		await sortButton('Sort').click();
		await expect.element(page.getByRole('menu')).toBeVisible();
		await sortButton('Sort').click();
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
	});

	it('stays in view as the list scrolls', async () => {
		const many = Array.from({ length: 60 }, (_, k) => track(String(k + 1), `Song ${k + 1}`));
		render(TrackList, { tracks: many, onsort: () => {} });
		await expect.element(sortButton('Sort')).toBeVisible();
		scrollTo(0, 2000);
		await expect.poll(() => scrollY).toBeGreaterThan(1000);
		const { top } = sortButton('Sort').element().getBoundingClientRect();
		expect(top).toBeGreaterThanOrEqual(0);
		expect(top).toBeLessThan(40);
	});

	it('is left to the toolbar over a list that has one', async () => {
		render(TrackList, { tracks, onsort: () => {}, toolbar: true });
		await expect.element(page.getByText('Signal Part 1')).toBeVisible();
		await expect.element(sortButton('Sort')).not.toBeInTheDocument();
	});

	it('is not offered on a list that does not sort', async () => {
		render(TrackList, { tracks });
		await expect.element(page.getByText('Signal Part 1')).toBeVisible();
		await expect.element(sortButton('Sort')).not.toBeInTheDocument();
	});
});

describe('TrackList.svelte reordering', () => {
	beforeEach(async () => {
		await page.viewport(1280, 800);
	});

	it('moves rows in the list’s own order', async () => {
		const onmove = vi.fn();
		render(TrackList, { tracks, editable: true, onmove, onsort: () => {} });
		await page.getByText('Signal Part 1').click();
		await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}');
		expect(onmove).toHaveBeenCalledWith([{ indexes: [0], to: 1 }]);
	});

	it('moves nothing while sorted, and says why', async () => {
		const onmove = vi.fn();
		render(TrackList, {
			tracks,
			editable: true,
			onmove,
			sort: { field: 'title', order: 'desc' },
			onsort: () => {}
		});
		await page.getByText('Signal Part 1').click();
		await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}');
		expect(onmove).not.toHaveBeenCalled();
		await expect
			.element(page.getByText('The list is sorted, so songs can’t be moved'))
			.toBeInTheDocument();
	});
});

describe('TrackList.svelte on an album', () => {
	const discs = [
		{ ...track('1', 'Signal Part 1'), discNumber: 1 },
		{ ...track('2', 'Signal Part 2'), discNumber: 1 },
		{ ...track('3', 'Signal Remix'), discNumber: 2, trackNumber: 1 }
	];

	it('heads each disc in disc order', async () => {
		render(TrackList, { tracks: discs, variant: 'album', onsort: () => {} });
		await expect.element(page.getByText('Disc 1')).toBeVisible();
		await expect.element(page.getByText('Disc 2')).toBeVisible();
	});

	it('runs together when sorted', async () => {
		render(TrackList, {
			tracks: discs.toReversed(),
			variant: 'album',
			sort: { field: 'title', order: 'desc' },
			onsort: () => {}
		});
		await expect.element(page.getByText('Signal Remix')).toBeVisible();
		await expect.element(page.getByText('Disc 1')).not.toBeInTheDocument();
		await expect.element(page.getByText('Disc 2')).not.toBeInTheDocument();
	});
});

describe('TrackList.svelte playing', () => {
	beforeEach(async () => {
		await page.viewport(1280, 800);
	});

	afterEach(() => vi.restoreAllMocks());

	it.each([false, true])(
		'plays once for a title click and once for Enter (editable: %s)',
		async (editable) => {
			const play = vi.spyOn(player, 'play').mockImplementation(() => {});
			const list = render(TrackList, { tracks, editable });
			const title = (name: string) => page.getByRole('button', { name, exact: true });
			if (!editable) {
				await title('Signal Part 2').click();
				expect(play).toHaveBeenCalledTimes(1);
				expect(play.mock.calls[0][1]).toBe(1);
				play.mockClear();
			}
			(title('Signal Part 1').element() as HTMLElement).focus();
			await userEvent.keyboard('{Enter}');
			expect(play).toHaveBeenCalledTimes(1);
			expect(play.mock.calls[0][1]).toBe(0);
			list.unmount();
		}
	);

	it('plays once for a double-click on a title', async () => {
		const play = vi.spyOn(player, 'play').mockImplementation(() => {});
		render(TrackList, { tracks });
		await page.getByRole('button', { name: 'Signal Part 2', exact: true }).dblClick();
		expect(play).toHaveBeenCalledTimes(1);
	});

	it('plays the list from a row’s menu, starting at that row', async () => {
		const play = vi.spyOn(player, 'play').mockImplementation(() => {});
		const onplay = vi.fn();
		const context = { type: 'album', id: '31' } as const;
		render(ActionMenu);
		render(TrackList, { props: { tracks, context, onplay } });
		await page.getByRole('button', { name: 'Actions for Signal Part 2' }).click();
		await page.getByRole('menuitem', { name: 'Play', exact: true }).click();
		expect(play.mock.calls).toEqual([[tracks, 1, context, undefined, false]]);
		expect(onplay).toHaveBeenCalledWith(tracks[1]);
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
	});

	it('gives a row inside a selection the selection’s menu, and one alone its own', async () => {
		render(ActionMenu);
		render(TrackList, { tracks, editable: true });
		const title = (name: string) => page.getByRole('button', { name, exact: true });
		const more = (name: string) => page.getByRole('button', { name: `Actions for ${name}` });
		await title('Signal Part 1').click();
		await more('Signal Part 1').click();
		await expect
			.element(page.getByRole('menu', { name: 'Actions for “Signal Part 1”' }))
			.toBeVisible();
		await userEvent.keyboard('{Escape}');

		await title('Signal Part 2').click({ modifiers: ['Control'] });
		await more('Signal Part 2').click();
		await expect.element(page.getByRole('menu', { name: 'Actions for 2 songs' })).toBeVisible();
		await expect.element(page.getByRole('menuitem', { name: 'Queue next' })).toBeVisible();
		await expect.element(page.getByRole('menuitem', { name: 'Hide song' })).not.toBeInTheDocument();
		await expect
			.element(page.getByRole('menuitem', { name: 'Play', exact: true }))
			.not.toBeInTheDocument();
		await userEvent.keyboard('{Escape}');
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
	});

	it.each([false, true])(
		'opens a focused row’s menu with the menu key, and a row’s with a right-click (editable: %s)',
		async (editable) => {
			render(ActionMenu);
			render(TrackList, { tracks, editable });
			const title = page.getByRole('button', { name: 'Signal Part 2', exact: true });
			(title.element() as HTMLElement).focus();
			await userEvent.keyboard('{ContextMenu}');
			const menu = page.getByRole('menu', { name: 'Actions for “Signal Part 2”' });
			await expect.element(menu).toBeVisible();
			await userEvent.keyboard('{Escape}');
			await expect.element(menu).not.toBeInTheDocument();
			await expect.element(title).toHaveFocus();

			await page.getByRole('button', { name: 'Signal Part 1', exact: true }).click({
				button: 'right'
			});
			await expect
				.element(page.getByRole('menu', { name: 'Actions for “Signal Part 1”' }))
				.toBeVisible();
		}
	);

	it('opens the selection bar’s menu, and closes it when pressed again', async () => {
		render(ActionMenu);
		render(TrackList, { tracks, editable: true });
		await page.getByRole('button', { name: 'Signal Part 2', exact: true }).click();
		const add = page.getByRole('button', { name: 'Add to queue or playlist' });
		await expect.element(add).toHaveAttribute('aria-expanded', 'false');
		await add.click();
		await expect.element(add).toHaveAttribute('aria-expanded', 'true');
		await expect.element(page.getByRole('menu')).toBeVisible();
		await add.click();
		await expect.element(add).toHaveAttribute('aria-expanded', 'false');
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
	});

	it('selects on a pointer click on an editable title, without playing', async () => {
		const play = vi.spyOn(player, 'play').mockImplementation(() => {});
		render(TrackList, { tracks, editable: true });
		const title = page.getByRole('button', { name: 'Signal Part 2', exact: true });
		await title.click();
		expect(play).not.toHaveBeenCalled();
		await expect
			.element(page.getByRole('listitem').filter({ hasText: 'Signal Part 2' }))
			.toHaveClass(/selected/);
	});
});
