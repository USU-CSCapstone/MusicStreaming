// A search's top result, its tabs, and a tab's every match, against real servers
// (`requirements/search.md` §4–5).

import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Page } from '@playwright/test';
import { activeQueue, distinctStarts, observe } from './observe';
import { setupOwner, type Server } from './server';
import { createPlaylist, expect, login, test } from './test';

const run = promisify(execFile);

/** The page's main content. */
const main = (page: Page) => page.locator('main');
/** The player bar. */
const player = (page: Page) => page.getByRole('region', { name: 'Player' });
/** The tabs above a search's results. */
const tabs = (page: Page) => page.getByRole('navigation', { name: 'Search results' });
/** The titles of the songs listed in the page's main content. */
const songTitles = (page: Page) => main(page).locator('.track .title');
/** The search page's own box. */
const searchBox = (page: Page) => page.getByRole('searchbox', { name: 'Search the library' });
/** The search palette, over whatever page it was opened on. */
const palette = (page: Page) => page.getByRole('dialog', { name: 'Search' });

/** Opens the palette from the top bar, and gives its box. */
async function openPalette(page: Page) {
	await page.getByRole('button', { name: 'Search the library' }).click();
	const box = palette(page).getByRole('combobox', { name: 'Search the library' });
	await expect(box).toBeFocused();
	return box;
}

/** Types `query` in the palette and opens all it found on the search page. */
async function searchAll(page: Page, query: string) {
	const box = await openPalette(page);
	await box.pressSequentially(query);
	await palette(page)
		.getByRole('link', { name: /^All \d+ results$/ })
		.click();
}

/** The query and chosen result of each recent search on the server, newest first. */
const recentSearches = (server: Server) => async () =>
	(await server.api(`/libraries/${server.ids.library}/recent-searches`)).items.map(
		(s: { query: string; selected: unknown }) => [s.query, s.selected]
	);

/** The tracks of the active queue's last list, as the server resolved it. */
async function lastList(server: Server): Promise<string[]> {
	const { state } = await server.api('/me/queue');
	const { list } = state.sources.at(-1);
	return (await server.api(`/me/queue/lists/${list}`)).tracks;
}

test('the top result plays a song or an album from where it stands, and keeps the search', async ({
	page,
	server
}) => {
	const searches = recentSearches(server);
	const sent = observe(page);
	await page.goto('/search?q=signal%20remix');
	const top = page.getByRole('region', { name: 'Top result' });
	await expect(top.getByText('Song', { exact: true })).toBeVisible();
	await expect(top.getByText('Signal Remix')).toBeVisible();
	// It is a shortcut, so the song is in its section too.
	await expect(songTitles(page).first()).toHaveText('Signal Remix');

	await top.getByRole('button', { name: 'Play Signal Remix' }).click();
	await expect(player(page).getByText('Signal Remix')).toBeVisible();
	// The queue starts from the search's songs at the song, by the search's recipe, and the
	// server has it.
	await expect.poll(() => distinctStarts(sent).length).toBe(1);
	const [song] = distinctStarts(sent);
	expect(song).toMatchObject({
		context: { type: 'search', query: 'signal remix', section: 'tracks' },
		source: { recipe: { type: 'search', q: 'signal remix' } },
		startTrackId: server.ids.tracks['Signal Remix']
	});
	await expect.poll(() => activeQueue(server)).toBe(song.queueId);
	await expect
		.poll(searches)
		.toEqual([['signal remix', { type: 'track', id: server.ids.tracks['Signal Remix'] }]]);

	await page.goto('/search?q=hearth');
	await expect(top.getByText('Album', { exact: true })).toBeVisible();
	await top.getByRole('button', { name: 'Play Hearth' }).click();
	// The album plays from its first song, as its page's Play does, by the album's recipe.
	await expect(player(page).getByText('Kindling')).toBeVisible();
	// The song's start may be sent again by the page reloaded before it heard it was taken.
	await expect.poll(() => distinctStarts(sent).length).toBe(2);
	const album = distinctStarts(sent).find((start) => start.queueId !== song.queueId);
	expect(album).toMatchObject({
		context: { type: 'album', id: server.ids.albums.Hearth },
		source: { recipe: { type: 'album', albumId: server.ids.albums.Hearth } },
		startTrackId: server.ids.tracks.Kindling
	});
	await expect.poll(() => activeQueue(server)).toBe(album?.queueId);
	await expect
		.poll(async () => (await searches())[0])
		.toEqual(['hearth', { type: 'album', id: server.ids.albums.Hearth }]);
});

