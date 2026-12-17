import { cdp, page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { TrackSummary } from '$lib/api/types';
import type { TrackSort } from '$lib/sorting';
import { formatDate } from '$lib/format';
import { player } from '$lib/player.svelte';
import { actionMenu } from '$lib/actions/menu.svelte';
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
		const list = render(TrackList, { list: 'songs', tracks, onsort });
		for (const name of ['Title', 'Artist', 'Album', 'Duration']) {
			await expect.element(heading(name)).toBeVisible();
		}
		// The year and tags are columns to choose.
		for (const name of ['Year', 'Genre']) {
			await expect.element(page.getByText(name, { exact: true })).not.toBeInTheDocument();
		}
		await expect.element(page.getByRole('button', { name: 'Date added' })).not.toBeInTheDocument();

		await heading('Album').click();
		expect(onsort).toHaveBeenLastCalledWith({ field: 'album', order: 'asc' });

		await list.rerender({ sort: { field: 'album', order: 'asc' } });
		await heading('Album, sorted ascending').click();
		expect(onsort).toHaveBeenLastCalledWith({ field: 'album', order: 'desc' });

		await list.rerender({ sort: { field: 'album', order: 'desc' } });
		await heading('Album, sorted descending').click();
		expect(onsort).toHaveBeenLastCalledWith(null);
		await expect.element(page.getByText('Unsorted')).toBeInTheDocument();

		// Another column starts over.
		await heading('Title').click();
		expect(onsort).toHaveBeenLastCalledWith({ field: 'title', order: 'asc' });
	});

	it('heads date added on a playlist', async () => {
		const added = ['2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z'];
		const onsort = vi.fn();
		render(TrackList, { list: 'songs', tracks, added, onsort });
		await expect.element(page.getByText(formatDate(added[0])).first()).toBeVisible();
		await heading('Date added').click();
		expect(onsort).toHaveBeenLastCalledWith({ field: 'added', order: 'asc' });
	});

	it("heads no album on an album's own page", async () => {
		render(TrackList, { list: 'songs', tracks, variant: 'album', onsort: () => {} });
		await expect.element(heading('Title')).toBeVisible();
		await expect.element(heading('Duration')).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Album' })).not.toBeInTheDocument();
	});

	it('only labels the columns of a list that does not sort', async () => {
		render(TrackList, { list: 'songs', tracks });
		await expect.element(page.getByRole('group', { name: 'Song columns' })).toBeVisible();
		// Only the chooser: no heading is a button.
		expect(
			page
				.getByRole('group')
				.getByRole('button')
				.elements()
				.map((e) => e.getAttribute('aria-label'))
		).toEqual(['Columns']);
	});

	it('is not shown, nor the album column, where the list is narrow', async () => {
		await page.viewport(500, 800);
		render(TrackList, { list: 'songs', tracks, onsort: () => {} });
		await expect.element(page.getByText('Signal Part 1')).toBeVisible();
		// Hidden, so out of reach by role.
		await expect.element(page.getByText('Title', { exact: true })).not.toBeVisible();
		await expect.element(page.getByText('Signal', { exact: true }).first()).not.toBeVisible();
	});

	it('shows the album column from 600px of list width', async () => {
		await page.viewport(700, 800);
		render(TrackList, { list: 'songs', tracks, onsort: () => {} });
		await expect.element(heading('Album')).toBeVisible();
		await expect.element(page.getByRole('link', { name: 'Signal' }).first()).toBeVisible();
		await expect.element(page.getByText('1', { exact: true }).first()).toBeVisible();
	});
});

