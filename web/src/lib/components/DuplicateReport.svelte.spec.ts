import { page } from 'vitest/browser';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { ApiError } from '$lib/api/root';
import type { DuplicateGroup, DuplicatePage } from '$lib/api/types';

const fake = vi.hoisted(() => ({
	/** What the server answers each ask, in turn: a page, or an error to throw. */
	answers: [] as unknown[],
	asked: [] as { cursor?: string; limit?: number }[],
	played: [] as unknown[]
}));

vi.mock('$app/paths', () => ({
	base: '/jc',
	assets: '',
	asset: (file: string) => file,
	resolve: (path: string, params?: Record<string, string>) =>
		`/jc${path.replace(/\[(\w+)\]/g, (_, key) => params?.[key] ?? '')}`,
	resolveRoute: (path: string) => `/jc${path}`,
	match: async () => null
}));
vi.mock('$lib/api/client', async (original) => ({
	...(await original<object>()),
	adminListDuplicates: async (_f: unknown, _library: string, query: object) => {
		fake.asked.push(query);
		const answer = fake.answers.shift();
		if (answer instanceof Error) throw answer;
		return answer;
	}
}));
vi.mock('$lib/player.svelte', () => ({
	player: { play: (...args: unknown[]) => fake.played.push(args) }
}));

const { default: DuplicateReport } = await import('./DuplicateReport.svelte');

let next = 1;
/** One copy as the server sends it, with the format and path that tell it apart. */
function copy(title: string, path: string, codec = 'flac', lossless = true) {
	const id = String(next++);
	return {
		track: {
			id,
			title,
			artists: [{ id: '5', name: 'Aurora Lane' }],
			album: { id: '9', title: 'Signal', artists: [], image: null },
			durationUs: 61_000_000,
			availability: 'available',
			audio: { codec, lossless }
		},
		path
	};
}

const group = (kind: DuplicateGroup['kind'], ...tracks: ReturnType<typeof copy>[]) =>
	({ id: String(next++), kind, tracks }) as unknown as DuplicateGroup;

const report = (items: DuplicateGroup[], nextCursor: string | null = null): DuplicatePage => ({
	items,
	nextCursor
});

beforeEach(() => {
	fake.answers = [];
	fake.asked = [];
	fake.played = [];
	next = 1;
});

it('lists each group with every copy’s title, format, quality and path', async () => {
	render(DuplicateReport, {
		libraryId: '11',
		first: report([
			group(
				'sameAudio',
				copy('Signal Part 1', 'Aurora Lane/Signal/01.flac'),
				copy('Signal Part 1', 'Backup/01.mp3', 'mp3', false)
			)
		]),
		playable: true
	});
	await expect.element(page.getByRole('heading', { name: 'Same audio' })).toBeVisible();
	await expect.element(page.getByText('Aurora Lane/Signal/01.flac')).toBeVisible();
	await expect.element(page.getByText('Backup/01.mp3')).toBeVisible();
	await expect.element(page.getByText('FLAC · Lossless')).toBeVisible();
	await expect.element(page.getByText('MP3 · Lossy')).toBeVisible();
	await expect.element(page.getByRole('link', { name: 'Signal Part 1' }).first()).toBeVisible();
});

it('labels a match by sound as likely', async () => {
	render(DuplicateReport, {
		libraryId: '11',
		first: report([group('sameRecording', copy('A', 'a.flac'), copy('A', 'a.mp3', 'mp3', false))]),
		playable: true
	});
	await expect
		.element(page.getByRole('heading', { name: 'Likely the same recording' }))
		.toBeVisible();
});

it('plays the copy whose button is pressed', async () => {
	render(DuplicateReport, {
		libraryId: '11',
		first: report([group('sameAudio', copy('A', 'one/a.flac'), copy('A', 'two/a.flac'))]),
		playable: true
	});
	await page.getByRole('button', { name: 'Play A: two/a.flac' }).click();
	expect(fake.played).toHaveLength(1);
	expect((fake.played[0] as unknown[][])[0]).toMatchObject([{ title: 'A' }]);
});

it('offers neither play nor links for a library the app is not showing', async () => {
	render(DuplicateReport, {
		libraryId: '12',
		first: report([group('sameAudio', copy('A', 'one/a.flac'), copy('A', 'two/a.flac'))]),
		playable: false
	});
	await expect.element(page.getByText('two/a.flac')).toBeVisible();
	await expect.element(page.getByRole('button', { name: /^Play/ })).not.toBeInTheDocument();
	await expect.element(page.getByRole('link', { name: 'A' })).not.toBeInTheDocument();
});

it('says no duplicates were found for an empty report', async () => {
	render(DuplicateReport, { libraryId: '11', first: report([]), playable: true });
	await expect.element(page.getByText(/^No duplicates found\./)).toBeVisible();
	await expect.element(page.getByText(/not analysed/i)).not.toBeInTheDocument();
	await expect.element(page.getByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
});

it('loads further groups, a small page at a time', async () => {
	fake.answers = [
		report([group('sameTags', copy('Later', 'later/1.flac'), copy('Later', 'later/2.flac'))])
	];
	render(DuplicateReport, {
		libraryId: '11',
		first: report(
			[group('sameAudio', copy('Early', 'early/1.flac'), copy('Early', 'early/2.flac'))],
			'c1'
		),
		playable: true
	});
	await page.getByRole('button', { name: 'Load more' }).click();
	await expect.element(page.getByText('later/2.flac')).toBeVisible();
	await expect.element(page.getByText('early/1.flac')).toBeVisible();
	expect(fake.asked).toEqual([{ cursor: 'c1', limit: 25 }]);
	await expect.element(page.getByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
});

it('starts again from the first page when a recompute replaced the report', async () => {
	fake.answers = [
		new ApiError(410, 'cursor_expired', 'The report was recomputed.'),
		report([group('sameTags', copy('Fresh', 'fresh/1.flac'), copy('Fresh', 'fresh/2.flac'))])
	];
	render(DuplicateReport, {
		libraryId: '11',
		first: report([group('sameAudio', copy('Old', 'old/1.flac'), copy('Old', 'old/2.flac'))], 'c1'),
		playable: true
	});
	await page.getByRole('button', { name: 'Load more' }).click();
	await expect.element(page.getByText('fresh/1.flac')).toBeVisible();
	await expect.element(page.getByText('old/1.flac')).not.toBeInTheDocument();
	expect(fake.asked).toEqual([{ cursor: 'c1', limit: 25 }, { limit: 25 }]);
	await expect.element(page.getByRole('status')).toBeVisible();
});
