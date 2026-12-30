import { page } from 'vitest/browser';
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { LyricMatch, PlayContext, TrackSummary } from '$lib/api/types';

import { player } from '$lib/player.svelte';
import LyricMatches from './LyricMatches.svelte';

const track = (id: string, title: string, availability = 'available'): TrackSummary =>
	({
		id,
		title,
		artists: [{ id: '21', name: 'Weezer' }],
		album: { id: '31', title: 'Blue Album', artists: [], image: null },
		discNumber: 1,
		trackNumber: Number(id),
		durationUs: 200_000_000,
		releaseDate: '1994',
		tags: {},
		explicit: false,
		audio: { codec: 'flac', lossless: true },
		availability,
		sortKeys: { title: title.toLowerCase(), artist: 'weezer', album: 'blue album' },
		liked: false
	}) as TrackSummary;

const matches: LyricMatch[] = [
	{
		track: track('5', "Say It Ain't So"),
		line: { text: "Say it ain't so", startMs: 1200 },
		before: ['Flip on the telly'],
		after: ['Your drug is a heartbreaker']
	},
	{
		track: track('7', 'My Name Is Jonas'),
		line: { text: 'My name is Jonas', startMs: null },
		before: [],
		after: []
	}
];
const context: PlayContext = { type: 'search', query: 'say it', section: 'lyrics' };

let play: MockInstance<typeof player.play>;
beforeEach(() => {
	play = vi.spyOn(player, 'play').mockImplementation(() => {});
});
afterEach(() => {
	play.mockRestore();
});

describe('LyricMatches.svelte', () => {
	it('shows each song’s row with its line between the lines around it', async () => {
		render(LyricMatches, { props: { matches, context } });

		const items = page.getByRole('listitem');
		await expect
			.element(items.nth(0))
			.toHaveTextContent(
				/Say It Ain't So\s*Weezer[\s\S]*Flip on the telly\s*Say it ain't so\s*Your drug is a heartbreaker/
			);
		await expect
			.element(items.nth(1))
			.toHaveTextContent(/My Name Is Jonas\s*Weezer[\s\S]*My name is Jonas\s*$/);
		await expect.element(page.getByRole('link', { name: 'Weezer' }).first()).toBeVisible();
	});

	it('plays a match’s song from its start, then the songs after it', async () => {
		const played = vi.fn();
		render(LyricMatches, { props: { matches, context, onplay: played } });

		await page.getByRole('button', { name: 'My Name Is Jonas', exact: true }).dblClick();

		const tracks = matches.map((match) => match.track);
		expect(play.mock.calls).toEqual([[tracks, 1, context, undefined, false]]);
		expect(played).toHaveBeenCalledWith(matches[1].track);
	});

	it('offers what a song’s row does, and a missing song does not play', async () => {
		const missing = { ...matches[1], track: track('9', 'Holiday', 'missing') };
		render(LyricMatches, { props: { matches: [matches[0], missing], context } });

		await expect
			.element(page.getByRole('button', { name: "Actions for Say It Ain't So" }))
			.toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Play Holiday' }))
			.not.toBeInTheDocument();
		await page.getByText('My name is Jonas').dblClick();
		expect(play).not.toHaveBeenCalled();
	});
});