test('the palette plays a result, opens one and queues one next, and keeps the search', async ({
	page,
	server
}) => {
	const searches = recentSearches(server);
	const { albums, tracks } = server.ids;
	const sent = observe(page);
	await page.goto('/albums');

	// Shift+Enter plays the top result, a song, from the search's songs, as the page plays it.
	let box = await openPalette(page);
	await box.pressSequentially('signal remix');
	const top = palette(page)
		.getByRole('option', { name: /^Signal Remix/ })
		.first();
	await expect(top).toHaveAttribute('aria-selected', 'true');
	await expect(box).toHaveAttribute('aria-activedescendant', (await top.getAttribute('id'))!);
	await box.press('Shift+Enter');
	await expect(palette(page)).toBeHidden();
	await expect(player(page).getByText('Signal Remix')).toBeVisible();
	await expect.poll(() => distinctStarts(sent).length).toBe(1);
	expect(distinctStarts(sent)[0]).toMatchObject({
		context: { type: 'search', query: 'signal remix', section: 'tracks' },
		source: { recipe: { type: 'search', q: 'signal remix' } },
		startTrackId: tracks['Signal Remix']
	});
	await expect
		.poll(searches)
		.toEqual([['signal remix', { type: 'track', id: tracks['Signal Remix'] }]]);

	// Alt+Enter queues the top result next, and the palette stays for more.
	box = await openPalette(page);
	await box.pressSequentially('kindling');
	await expect(
		palette(page)
			.getByRole('option', { name: /^Kindling/ })
			.first()
	).toBeVisible();
	await box.press('Alt+Enter');
	await expect(box).toBeFocused();
	await box.press('Escape');
	await expect(palette(page)).toBeHidden();
	await player(page).getByRole('button', { name: 'Queue' }).click();
	const upNext = page
		.getByRole('complementary', { name: 'Queue' })
		.getByRole('list', { name: 'Up Next' });
	await expect(upNext.locator('[data-item] .title').first()).toHaveText('Kindling');
	await expect
		.poll(async () => (await searches())[0])
		.toEqual(['kindling', { type: 'track', id: tracks.Kindling }]);

	// Enter opens the top result, an album, at its page.
	box = await openPalette(page);
	await box.pressSequentially('hearth');
	await expect(
		palette(page)
			.getByRole('option', { name: /^Hearth/ })
			.first()
	).toBeVisible();
	await box.press('Enter');
	await expect(page).toHaveURL(new RegExp(`/albums/${albums.Hearth}$`));
	await expect(page.getByRole('heading', { level: 1, name: 'Hearth' })).toBeVisible();
	// Focus starts at the new page, as after any navigation, not on the button that opened it.
	await expect(page.getByRole('button', { name: 'Search the library' })).not.toBeFocused();
	await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('BODY');
	await expect
		.poll(async () => (await searches())[0])
		.toEqual(['hearth', { type: 'album', id: albums.Hearth }]);
});

test('a tab shows one type of result, and stays as the search is typed', async ({ page }) => {
	await page.goto('/search?q=signal');
	await expect(tabs(page).getByRole('link', { name: 'All' })).toHaveAttribute(
		'aria-current',
		'page'
	);
	await expect(page.getByRole('region', { name: 'Top result' })).toBeVisible();
	await expect(main(page).getByRole('heading', { name: 'Albums' })).toBeVisible();

	await tabs(page).getByRole('link', { name: 'Songs' }).click();
	await expect(page).toHaveURL(/\/search\?q=signal&type=tracks$/);
	await expect(tabs(page).getByRole('link', { name: 'Songs' })).toHaveAttribute(
		'aria-current',
		'page'
	);
	await expect(songTitles(page)).toHaveCount(3);
	// One type at a time, with no top result.
	await expect(page.getByRole('region', { name: 'Top result' })).toHaveCount(0);
	await expect(main(page).getByRole('heading', { name: 'Albums' })).toHaveCount(0);

	await searchBox(page).fill('kindling');
	await expect(page).toHaveURL(/\/search\?q=kindling&type=tracks$/);
	await expect(songTitles(page)).toHaveText(['Kindling']);

	await tabs(page).getByRole('link', { name: 'Playlists' }).click();
	await expect(
		main(page).getByRole('heading', { name: 'No playlists match “kindling”' })
	).toBeVisible();
	await page.goBack();
	await expect(page).toHaveURL(/type=tracks$/);
	await expect(songTitles(page)).toHaveText(['Kindling']);
});

