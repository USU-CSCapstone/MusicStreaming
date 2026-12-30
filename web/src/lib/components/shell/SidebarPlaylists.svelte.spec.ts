import { page as view, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Playlist, TrackSummary } from '$lib/api/types';
import type { Kind } from '$lib/catalog/kinds';

const listeners = new Set<(library: string, kinds: readonly Kind[]) => void>();
vi.mock('$lib/catalog/client.svelte', async () => {
	const { Changes } = await import('$lib/catalog/changes');
	const changes = new Changes();
	return {
		catalog: {
			onChanged: (listener: (library: string, kinds: readonly Kind[]) => void) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
			get changes() {
				return changes.count;
			},
			changedSince: (count: number, library: string, kinds: readonly Kind[]) =>
				changes.since(count, library, kinds),
			record: (library: string, kinds: readonly Kind[]) => changes.record(library, kinds)
		}
	};
});
vi.mock('$app/state', () => ({
	page: {
		route: { id: '/albums' },
		url: new URL('http://localhost/albums'),
		params: {},
		data: { me: null, library: { id: '1' }, tagTypes: [] }
	}
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/paths', () => ({
	base: '',
	assets: '',
	asset: (file: string) => file,
	resolve: (path: string, params?: { id: string }) => path.replace('[id]', params?.id ?? ''),
	resolveRoute: (path: string) => path,
	match: async () => null
}));

const rows = vi.hoisted(() => ({
	playlists: [] as unknown[],
	failure: null as Error | null,
	reads: 0
}));
vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	listPlaylists: async () => {
		rows.reads++;
		if (rows.failure) throw rows.failure;
		return { items: rows.playlists, nextCursor: null, total: rows.playlists.length };
	}
}));

const adds = vi.hoisted(() => ({
	repeated: [] as string[],
	to: [] as string[],
	/** What the check for duplicates waits on before it answers. */
	held: Promise.resolve(),
	/** What making a new playlist answers: whether its page can be opened yet. */
	opens: true
}));
vi.mock('$lib/adding.svelte', async (actual) => ({
	...(await actual<typeof import('$lib/adding.svelte')>()),
	alreadyIn: async () => {
		await adds.held;
		return adds.repeated;
	},
	newPlaylist: async () => ({ id: 'new', open: adds.opens }),
	addTo: async (_f: unknown, to: Playlist, what: { label: string }) =>
		void adds.to.push(`${what.label} to ${to.title}`)
}));

const { ApiError } = await import('$lib/api/root');
const { songs } = await import('$lib/adding.svelte');
const { carried, drop } = await import('$lib/dragging');
const { deleted } = await import('$lib/deletions.svelte');
const { goto } = await import('$app/navigation');
const { page: current } = await import('$app/state');
const { RELOAD_MS } = await import('$lib/live.svelte');
const { shell } = await import('$lib/shell.svelte');
const { connectivity } = await import('$lib/connectivity.svelte');
const { catalog } = (await import('$lib/catalog/client.svelte')) as unknown as {
	catalog: { record: (library: string, kinds: readonly Kind[]) => void };
};
const { actionMenu } = await import('$lib/actions/menu.svelte');
const { default: SidebarPlaylists } = await import('./SidebarPlaylists.svelte');

const playlist = (id: string, title: string, kind = 'saved') =>
	({ id, libraryId: '1', kind, title, trackCount: 2, image: null }) as Playlist;

beforeEach(() => {
	rows.playlists = [playlist('l', 'Liked Songs', 'liked'), playlist('a', 'Road Trip')];
	rows.failure = null;
	rows.reads = 0;
	adds.repeated = [];
	adds.to.length = 0;
	adds.held = Promise.resolve();
	adds.opens = true;
});

afterEach(() => {
	actionMenu.close();
	deleted.clear();
	current.route.id = '/albums';
	current.params = {};
	shell.setPlaylistsOpen(true);
	localStorage.clear();
	drop();
});

it('lists the playlists, Liked Songs first, and a new one appears without a reload', async () => {
	render(SidebarPlaylists, { library: '1' });
	const links = view.getByRole('region', { name: 'Your playlists' }).getByRole('link');
	await expect.element(links.first()).toHaveAttribute('href', '/playlists/l');
	await expect.element(links.nth(1)).toHaveAccessibleName('Road Trip');

	rows.playlists = [...rows.playlists, playlist('b', 'Night Drive')];
	catalog.record('1', ['playlists']);
	listeners.forEach((listener) => listener('1', ['playlists']));

	await expect
		.element(view.getByRole('link', { name: 'Night Drive' }), { timeout: RELOAD_MS * 4 })
		.toHaveAttribute('href', '/playlists/b');
});