describe('TrackList.svelte links', () => {
	beforeEach(async () => {
		await page.viewport(1280, 800);
	});

	it('links the artists and the album to their pages', async () => {
		render(TrackList, { list: 'songs', tracks });
		const artist = page.getByRole('link', { name: 'Aurora Lane' }).first();
		const album = page.getByRole('link', { name: 'Signal' }).first();
		await expect.element(artist).toHaveAttribute('href', expect.stringMatching(/\/artists\/21$/));
		await expect.element(album).toHaveAttribute('href', expect.stringMatching(/\/albums\/31$/));
	});

	it.each([
		{ editable: true, link: 'Aurora Lane' },
		{ editable: true, link: 'Signal' },
		{ editable: false, link: 'Aurora Lane' },
		{ editable: false, link: 'Signal' }
	])('a click on the $link link, editable $editable, neither plays nor selects', async (c) => {
		const onplay = vi.fn();
		render(TrackList, { list: 'songs', tracks, editable: c.editable, onplay });
		const link = page.getByRole('link', { name: c.link }).first();
		link.element().addEventListener('click', (e) => e.preventDefault());
		await link.click();
		expect(onplay).not.toHaveBeenCalled();
		expect(document.querySelector('.track.selected')).toBeNull();
	});

	it('shows the title as text, not a link', async () => {
		render(TrackList, { list: 'songs', tracks });
		await expect.element(page.getByRole('link', { name: 'Signal Part 1' })).not.toBeInTheDocument();
	});
});