test('a genre or a mood is found by its name, in a section and a tab of its type', async ({
	page,
	server
}) => {
	const searches = recentSearches(server);
	const { tracks } = server.ids;
	await page.goto('/search?q=ambient');
	const top = page.getByRole('region', { name: 'Top result' });
	await expect(top.getByText('Genre', { exact: true })).toBeVisible();
	await expect(top.getByRole('link', { name: 'Ambient' })).toBeVisible();
	// A tab for each type of tag the library has, after the rest, as the sidebar lists them, and
	// Lyrics last.
	await expect(tabs(page).getByRole('link')).toHaveText([
		'All',
		'Albums',
		'Artists',
		'Playlists',
		'Songs',
		'Genres',
		'Moods',
		'Lyrics'
	]);

	// Played, the genre plays its songs album by album, and the search is kept, naming nothing.
	await top.getByRole('button', { name: 'Play Ambient' }).click();
	await expect(player(page).getByText('Signal Part 1')).toBeVisible();
	await expect
		.poll(() => lastList(server))
		.toEqual([tracks['Signal Part 1'], tracks['Signal Part 2']]);
	await expect.poll(searches).toEqual([['ambient', null]]);

	await main(page).getByRole('heading', { name: 'Genres' }).getByRole('link').click();
	await expect(page).toHaveURL(/\/search\?q=ambient&type=tags&tagType=genre$/);
	await expect(main(page).getByRole('link', { name: /^Ambient/ })).toBeVisible();
	await searchBox(page).fill('calm');
	await expect(page).toHaveURL(/q=calm&type=tags&tagType=genre$/);
	await expect(main(page).getByRole('heading', { name: 'No genres match “calm”' })).toBeVisible();
	await tabs(page).getByRole('link', { name: 'Moods' }).click();
	await expect(page).toHaveURL(/type=tags&tagType=mood$/);
	await main(page).getByRole('link', { name: /^Calm/ }).click();
	await expect(page.getByRole('heading', { level: 1, name: 'Calm' })).toBeVisible();
});

test('a genre every song of which is hidden is not found', async ({ page, server }) => {
	// Folk is on Kindling alone.
	const { library, tracks } = server.ids;
	await server.api(`/libraries/${library}/tracks/${tracks.Kindling}/hidden`, { method: 'PUT' });
	await page.goto('/search?q=folk');
	await expect(main(page).getByRole('heading', { name: 'No music matches “folk”' })).toBeVisible();
	await page.goto('/search?q=ambient');
	await expect(main(page).getByRole('heading', { name: 'Genres' })).toBeVisible();
});

test('the caller’s playlists are found by their titles, and play from where they stand', async ({
	page,
	server
}) => {
	// Not first Kindling, which the queue each test starts with already plays.
	await createPlaylist(server, 'Road Trip', ['Signal Remix', 'Kindling']);
	const { tracks } = server.ids;
	await page.goto('/search?q=road%20trip');
	const top = page.getByRole('region', { name: 'Top result' });
	await expect(top.getByText('Playlist', { exact: true })).toBeVisible();
	await top.getByRole('button', { name: 'Play Road Trip' }).click();
	await expect(player(page).getByText('Signal Remix')).toBeVisible();
	await expect.poll(() => lastList(server)).toEqual([tracks['Signal Remix'], tracks.Kindling]);

	await tabs(page).getByRole('link', { name: 'Playlists' }).click();
	await expect(page).toHaveURL(/type=playlists$/);
	await main(page)
		.getByRole('link', { name: /^Road Trip/ })
		.click();
	await expect(page.getByRole('heading', { level: 1, name: 'Road Trip' })).toBeVisible();
});