it('hidden playlists stay hidden', async () => {
	const first = render(SidebarPlaylists, { library: '1' });
	await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();

	await view.getByRole('button', { name: 'Hide playlists' }).click();
	expect(view.getByRole('link').elements()).toHaveLength(0);
	expect(localStorage.getItem('jewelcase.shell.playlists')).toBe('false');

	first.unmount();
	render(SidebarPlaylists, { library: '1' });
	await expect.element(view.getByRole('button', { name: 'Show playlists' })).toBeVisible();
	expect(view.getByRole('link').elements()).toHaveLength(0);

	await view.getByRole('button', { name: 'Show playlists' }).click();
	await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();
});

it('a hidden list leaves only its heading, so the rail ends below its buttons', async () => {
	render(SidebarPlaylists, { library: '1', rail: true });
	await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();
	const section = document.querySelector('section')!;
	expect(section.getBoundingClientRect().height).toBeGreaterThanOrEqual(160);

	await view.getByRole('button', { name: 'Hide playlists' }).click();
	const head = section.querySelector('.head')!;
	expect(section.getBoundingClientRect().height).toBe(head.getBoundingClientRect().height);
});

it('a hidden list is still read, and Show does not read it again', async () => {
	shell.setPlaylistsOpen(false);
	render(SidebarPlaylists, { library: '1' });
	await expect.poll(() => rows.reads).toBe(1);

	await view.getByRole('button', { name: 'Show playlists' }).click();
	await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();
	await view.getByRole('button', { name: 'Hide playlists' }).click();
	await view.getByRole('button', { name: 'Show playlists' }).click();
	await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();
	expect(rows.reads).toBe(1);
});

it('an unreadable list says so', async () => {
	rows.failure = new ApiError(503, 'not_on_device', 'not here');
	render(SidebarPlaylists, { library: '1' });

	await expect.element(view.getByText('Unavailable offline')).toBeVisible();
	await expect.element(view.getByRole('heading', { name: 'Your playlists' })).toBeVisible();
	await expect.element(view.getByRole('button', { name: 'New playlist' })).toBeVisible();
	expect(view.getByRole('link').elements()).toHaveLength(0);
});

it('a list that could not be read appears once the server can be reached', async () => {
	connectivity.lose();
	rows.failure = new ApiError(503, 'unavailable_offline', 'offline');
	render(SidebarPlaylists, { library: '1' });
	await expect.element(view.getByText('Unavailable offline')).toBeVisible();

	rows.failure = null;
	connectivity.reach();

	await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();
	expect(view.getByText('Unavailable offline').elements()).toHaveLength(0);
});

it('the rail keeps each playlist named', async () => {
	render(SidebarPlaylists, { library: '1', rail: true });

	await expect
		.element(view.getByRole('link', { name: 'Liked Songs' }))
		.toHaveAttribute('title', 'Liked Songs');
	expect(view.getByText('2 songs').elements()).toHaveLength(0);
});

it('New playlist opens the dialog to name it', async () => {
	render(SidebarPlaylists, { library: '1' });

	await view.getByRole('button', { name: 'New playlist' }).click();

	await expect.element(view.getByRole('dialog', { name: 'New playlist' })).toBeVisible();
});

it.each([
	['Escape', () => userEvent.keyboard('{Escape}')],
	['Cancel', () => view.getByRole('button', { name: 'Cancel' }).click()]
])(
	'the new playlist dialog gives focus back to New playlist when dismissed by %s',
	async (_, dismiss) => {
		render(SidebarPlaylists, { library: '1' });
		const button = view.getByRole('button', { name: 'New playlist' });
		(button.element() as HTMLElement).focus();
		await userEvent.keyboard('{Enter}');
		const dialog = view.getByRole('dialog', { name: 'New playlist' });
		await expect.element(dialog).toBeVisible();

		await dismiss();
		await expect.element(dialog).not.toBeInTheDocument();
		await expect.element(button).toHaveFocus();
	}
);

async function createPlaylistNamed(name: string) {
	render(SidebarPlaylists, { library: '1' });
	await view.getByRole('button', { name: 'New playlist' }).click();
	await view.getByRole('textbox', { name: 'Title' }).fill(name);
	await view.getByRole('button', { name: 'Create' }).click();
}