describe('TrackList.svelte reordering', () => {
	beforeEach(async () => {
		await page.viewport(1280, 800);
	});

	it('moves rows in the list’s own order', async () => {
		const onmove = vi.fn();
		render(TrackList, { list: 'songs', tracks, editable: true, onmove, onsort: () => {} });
		await page.getByText('Signal Part 1').click();
		await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}');
		expect(onmove).toHaveBeenCalledWith([{ indexes: [0], to: 1 }]);
	});

	it('moves nothing while sorted, and says why', async () => {
		const onmove = vi.fn();
		render(TrackList, {
			list: 'songs',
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
		render(TrackList, { list: 'songs', tracks: discs, variant: 'album', onsort: () => {} });
		await expect.element(page.getByText('Disc 1')).toBeVisible();
		await expect.element(page.getByText('Disc 2')).toBeVisible();
	});

	it('runs together when sorted', async () => {
		render(TrackList, {
			list: 'songs',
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

	it('plays from a row on Enter on its title, a double click, or its Play button, once each', async () => {
		const play = vi.spyOn(player, 'play').mockImplementation(() => {});
		render(TrackList, { list: 'songs', tracks });
		const title = (name: string) => page.getByRole('button', { name, exact: true });
		(title('Signal Part 1').element() as HTMLElement).focus();
		await userEvent.keyboard('{Enter}');
		await title('Signal Part 2').dblClick();
		await title('Signal Part 2').hover();
		await page.getByRole('button', { name: 'Play Signal Part 2' }).click();
		await page.getByRole('button', { name: 'Play Signal Part 2' }).dblClick();
		expect(play.mock.calls.map((call) => call[1])).toEqual([0, 1, 1, 1]);
	});

	it('plays the list from a row’s menu, starting at that row', async () => {
		const play = vi.spyOn(player, 'play').mockImplementation(() => {});
		const onplay = vi.fn();
		const context = { type: 'album', id: '31' } as const;
		render(ActionMenu);
		render(TrackList, { props: { list: 'songs', tracks, context, onplay } });
		await page.getByRole('button', { name: 'Actions for Signal Part 2' }).click();
		await page.getByRole('menuitem', { name: 'Play', exact: true }).click();
		expect(play.mock.calls).toEqual([[tracks, 1, context, undefined, false]]);
		expect(onplay).toHaveBeenCalledWith(tracks[1]);
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
	});

	it('gives a row inside a selection the selection’s menu, and one alone its own', async () => {
		render(ActionMenu);
		render(TrackList, { list: 'songs', tracks });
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
			render(TrackList, { list: 'songs', tracks, editable });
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

	it('gives a selected row’s menu the songs in the list’s order, not the order selected', async () => {
		render(ActionMenu);
		render(TrackList, { list: 'songs', tracks });
		await page.getByRole('button', { name: 'Signal Part 2', exact: true }).click();
		await page
			.getByRole('button', { name: 'Signal Part 1', exact: true })
			.click({ modifiers: ['Control'] });
		await page.getByRole('button', { name: 'Actions for Signal Part 2' }).click();
		await expect.element(page.getByRole('menu', { name: 'Actions for 2 songs' })).toBeVisible();
		const target = actionMenu.current?.target as { tracks: { title: string }[] };
		expect(target.tracks.map((t) => t.title)).toEqual(['Signal Part 1', 'Signal Part 2']);
		await userEvent.keyboard('{Escape}');
	});
});

describe('TrackList.svelte selecting', () => {
	const three = [...tracks, track('3', 'Signal Remix')];
	/** The titles of the rows selected. */
	const selected = () =>
		[...document.querySelectorAll('.track.selected .title')].map((t) => t.textContent?.trim());
	const row = (name: string) => page.getByRole('button', { name, exact: true });

	beforeEach(async () => {
		await page.viewport(1280, 800);
	});

	afterEach(() => vi.restoreAllMocks());

	it.each([false, true])(
		'selects with a click, Ctrl or Cmd and Shift, and plays nothing (editable: %s)',
		async (editable) => {
			const play = vi.spyOn(player, 'play').mockImplementation(() => {});
			const list = render(TrackList, { list: 'songs', tracks: three, editable });
			await row('Signal Part 1').click();
			expect(selected()).toEqual(['Signal Part 1']);
			await row('Signal Remix').click({ modifiers: ['Shift'] });
			expect(selected()).toEqual(['Signal Part 1', 'Signal Part 2', 'Signal Remix']);
			await row('Signal Part 2').click({ modifiers: ['Control'] });
			expect(selected()).toEqual(['Signal Part 1', 'Signal Remix']);
			await row('Signal Part 2').click();
			expect(selected()).toEqual(['Signal Part 2']);
			await expect.poll(selected).toHaveLength(1);
			expect(play).not.toHaveBeenCalled();
			list.unmount();
		}
	);

	it('selects with Space and extends with Shift+Space, in a list that is not editable', async () => {
		render(TrackList, { list: 'songs', tracks: three });
		(row('Signal Part 1').element() as HTMLElement).focus();
		await userEvent.keyboard(' ');
		expect(selected()).toEqual(['Signal Part 1']);
		(row('Signal Remix').element() as HTMLElement).focus();
		await userEvent.keyboard('{Shift>} {/Shift}');
		expect(selected()).toEqual(['Signal Part 1', 'Signal Part 2', 'Signal Remix']);
	});

	it('keeps the selection and the anchor when rows are added at the end', async () => {
		const list = render(TrackList, { list: 'songs', tracks });
		await row('Signal Part 1').click();
		await list.rerender({ tracks: [...tracks, track('3', 'Signal Remix')] });
		await row('Signal Remix').click({ modifiers: ['Shift'] });
		await expect.poll(selected).toHaveLength(3);
	});

	it('lets go of the selection when the rows under it change', async () => {
		const list = render(TrackList, { list: 'songs', tracks: three });
		// A re-sort: the same rows, in a new order.
		await row('Signal Part 1').click();
		await list.rerender({ tracks: [three[1], three[0], three[2]] });
		await expect.poll(selected).toEqual([]);
		await list.rerender({ tracks: three });
		await row('Signal Part 2').click();
		await list.rerender({ tracks: [three[2], three[1]] });
		await expect.poll(selected).toEqual([]);
		await row('Signal Part 2').click();
		await list.rerender({ tracks: [three[1]] });
		await expect.poll(selected).toEqual([]);
	});

	it('leaves the selection alone for a click on a button in the row', async () => {
		vi.spyOn(player, 'play').mockImplementation(() => {});
		render(ActionMenu);
		render(TrackList, { list: 'songs', tracks: three });
		await row('Signal Part 1').click();
		await row('Signal Part 2').hover();
		await page.getByRole('button', { name: 'Play Signal Part 2' }).click();
		await page.getByRole('button', { name: 'Actions for Signal Remix' }).click();
		expect(selected()).toEqual(['Signal Part 1']);
	});

	it('selects all with Ctrl+A and lets go with Escape', async () => {
		render(TrackList, { list: 'songs', tracks: three });
		await row('Signal Part 1').click();
		await userEvent.keyboard('{Control>}a{/Control}');
		await expect.poll(selected).toHaveLength(3);
		// A panel's Escape, which closes it unless something nearer took the key.
		const panelSees: boolean[] = [];
		const panel = (e: KeyboardEvent) => panelSees.push(e.defaultPrevented);
		addEventListener('keydown', panel);
		await userEvent.keyboard('{Escape}');
		removeEventListener('keydown', panel);
		await expect.poll(selected).toEqual([]);
		expect(selected()).toEqual([]);
		expect(panelSees).toEqual([true]);
	});

	it('outlines a selected row in forced colours, where its wash is dropped', async () => {
		await cdp().send('Emulation.setEmulatedMedia', {
			features: [{ name: 'forced-colors', value: 'active' }]
		});
		onTestFinished(
			async () => void (await cdp().send('Emulation.setEmulatedMedia', { features: [] }))
		);
		render(TrackList, { list: 'songs', tracks: three });
		await row('Signal Part 1').click();
		const outline = (title: string) =>
			getComputedStyle(row(title).element().closest('.row')!).outlineStyle;
		expect([outline('Signal Part 1'), outline('Signal Part 2')]).toEqual(['solid', 'none']);
	});

	describe('arrow keys', () => {
		const four = [...three, track('4', 'Signal Outro')];
		const focus = (name: string) => (row(name).element() as HTMLElement).focus();

		it('↑ and ↓ move focus between titles, stopping at the first and last', async () => {
			render(TrackList, { list: 'songs', tracks: three });
			focus('Signal Part 1');
			await userEvent.keyboard('{ArrowUp}');
			await expect.element(row('Signal Part 1')).toHaveFocus();
			await userEvent.keyboard('{ArrowDown}{ArrowDown}');
			await expect.element(row('Signal Remix')).toHaveFocus();
			await userEvent.keyboard('{ArrowDown}');
			await expect.element(row('Signal Remix')).toHaveFocus();
			await userEvent.keyboard('{ArrowUp}');
			await expect.element(row('Signal Part 2')).toHaveFocus();
			expect(selected()).toEqual([]);
		});

		it('↑ and ↓ step over a disc’s heading', async () => {
			const discs = [track('1', 'Signal Part 1'), { ...track('2', 'Signal Remix'), discNumber: 2 }];
			render(TrackList, { list: 'songs', tracks: discs, variant: 'album', onsort: () => {} });
			focus('Signal Part 1');
			await userEvent.keyboard('{ArrowDown}');
			await expect.element(row('Signal Remix')).toHaveFocus();
			await userEvent.keyboard('{ArrowUp}');
			await expect.element(row('Signal Part 1')).toHaveFocus();
		});

		it('↑ and ↓ step between the last row of one chunk and the first of the next', async () => {
			const sixty = Array.from({ length: 60 }, (_, i) => track(`${i}`, `Song ${i}`));
			render(TrackList, { list: 'songs', tracks: sixty });
			focus('Song 49');
			await userEvent.keyboard('{ArrowDown}');
			await expect.element(row('Song 50')).toHaveFocus();
			await userEvent.keyboard('{ArrowUp}');
			await expect.element(row('Song 49')).toHaveFocus();
		});

		it('Shift+↓↓ then Shift+↑ selects the run from the anchor to the row focus is on', async () => {
			render(TrackList, { list: 'songs', tracks: four });
			await row('Signal Part 2').click();
			await userEvent.keyboard('{Shift>}{ArrowDown}{ArrowDown}{/Shift}');
			expect(selected()).toEqual(['Signal Part 2', 'Signal Remix', 'Signal Outro']);
			await expect.element(row('Signal Outro')).toHaveFocus();
			await userEvent.keyboard('{Shift>}{ArrowUp}{/Shift}');
			expect(selected()).toEqual(['Signal Part 2', 'Signal Remix']);
			await expect.element(row('Signal Remix')).toHaveFocus();
		});

		it('Shift+↑ on the first row changes nothing', async () => {
			render(TrackList, { list: 'songs', tracks: three });
			await row('Signal Part 1').click();
			await userEvent.keyboard('{Shift>}{ArrowUp}{/Shift}');
			expect(selected()).toEqual(['Signal Part 1']);
		});

		it('Shift+↓ with nothing selected starts from the row it is on', async () => {
			render(TrackList, { list: 'songs', tracks: three });
			focus('Signal Part 1');
			await userEvent.keyboard('{Shift>}{ArrowDown}{/Shift}');
			expect(selected()).toEqual(['Signal Part 1', 'Signal Part 2']);
		});

		it('leaves Alt+↑/↓ to move rows', async () => {
			const onmove = vi.fn();
			render(TrackList, { list: 'songs', tracks: three, editable: true, onmove });
			await row('Signal Part 2').click();
			await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}');
			expect(onmove).toHaveBeenCalledOnce();
			expect(selected()).toEqual(['Signal Part 2']);
		});

		it('scrolls the row it moves to into view', async () => {
			await page.viewport(1280, 300);
			const many = Array.from({ length: 40 }, (_, i) => track(`${i}`, `Song ${i}`));
			render(TrackList, { list: 'songs', tracks: many });
			focus('Song 0');
			for (let i = 0; i < 30; i++) await userEvent.keyboard('{ArrowDown}');
			const box = row('Song 30').element().getBoundingClientRect();
			expect(box.bottom).toBeLessThanOrEqual(innerHeight);
			expect(box.top).toBeGreaterThanOrEqual(0);
		});
	});

	it('removes the selected rows with Backspace as with Delete', async () => {
		const onremove = vi.fn();
		render(TrackList, { list: 'songs', tracks: three, editable: true, onremove });
		await row('Signal Part 2').click();
		await userEvent.keyboard('{Backspace}');
		expect(onremove).toHaveBeenCalledExactlyOnceWith([1]);
	});

	it('removes the selected rows with Delete where rows are removed, and does nothing elsewhere', async () => {
		const onremove = vi.fn();
		render(TrackList, { list: 'songs', tracks: three, editable: true, onremove });
		await row('Signal Part 1').click();
		await row('Signal Remix').click({ modifiers: ['Control'] });
		await userEvent.keyboard('{Delete}');
		expect(onremove).toHaveBeenCalledExactlyOnceWith([0, 2]);
		await expect.poll(selected).toEqual([]);
	});

	it('removes nothing at Delete or Backspace with focus on a control outside the list', async () => {
		const onremove = vi.fn();
		render(TrackList, { list: 'songs', tracks: three, editable: true, onremove });
		const elsewhere = document.body.appendChild(document.createElement('button'));
		await row('Signal Part 2').click();
		elsewhere.focus();
		await userEvent.keyboard('{Delete}{Backspace}');
		expect(onremove).not.toHaveBeenCalled();
		await expect.poll(selected).toHaveLength(1);
		elsewhere.remove();
	});

	it('removes a row, or the selection it is in, from its menu, and lets go of the selection', async () => {
		const onremove = vi.fn();
		render(ActionMenu);
		render(TrackList, { list: 'songs', tracks: three, editable: true, onremove });
		const remove = page.getByRole('menuitem', { name: 'Remove from playlist' });
		await row('Signal Remix').click({ button: 'right' });
		await remove.click();
		expect(onremove).toHaveBeenLastCalledWith([2]);
		await row('Signal Part 1').click();
		await row('Signal Remix').click({ button: 'right' });
		await remove.click();
		expect(onremove).toHaveBeenLastCalledWith([2]);
		await row('Signal Part 1').click();
		await row('Signal Part 2').click({ modifiers: ['Shift'] });
		await page.getByRole('button', { name: 'Actions for Signal Part 2' }).click();
		await remove.click();
		expect(onremove).toHaveBeenLastCalledWith([0, 1]);
		await expect.poll(selected).toEqual([]);
	});

	it('offers no Remove from playlist where rows are not removed', async () => {
		render(ActionMenu);
		render(TrackList, { list: 'songs', tracks: three });
		await row('Signal Part 1').click();
		await row('Signal Part 2').click({ modifiers: ['Shift'] });
		await row('Signal Part 2').click({ button: 'right' });
		await expect.element(page.getByRole('menuitem', { name: 'Queue next' })).toBeVisible();
		await expect
			.element(page.getByRole('menuitem', { name: 'Remove from playlist' }))
			.not.toBeInTheDocument();
		await userEvent.keyboard('{Escape}');
	});

	it('lets go of the selection at a click outside the list, but not in its menu', async () => {
		render(ActionMenu);
		render(TrackList, { list: 'songs', tracks: three });
		const elsewhere = document.body.appendChild(document.createElement('p'));
		elsewhere.textContent = 'Elsewhere';
		onTestFinished(() => elsewhere.remove());
		await row('Signal Part 1').click();
		await row('Signal Part 2').click({ modifiers: ['Shift'] });
		await page.getByRole('button', { name: 'Actions for Signal Part 2' }).click();
		await page.getByRole('menu').click({ position: { x: 4, y: 4 } });
		await expect.poll(selected).toEqual(['Signal Part 1', 'Signal Part 2']);
		await page.getByText('Elsewhere').click();
		await expect.poll(selected).toEqual([]);
	});

	it('lets go of the selection at a click on inline text, a link or an icon outside the list', async () => {
		render(TrackList, { list: 'songs', tracks: three });
		const outside = document.body.appendChild(document.createElement('div'));
		outside.innerHTML =
			'<a href="#artist">Aurora Lane</a><button type="button"><svg width="16" height="16"><path d="M0 0h16v16z"/></svg></button><p>Some <span>inline</span> text</p>';
		onTestFinished(() => outside.remove());
		for (const target of ['a', 'path', 'span']) {
			await row('Signal Part 1').click();
			await expect.poll(selected).toEqual(['Signal Part 1']);
			outside
				.querySelector(target)!
				.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
			await expect.poll(selected).toEqual([]);
		}
	});

	it('keeps the selection at a click on a scrollbar, and lets go at one inside the scroller', async () => {
		render(TrackList, { list: 'songs', tracks: three });
		const scroller = document.body.appendChild(document.createElement('div'));
		scroller.style.cssText =
			'width:100px;height:100px;overflow:scroll;border:0;scrollbar-width:auto';
		scroller.innerHTML = '<div style="height:500px;width:500px"></div>';
		onTestFinished(() => scroller.remove());
		await row('Signal Part 1').click();
		const clickAt = (x: number, y: number) => {
			const box = scroller.getBoundingClientRect();
			scroller.dispatchEvent(
				new MouseEvent('click', { bubbles: true, clientX: box.left + x, clientY: box.top + y })
			);
		};
		const beyond = scroller.clientWidth + 1;
		clickAt(beyond, 10);
		await expect.poll(selected).toEqual(['Signal Part 1']);
		clickAt(10, 10);
		await expect.poll(selected).toEqual([]);
	});

	it('leaves the selection alone at Delete where rows are not removed', async () => {
		render(TrackList, { list: 'songs', tracks: three });
		await row('Signal Part 1').click();
		await userEvent.keyboard('{Delete}');
		await expect.poll(selected).toHaveLength(1);
	});

	it('selects all with Ctrl+A in the list focus is in, of two', async () => {
		render(TrackList, { list: 'songs', tracks: three });
		render(TrackList, { list: 'songs', tracks });
		const second = row('Signal Part 1').nth(1).element() as HTMLElement;
		second.focus();
		await userEvent.keyboard('{Control>}a{/Control}');
		await expect.poll(selected).toHaveLength(2);
	});

	it('plays from a tap on touch, until something is selected', async () => {
		const play = vi.spyOn(player, 'play').mockImplementation(() => {});
		render(TrackList, { list: 'songs', tracks: three });
		const tap = (name: string) =>
			row(name)
				.element()
				.dispatchEvent(
					new PointerEvent('click', { bubbles: true, pointerType: 'touch', detail: 1 })
				);
		tap('Signal Part 2');
		expect(play.mock.calls.map((call) => call[1])).toEqual([1]);
		await row('Signal Part 1').click();
		tap('Signal Remix');
		await expect.poll(selected).toEqual(['Signal Part 1', 'Signal Remix']);
		expect(play).toHaveBeenCalledOnce();
	});
});