test('a search started from a tag’s page keeps to it when asked, and plays within it', async ({
	page,
	server
}) => {
	const { tags, tracks } = server.ids;
	const ambient = `tag%3A${tags.Ambient}`;
	await page.goto(`/tags/${tags.Ambient}`);
	await searchAll(page, 'signal');
	await expect(page).toHaveURL(new RegExp(`/search\\?q=signal&from=${ambient}$`));
	const scope = page.getByRole('navigation', { name: 'Where to search' });
	await expect(scope.getByRole('link')).toHaveText(['Everywhere', 'In Ambient']);
	await expect(scope.getByRole('link', { name: 'Everywhere' })).toHaveAttribute(
		'aria-current',
		'page'
	);
	// Everywhere first, so the Remix, which is Electronic, is found too.
	await expect(songTitles(page)).toHaveCount(3);

	await scope.getByRole('link', { name: 'In Ambient' }).click();
	await expect(page).toHaveURL(new RegExp(`from=${ambient}&within=${ambient}$`));
	await expect(songTitles(page)).toHaveText(['Signal Part 1', 'Signal Part 2']);
	// A tag holds songs, albums and artists, so there are no tabs for playlists or tags.
	await expect(tabs(page).getByRole('link')).toHaveText([
		'All',
		'Albums',
		'Artists',
		'Songs',
		'Lyrics'
	]);
	// Kept through a reload, and through typing.
	await page.reload();
	await expect(songTitles(page)).toHaveText(['Signal Part 1', 'Signal Part 2']);
	await searchBox(page).fill('signal part');
	await expect(page).toHaveURL(new RegExp(`q=signal\\+part&from=${ambient}&within=${ambient}$`));

	// Played, it is the search within the tag, as the server resolves it.
	const sent = observe(page);
	await main(page).getByRole('button', { name: 'Signal Part 2', exact: true }).dblclick();
	await expect(player(page).getByText('Signal Part 2')).toBeVisible();
	await expect.poll(() => distinctStarts(sent).length).toBe(1);
	const [kept] = distinctStarts(sent);
	expect(kept.source.recipe).toEqual({
		type: 'search',
		q: 'signal part',
		within: `tag:${tags.Ambient}`
	});
	expect(kept.context).toEqual({
		type: 'search',
		query: 'signal part',
		section: 'tracks',
		within: `tag:${tags.Ambient}`
	});
	await expect
		.poll(() => lastList(server))
		.toEqual([tracks['Signal Part 1'], tracks['Signal Part 2']]);

	await scope.getByRole('link', { name: 'Everywhere' }).click();
	await expect(page).toHaveURL(new RegExp(`q=signal\\+part&from=${ambient}$`));
	await expect(tabs(page).getByRole('link', { name: 'Playlists' })).toBeVisible();

	// Sorted on the Songs tab, what plays records the server's sort as well, as the API names it.
	await page.goto(
		`/search?q=signal+part&type=tracks&sort=title&order=desc&from=${ambient}&within=${ambient}`
	);
	await expect(songTitles(page)).toHaveText(['Signal Part 2', 'Signal Part 1']);
	await main(page).getByRole('button', { name: 'Signal Part 1', exact: true }).dblclick();
	// The first start may be sent again by the page loaded before it heard it was taken.
	await expect.poll(() => distinctStarts(sent).length).toBe(2);
	const sorted = distinctStarts(sent).find((start) => start.queueId !== kept.queueId);
	expect(sorted?.context).toEqual({
		type: 'search',
		query: 'signal part',
		section: 'tracks',
		within: `tag:${tags.Ambient}`,
		sort: { field: 'name', order: 'desc' }
	});
});

test('a search started from a playlist keeps to its songs', async ({ page, server }) => {
	const playlist = await createPlaylist(server, 'Road Trip', ['Kindling', 'Signal Remix']);
	await page.goto(`/playlists/${playlist}`);
	await searchAll(page, 'signal');
	const scope = page.getByRole('navigation', { name: 'Where to search' });
	await scope.getByRole('link', { name: 'In Road Trip' }).click();
	await expect(songTitles(page)).toHaveText(['Signal Remix']);
	await expect(tabs(page).getByRole('link')).toHaveText(['All', 'Songs', 'Lyrics']);
	// Gone, it is no longer offered, and the search is everywhere.
	const { library } = server.ids;
	await server.api(`/libraries/${library}/playlists/${playlist}`, { method: 'DELETE' });
	await page.reload();
	await expect(songTitles(page)).toHaveCount(3);
	await expect(scope).toHaveCount(0);
	// A search started anywhere else offers nothing to keep to.
	await page.goto('/albums');
	await searchAll(page, 'signal');
	await expect(songTitles(page)).toHaveCount(3);
	await expect(scope).toHaveCount(0);
});