it('the new playlist dialog stays up, busy, until its page has opened', async () => {
	let opened!: () => void;
	vi.mocked(goto).mockReturnValueOnce(new Promise<void>((resolve) => (opened = resolve)));

	await createPlaylistNamed('Mix');

	await expect.element(view.getByRole('button', { name: 'Creating…' })).toBeDisabled();
	expect(goto).toHaveBeenCalledWith('/playlists/new');
	opened();
	await expect.poll(() => view.getByRole('dialog').elements()).toHaveLength(0);
});

it('the new playlist dialog closes at once when its page cannot be opened yet', async () => {
	adds.opens = false;
	vi.mocked(goto).mockClear();

	await createPlaylistNamed('Mix');

	await expect.poll(() => view.getByRole('dialog').elements()).toHaveLength(0);
	expect(goto).not.toHaveBeenCalled();
});

it('a deleted playlist is not listed, and returns when it is no longer deleted', async () => {
	render(SidebarPlaylists, { library: '1' });
	await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();

	deleted.add('a');
	await expect.poll(() => view.getByRole('link', { name: 'Road Trip' }).elements()).toHaveLength(0);
	await expect.element(view.getByRole('link', { name: 'Liked Songs' })).toBeVisible();

	deleted.delete('a');
	await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();
});

it('the current playlist is the page', async () => {
	current.route.id = '/playlists/[id]';
	current.params = { id: 'a' };
	render(SidebarPlaylists, { library: '1' });

	await expect
		.element(view.getByRole('link', { name: 'Road Trip' }))
		.toHaveAttribute('aria-current', 'page');
	await expect
		.element(view.getByRole('link', { name: 'Liked Songs' }))
		.not.toHaveAttribute('aria-current');
});

it('opens a playlist’s menu on a right-click', async () => {
	render(SidebarPlaylists, { library: '1' });
	await view.getByRole('link', { name: 'Road Trip' }).click({ button: 'right' });

	const target = actionMenu.current?.target;
	expect(target?.kind === 'card' && target.card.title).toBe('Road Trip');
});