test('on a phone, Search from an album’s page offers to keep to it', async ({ page, server }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const hearth = `album%3A${server.ids.albums.Hearth}`;
	await page.goto(`/albums/${server.ids.albums.Hearth}`);
	// No sidebar and so no box of its own: the tab bar's Search carries the album.
	const tabBar = page.getByRole('navigation', { name: 'Library' });
	await tabBar.getByRole('link', { name: 'Search' }).click();
	await expect(page).toHaveURL(new RegExp(`/search\\?from=${hearth}$`));
	await searchBox(page).pressSequentially('signal');
	await expect(page).toHaveURL(new RegExp(`/search\\?q=signal&from=${hearth}$`));
	await expect(songTitles(page)).toHaveCount(3);

	const scope = page.getByRole('navigation', { name: 'Where to search' });
	await scope.getByRole('link', { name: 'In Hearth' }).click();
	await expect(page).toHaveURL(new RegExp(`from=${hearth}&within=${hearth}$`));
	await expect(page.getByRole('heading', { name: 'No music matches “signal”' })).toBeVisible();
	await expect(tabs(page).getByRole('link')).toHaveText(['All', 'Songs', 'Lyrics']);
});

test('a search that finds nothing offers what it nearly found, and keeps where it searched', async ({
	page,
	server
}) => {
	// A wrong first letter, which a search never allows.
	await page.goto('/search?q=pindling');
	await expect(
		main(page).getByRole('heading', { name: 'No music matches “pindling”' })
	).toBeVisible();
	await expect(main(page).getByText(/^\s*Did you mean/)).toHaveText(/Did you mean\s+Kindling\s*\?/);
	await main(page).getByRole('link', { name: 'Kindling' }).click();
	await expect(page).toHaveURL(/\/search\?q=Kindling$/);
	await expect(songTitles(page)).toHaveText(['Kindling']);

	// On a tab, only what the tab holds is near, and the suggestion stays on the tab.
	await page.goto('/search?q=pearth&type=albums');
	await expect(main(page).getByRole('heading', { name: 'No albums match “pearth”' })).toBeVisible();
	await main(page).getByRole('link', { name: 'Hearth' }).click();
	await expect(page).toHaveURL(/\/search\?q=Hearth&type=albums$/);
	await expect(main(page).getByText(/Did you mean/)).toHaveCount(0);
	await expect(
		main(page)
			.getByRole('link', { name: /Hearth/ })
			.first()
	).toBeVisible();

	// Kept to the Ambient tag, only its songs are near, and the suggestion keeps to it too.
	const ambient = `tag%3A${server.ids.tags.Ambient}`;
	await page.goto(`/search?q=pignal%20part&from=${ambient}&within=${ambient}`);
	const offered = main(page).getByRole('link', { name: /^Signal Part/ });
	await expect(offered).toHaveText(['Signal Part 1', 'Signal Part 2']);
	await offered.first().click();
	await expect(page).toHaveURL(
		new RegExp(`q=Signal\\+Part\\+1&from=${ambient}&within=${ambient}$`)
	);
	await expect(songTitles(page)).toHaveText(['Signal Part 1']);
});

test('a line of a song’s lyrics finds it, shown among its words, and plays it', async ({
	page,
	server
}) => {
	const searches = recentSearches(server);
	// Signal Part 1's `.lrc` sings "First line of the song", then "Second line of the song". Its
	// second line, half typed, is the best match there is, so it is the top result.
	await page.goto('/search?q=second%20lin');
	const top = page.getByRole('region', { name: 'Top result' });
	await expect(top.getByText('Lyrics', { exact: true })).toBeVisible();
	await expect(top.getByText('Signal Part 1')).toBeVisible();
	await expect(top.getByText('“Second line of the song”')).toBeVisible();
	// In its section, between the lines around it.
	const lyrics = main(page)
		.locator('section')
		.filter({
			has: page.getByRole('heading', { name: 'Lyrics' })
		});
	await expect(lyrics.getByRole('listitem')).toHaveCount(1);
	await expect(lyrics.getByRole('listitem')).toHaveText(
		/Signal Part 1\s*Aurora Lane[\s\S]*First line of the song\s*Second line of the song/
	);
	// As a song's row, with all a song's row does.
	await expect(lyrics.getByRole('button', { name: 'Actions for Signal Part 1' })).toBeVisible();

	// Played, the song plays, and the search is kept.
	await lyrics.getByRole('button', { name: 'Signal Part 1', exact: true }).dblclick();
	await expect(player(page).getByText('Signal Part 1')).toBeVisible();
	await expect
		.poll(searches)
		.toEqual([['second lin', { type: 'track', id: server.ids.tracks['Signal Part 1'] }]]);

	// The Lyrics tab, last, holds every match, with no top result.
	await expect(tabs(page).getByRole('link').last()).toHaveText('Lyrics');
	await tabs(page).getByRole('link', { name: 'Lyrics' }).click();
	await expect(page).toHaveURL(/\/search\?q=second(\+|%20)lin&type=lyrics$/);
	await expect(page.getByRole('region', { name: 'Top result' })).toHaveCount(0);
	await expect(main(page).getByRole('listitem')).toHaveText([/Second line of the song/]);

	// A line the song's title does not hold finds the song by its lyrics alone; two letters search
	// none.
	await searchBox(page).fill('first line');
	await expect(main(page).getByRole('listitem')).toHaveText([/First line of the song/]);
	await searchBox(page).fill('fi');
	await expect(main(page).getByRole('heading', { name: 'No lyrics match “fi”' })).toBeVisible();
});

test.describe('on a server of its own, with many songs', () => {
	test.use({ loggedIn: false });

	test('Show all leads to the Songs tab, which holds every song found a page at a time, in its sort', async ({
		page,
		freshServer
	}) => {
		// A server of its own, a library to scan, and an index to rebuild before the page is read.
		test.slow();
		// 120 songs called Lullaby and a number, beside the one the server starts with: one run of
		// ffmpeg writes them all, each an output of its own with its own tags. It runs without
		// blocking, so the connections kept open to the server notice it closing them while idle.
		const { url, home } = await freshServer();
		const { username, password, api } = await setupOwner(url);
		const args = ['-v', 'error', '-f', 'lavfi', '-t', '1', '-i', 'anullsrc=r=8000:cl=mono'];
		for (let n = 1; n <= 120; n++) {
			const number = String(n).padStart(3, '0');
			const tags = { title: `Lullaby ${number}`, artist: 'Night Owl', album: 'Lullabies' };
			args.push('-map', '0:a', '-c:a', 'flac');
			for (const [key, value] of Object.entries(tags)) args.push('-metadata', `${key}=${value}`);
			args.push(join(home, 'music', `lullaby-${number}.flac`));
		}
		await run('ffmpeg', args);
		const library = (await api('/libraries')).items[0].id;
		await expect
			.poll(async () => (await api(`/libraries/${library}`)).trackCount, { timeout: 30_000 })
			.toBe(121);
		// The search index catches up with the scan once a search notices it.
		await expect
			.poll(async () => (await api(`/libraries/${library}/search/tracks?q=lullaby&limit=1`)).total)
			.toBe(120);
		await login(page, url, username, password);

		await page.goto(`${url}/search?q=lullaby`);
		// All shows the first few, and leads to the rest.
		await expect(songTitles(page)).toHaveCount(12);
		await main(page).getByRole('link', { name: 'Show all 120' }).click();
		await expect(page).toHaveURL(/type=tracks$/);
		await expect(songTitles(page)).toHaveCount(100);
		await songTitles(page).last().scrollIntoViewIfNeeded();
		await expect(songTitles(page)).toHaveCount(120);
		// Not `innerText`: a row scrolled out of view skips its layout and reads as empty.
		const ranked = (await songTitles(page).allTextContents()).map((t) => t.trim());
		expect(new Set(ranked).size).toBe(120);

		// Sorted, the server sorts every song found, not those loaded.
		await page.goto(`${url}/search?q=lullaby&type=tracks&sort=title&order=desc`);
		await expect(songTitles(page).first()).toHaveText('Lullaby 120');
		await songTitles(page).last().scrollIntoViewIfNeeded();
		await expect(songTitles(page)).toHaveCount(120);
		await expect(songTitles(page).last()).toHaveText('Lullaby 001');
	});
});