describe('a drop on a playlist', () => {
	const three = ['1', '2', '3'].map((id) => ({ id, title: `Song ${id}` }) as TrackSummary);

	/** Sends `type` to the playlist link named `name`, as the browser does during a drag; says whether it took it. */
	function dragEvent(type: string, name: string) {
		const link = view.getByRole('link', { name }).element();
		const e = new DragEvent(type, {
			bubbles: true,
			cancelable: true,
			dataTransfer: new DataTransfer()
		});
		link.dispatchEvent(e);
		return e.defaultPrevented;
	}

	it('adds what is carried, with the drop shown where it would land', async () => {
		render(SidebarPlaylists, { library: '1' });
		await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();
		Object.assign(carried, { what: songs(three), libraryId: '1' });

		expect(dragEvent('dragover', 'Road Trip')).toBe(true);
		await expect.element(view.getByRole('listitem').nth(1)).toHaveClass('over');
		expect(dragEvent('drop', 'Road Trip')).toBe(true);
		await vi.waitFor(() => expect(adds.to).toEqual(['3 songs to Road Trip']));
		await expect.element(view.getByRole('listitem').nth(1)).not.toHaveClass('over');
		expect(carried.what).toBeNull();
	});

	it('asks before adding songs the playlist has already', async () => {
		adds.repeated = ['2'];
		render(SidebarPlaylists, { library: '1' });
		await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();
		Object.assign(carried, { what: songs(three), libraryId: '1' });
		dragEvent('drop', 'Road Trip');

		const dialog = view.getByRole('dialog', { name: 'Already in this playlist' });
		await expect.element(dialog).toHaveTextContent('1 of these 3 songs is already in “Road Trip”');
		await dialog.getByRole('button', { name: 'Add anyway' }).click();
		expect(adds.to).toEqual(['3 songs to Road Trip']);
		await expect.element(dialog).not.toBeInTheDocument();
	});

	it('adds a second drop of its own while the first is still being checked', async () => {
		rows.playlists = [...rows.playlists, playlist('g', 'Gym')];
		let release = () => {};
		adds.held = new Promise((done) => (release = done));
		render(SidebarPlaylists, { library: '1' });
		await expect.element(view.getByRole('link', { name: 'Gym' })).toBeVisible();

		Object.assign(carried, { what: songs(three.slice(0, 2)), libraryId: '1' });
		dragEvent('drop', 'Gym');
		Object.assign(carried, { what: songs(three.slice(0, 1)), libraryId: '1' });
		dragEvent('drop', 'Road Trip');
		release();
		await vi.waitFor(() =>
			expect(adds.to.toSorted()).toEqual(['2 songs to Gym', '“Song 1” to Road Trip'])
		);
	});

	it('gives focus back to what had it when its question is cancelled', async () => {
		adds.repeated = ['2'];
		render(SidebarPlaylists, { library: '1' });
		await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();
		const before = view.getByRole('button', { name: 'New playlist' });
		(before.element() as HTMLElement).focus();
		Object.assign(carried, { what: songs(three), libraryId: '1' });
		dragEvent('drop', 'Road Trip');

		const dialog = view.getByRole('dialog', { name: 'Already in this playlist' });
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect.element(dialog).not.toBeInTheDocument();
		await expect.element(before).toHaveFocus();
		expect(adds.to).toEqual([]);
	});

	it('leaves a drop still asking when another one finishes', async () => {
		rows.playlists = [...rows.playlists, playlist('g', 'Gym')];
		adds.repeated = ['1'];
		render(SidebarPlaylists, { library: '1' });
		await expect.element(view.getByRole('link', { name: 'Gym' })).toBeVisible();

		Object.assign(carried, { what: songs(three.slice(0, 2)), libraryId: '1' });
		dragEvent('drop', 'Road Trip');
		const first = view.getByRole('dialog').filter({ hasText: 'Road Trip' });
		await expect.element(first).toBeVisible();
		Object.assign(carried, { what: songs(three.slice(0, 1)), libraryId: '1' });
		dragEvent('drop', 'Gym');
		const second = view.getByRole('dialog').filter({ hasText: 'Gym' });
		await second.getByRole('button', { name: 'Add anyway' }).click();
		await expect.element(second).not.toBeInTheDocument();

		await expect.element(first).toBeVisible();
		await first.getByRole('button', { name: 'Add anyway' }).click();
		expect(adds.to).toEqual(['“Song 1” to Gym', '2 songs to Road Trip']);
	});

	it('takes nothing when what is carried is the playlist itself', async () => {
		render(SidebarPlaylists, { library: '1' });
		await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();
		const itself = { label: '“Road Trip”', count: 2, refs: [{ type: 'playlist', id: 'a' }] };
		Object.assign(carried, { what: { ...itself, tracks: async () => [] }, libraryId: '1' });
		expect(dragEvent('dragover', 'Road Trip')).toBe(false);
		expect(dragEvent('drop', 'Road Trip')).toBe(false);
		expect(adds.to).toEqual([]);
	});

	it('takes a different playlist, as it takes any other drop', async () => {
		rows.playlists = [...rows.playlists, playlist('g', 'Gym')];
		render(SidebarPlaylists, { library: '1' });
		await expect.element(view.getByRole('link', { name: 'Gym' })).toBeVisible();
		const other = { label: '“Gym”', count: 2, refs: [{ type: 'playlist', id: 'g' }] };
		Object.assign(carried, { what: { ...other, tracks: async () => three }, libraryId: '1' });

		expect(dragEvent('dragover', 'Road Trip')).toBe(true);
		expect(dragEvent('drop', 'Road Trip')).toBe(true);
		await vi.waitFor(() => expect(adds.to).toEqual(['“Gym” to Road Trip']));
	});

	it.each([
		['nothing is carried', null, '1'],
		[
			'what is carried names no songs',
			{ label: 'all songs', count: 3, refs: [], tracks: async () => [] },
			'1'
		],
		['it is from another library', 'songs', '2']
	])('takes nothing when %s', async (_, what, libraryId) => {
		render(SidebarPlaylists, { library: '1' });
		await expect.element(view.getByRole('link', { name: 'Road Trip' })).toBeVisible();
		Object.assign(carried, { what: what === 'songs' ? songs(three) : what, libraryId });
		expect(dragEvent('dragover', 'Road Trip')).toBe(false);
		expect(dragEvent('drop', 'Road Trip')).toBe(false);
		expect(adds.to).toEqual([]);
	});
});

describe('a drag from a playlist', () => {
	it('carries the playlist, as a card does, to the queue or another playlist, and lets go at its end', async () => {
		render(SidebarPlaylists, { library: '1' });
		const link = view.getByRole('link', { name: 'Road Trip' });
		await expect.element(link).toHaveAttribute('draggable', 'true');
		const fire = (type: string) =>
			link
				.element()
				.dispatchEvent(new DragEvent(type, { bubbles: true, dataTransfer: new DataTransfer() }));

		fire('dragstart');
		expect(carried.libraryId).toBe('1');
		expect(carried.what?.refs).toEqual([{ type: 'playlist', id: 'a' }]);
		expect(carried.what?.label).toBe('“Road Trip”');
		fire('dragend');
		expect(carried.what).toBeNull();
	});
});
