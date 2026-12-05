import { page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { PinUsage, Progress } from '$lib/catalog/protocol';
import { toaster } from '$lib/toast.svelte';
import type { Summary } from '$lib/downloads/downloads.svelte';

const fake = vi.hoisted(() => ({
	usage: vi.fn(),
	summary: vi.fn(),
	unpin: vi.fn(),
	listeners: [] as ((library: string, kinds: string[]) => void)[],
	limits: ['Songs download only while Jewelcase is open.'] as string[],
	names: {} as Record<string, string>
}));
const live = $state<{ progress: Progress | null }>({ progress: null });

vi.mock('$lib/downloads/downloads.svelte', () => ({
	usage: fake.usage,
	summary: fake.summary,
	unpin: fake.unpin,
	progress: {
		get value() {
			return live.progress;
		}
	}
}));
vi.mock('$lib/catalog/client.svelte', () => ({
	catalog: {
		onChanged: (listener: (library: string, kinds: string[]) => void) => {
			fake.listeners.push(listener);
			return () => fake.listeners.splice(fake.listeners.indexOf(listener), 1);
		}
	}
}));
vi.mock('$lib/api/client', () => {
	const named = (field: string) => async (_f: unknown, library: string, id: string) => {
		const name = fake.names[`${library}/${id}`];
		if (!name) throw new Error('not found');
		return { [field]: name };
	};
	return {
		getTrack: named('title'),
		getAlbum: named('title'),
		getArtist: named('name'),
		getPlaylist: named('title')
	};
});
vi.mock('$lib/downloads/limits', () => ({
	readEnv: async () => ({}),
	limits: () => fake.limits
}));

const { default: Downloads } = await import('./Downloads.svelte');
const { deviceBudget } = await import('$lib/downloads/device-budget.svelte');

const count = (items: number, bytes: number) => ({ items, bytes });
const summaryOf = (over: Partial<Summary> = {}): Summary => ({
	queued: count(0, 0),
	downloading: count(0, 0),
	done: count(0, 0),
	failed: count(0, 0),
	unplayable: count(0, 0),
	wanted: 0,
	wantedDone: 0,
	wantedUnplayable: 0,
	art: count(0, 0),
	...over
});
const pin = (kind: PinUsage['kind'], id: string, tracks = 1, bytes = 1_000_000, gone = false) => ({
	kind,
	id,
	tracks,
	bytes,
	gone
});
const progress = (over: Partial<Progress> = {}): Progress => ({
	active: 0,
	done: 0,
	total: 0,
	bytes: 0,
	...over
});
const mine = [{ id: 'l1', name: 'Home' }];
/** Announces a change to the downloads of `library` the way the catalog does. */
const announce = (library = 'l1') =>
	fake.listeners.forEach((listener) => listener(library, ['downloads']));

/** Waits until the browser has told the section whether it is in view. */
const seen = () =>
	new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

beforeEach(() => {
	fake.usage.mockReset().mockResolvedValue([]);
	fake.summary.mockReset().mockResolvedValue(summaryOf());
	fake.unpin.mockReset().mockResolvedValue(undefined);
	fake.limits = ['Songs download only while Jewelcase is open.'];
	fake.names = {};
	live.progress = null;
	localStorage.clear();
	deviceBudget.set(null);
	vi.spyOn(navigator.storage, 'estimate').mockResolvedValue({ quota: 10_000_000_000, usage: 0 });
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	document.body.replaceChildren();
});

it('says what is downloading, how far, what remains, and the songs this browser cannot play', async () => {
	fake.summary.mockResolvedValue(summaryOf({ wantedUnplayable: 2 }));
	live.progress = progress({ active: 1, done: 3, total: 10 });
	render(Downloads, { libraries: mine });
	await expect
		.element(page.getByText('3 songs of 10 songs downloaded, 7 songs left.'))
		.toBeVisible();
	await expect.element(page.getByText(/2 songs can’t be played in this browser/)).toBeVisible();
	await expect.element(page.getByText('Downloading 1 song now.')).toBeVisible();

	live.progress = progress({ done: 3, total: 10 });
	await expect.element(page.getByText(/Downloading/)).not.toBeInTheDocument();

	live.progress = progress({ done: 10, total: 10 });
	await expect.element(page.getByText('10 songs of 10 songs downloaded.')).toBeVisible();
});

it('breaks usage down by library and by pin, names each pin, and says once that a shared song counts in both', async () => {
	fake.names = { 'l1/a1': 'Signal', 'l1/p1': 'Kept Mix', 'l2/a9': 'Elsewhere' };
	fake.usage.mockImplementation(async (library: string) =>
		library === 'l1'
			? [
					pin('album', 'a1', 3, 30_000_000),
					pin('playlist', 'p1', 2, 20_000_000),
					pin('track', 't7')
				]
			: [pin('album', 'a9', 4, 40_000_000)]
	);
	render(Downloads, {
		libraries: [
			{ id: 'l1', name: 'Home' },
			{ id: 'l2', name: 'Work' }
		]
	});
	const signal = page.getByRole('listitem').filter({ hasText: 'Signal' });
	await expect.element(signal).toHaveTextContent('3 songs · 30 MB space used');
	await expect
		.element(page.getByRole('listitem').filter({ hasText: 'Kept Mix' }))
		.toHaveTextContent('2 songs · 20 MB space used');
	// A pin whose name cannot be read is still named by what it is.
	await expect.element(page.getByRole('listitem').filter({ hasText: 'A song' })).toBeVisible();
	await expect.element(page.getByRole('heading', { name: 'Home' })).toBeVisible();
	await expect.element(page.getByRole('heading', { name: 'Work' })).toBeVisible();
	await expect.element(page.getByRole('listitem').filter({ hasText: 'Elsewhere' })).toBeVisible();
	await expect.element(page.getByText(/counted in each/)).toBeVisible();
});

it('counts a library’s art once, not in each pin', async () => {
	fake.summary.mockImplementation(async (library: string) =>
		summaryOf({
			done: count(5, 50_000_000),
			art: library === 'l1' ? count(4, 3_000_000) : count(2, 1_000_000)
		})
	);
	fake.usage.mockResolvedValue([pin('album', 'a1'), pin('album', 'a2')]);
	render(Downloads, {
		libraries: [
			{ id: 'l1', name: 'Home' },
			{ id: 'l2', name: 'Work' }
		]
	});
	// Each is found once, though each library lists two pins.
	await expect.element(page.getByText('Art uses 3 MB.')).toBeVisible();
	await expect.element(page.getByText('Art uses 1 MB.')).toBeVisible();
});

it('caps the limit at what the browser allows, and No limit takes it away', async () => {
	render(Downloads, { libraries: mine });
	await expect.element(page.getByText(/about 10 GB/)).toBeVisible();
	const input = page.getByLabelText('Limit in GB');
	await expect.element(page.getByText(/allows up to 10 GB/)).toBeVisible();

	await input.fill('2.5');
	await userEvent.keyboard('{Enter}');
	expect(deviceBudget.value).toBe(2_500_000_000);
	await expect.element(page.getByText('Downloads may use up to 2.5 GB.')).toBeVisible();

	await input.fill('50');
	await page.getByRole('button', { name: 'Set limit' }).click();
	expect(deviceBudget.value).toBe(10_000_000_000);
	await expect.element(input).toHaveValue(10);

	await page.getByRole('button', { name: 'No limit' }).click();
	expect(deviceBudget.value).toBeNull();
	await expect.element(page.getByText(/^No limit: downloads may use up to/)).toBeVisible();
});

it.each([
	['server', undefined, /the server did not answer/, null],
	['offline', undefined, /device is offline/, null],
	[
		'device',
		{ need: 2_000_000_000 },
		/this device is full\. About 2 GB more is needed\./,
		/storage settings/
	],
	['device', {}, /^Downloads are paused because this device is full\.$/, /storage settings/],
	[
		'budget',
		{ need: 500_000_000 },
		/over your limit\. About 500 MB more is needed\./,
		/Raise the limit/
	],
	[
		'budget',
		{},
		/^Downloads are paused because they would go over your limit\.$/,
		/Raise the limit/
	]
] as const)(
	'a queue paused for %s says why and how to free space (%j)',
	async (reason, numbers, said, fix) => {
		live.progress = progress({ total: 4, done: 1, paused: { reason, ...numbers } });
		render(Downloads, { libraries: mine });
		await expect.element(page.getByText(said)).toBeVisible();
		if (fix) await expect.element(page.getByText(fix)).toBeVisible();
		else
			await expect
				.element(page.getByText(/Raise the limit|storage settings/))
				.not.toBeInTheDocument();
		// Only a budget pause has a button to the limit; the other ways are said, not offered.
		const change = expect.element(page.getByRole('button', { name: 'Change the limit' }));
		if (reason === 'budget') await change.toBeVisible();
		else await change.not.toBeInTheDocument();
	}
);

it('says it is checking while the owner checks, and shows no pause meanwhile', async () => {
	live.progress = progress({ checking: true, paused: { reason: 'offline' } });
	render(Downloads, { libraries: mine });
	await expect.element(page.getByText('Checking what’s on this device…')).toBeVisible();
	await expect.element(page.getByText(/device is offline/)).not.toBeInTheDocument();

	live.progress = progress({ paused: { reason: 'offline' } });
	await expect.element(page.getByText(/device is offline/)).toBeVisible();
	await expect.element(page.getByText('Checking what’s on this device…')).not.toBeInTheDocument();
});

it('lists a gone pin by what it was, with what it holds, and removes it with a read at once', async () => {
	fake.usage.mockResolvedValueOnce([pin('album', 'a1', 0, 0, true)]).mockResolvedValue([]);
	render(Downloads, { libraries: mine });
	await expect.element(page.getByText('A removed album')).toBeVisible();
	await page.getByRole('button', { name: 'Remove download of A removed album' }).click();
	expect(fake.unpin).toHaveBeenCalledWith('album', 'l1', 'a1');
	await expect.element(page.getByText('A removed album')).not.toBeInTheDocument();
	expect(fake.usage).toHaveBeenCalledTimes(2);
});

it('removes a pin from its row', async () => {
	fake.names = { 'l1/a1': 'Signal' };
	fake.usage.mockResolvedValue([pin('album', 'a1')]);
	render(Downloads, { libraries: mine });
	await page.getByRole('button', { name: 'Remove download of Signal' }).click();
	expect(fake.unpin).toHaveBeenCalledWith('album', 'l1', 'a1');
});

it('lists the limits of this browser, and no heading where there are none', async () => {
	fake.limits = [
		'Songs download only while Jewelcase is open.',
		'Downloads play only on iOS 18 or later.'
	];
	const shown = render(Downloads, { libraries: mine });
	await expect.element(page.getByRole('heading', { name: 'Limits of this browser' })).toBeVisible();
	await expect.element(page.getByText('Downloads play only on iOS 18 or later.')).toBeVisible();
	shown.unmount();

	fake.limits = [];
	render(Downloads, { libraries: mine });
	await expect.element(page.getByRole('heading', { name: 'Downloads' })).toBeVisible();
	await expect
		.element(page.getByRole('heading', { name: 'Limits of this browser' }))
		.not.toBeInTheDocument();
});

it('reads on opening, reads nothing for an announcement it cannot be seen for, and reads once it is seen', async () => {
	// The section's view is told by hand: a page the suite runs in the background draws no frames,
	// so a real scroll there may never reach the observer.
	let view: (entries: { isIntersecting: boolean }[]) => void = () => {};
	vi.stubGlobal(
		'IntersectionObserver',
		class {
			constructor(callback: typeof view) {
				view = callback;
			}
			observe() {}
			disconnect() {}
		}
	);
	try {
		render(Downloads, { libraries: mine });
		view([{ isIntersecting: false }]);
		await vi.waitFor(() => expect(fake.usage).toHaveBeenCalledTimes(1));

		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		announce();
		await vi.advanceTimersByTimeAsync(30_000);
		expect(fake.usage).toHaveBeenCalledTimes(1);

		view([{ isIntersecting: true }]);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(fake.usage).toHaveBeenCalledTimes(2);
	} finally {
		vi.unstubAllGlobals();
	}
});

it('reads nothing for an announcement while the tab is hidden', async () => {
	render(Downloads, { libraries: mine });
	await seen();
	await vi.waitFor(() => expect(fake.usage).toHaveBeenCalledTimes(1));

	/** Makes the tab hidden or shown, as the browser does. */
	const hide = (hidden: boolean) => {
		Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
		document.dispatchEvent(new Event('visibilitychange'));
	};
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	try {
		hide(true);
		announce();
		await vi.advanceTimersByTimeAsync(30_000);
		expect(fake.usage).toHaveBeenCalledTimes(1);

		hide(false);
		await vi.advanceTimersByTimeAsync(2_000);
		expect(fake.usage).toHaveBeenCalledTimes(2);
	} finally {
		Reflect.deleteProperty(document, 'hidden');
	}
});

it('reads at most once per floor for a burst of announcements while a download runs', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	render(Downloads, { libraries: mine });
	await seen();
	await vi.advanceTimersByTimeAsync(0);
	expect(fake.usage).toHaveBeenCalledTimes(1);

	live.progress = progress({ active: 1, done: 1, total: 5 });
	// Twenty seconds of announcements, one a second: a read at ten seconds and one at twenty.
	for (let i = 0; i < 20; i++) {
		announce();
		await vi.advanceTimersByTimeAsync(1_000);
	}
	expect(fake.usage).toHaveBeenCalledTimes(3);
});

it('reads at most three times in twenty seconds when the queue reports the engine’s per-file pattern', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	render(Downloads, { libraries: mine });
	await seen();
	await vi.advanceTimersByTimeAsync(0);
	expect(fake.usage).toHaveBeenCalledTimes(1);

	// Each file announces as it starts, while the last file's end left `active` at 0.
	for (let i = 0; i < 40; i++) {
		announce();
		live.progress = progress({ active: 1, done: i, total: 100 });
		await vi.advanceTimersByTimeAsync(250);
		announce();
		live.progress = progress({ active: 0, done: i + 1, total: 100 });
		await vi.advanceTimersByTimeAsync(250);
	}
	expect(fake.usage.mock.calls.length).toBeLessThanOrEqual(3);
});

it('does not read for a scheduled refresh once the tab is hidden, and reads when it is shown', async () => {
	render(Downloads, { libraries: mine });
	await seen();
	await vi.waitFor(() => expect(fake.usage).toHaveBeenCalledTimes(1));

	/** Makes the tab hidden or shown, as the browser does. */
	const hide = (hidden: boolean) => {
		Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
		document.dispatchEvent(new Event('visibilitychange'));
	};
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	try {
		announce();
		hide(true);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(fake.usage).toHaveBeenCalledTimes(1);

		hide(false);
		await vi.advanceTimersByTimeAsync(11_000);
		expect(fake.usage).toHaveBeenCalledTimes(2);
	} finally {
		Reflect.deleteProperty(document, 'hidden');
	}
});

it('reads at once after this tab removes a pin, not after the gathering delay', async () => {
	fake.names = { 'l1/a1': 'Signal' };
	fake.usage.mockResolvedValue([pin('album', 'a1')]);
	render(Downloads, { libraries: mine });
	const remove = page.getByRole('button', { name: 'Remove download of Signal' });
	await expect.element(remove).toBeVisible();
	await vi.waitFor(() => expect(fake.usage).toHaveBeenCalledTimes(1));

	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	await remove.click();
	await vi.advanceTimersByTimeAsync(10);
	expect(fake.usage).toHaveBeenCalledTimes(2);
});

it('keeps one read in flight, and follows it with one more for any number asked meanwhile', async () => {
	render(Downloads, { libraries: mine });
	await seen();
	await vi.waitFor(() => expect(fake.usage).toHaveBeenCalledTimes(1));

	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	let release = () => {};
	fake.usage.mockImplementationOnce(() => new Promise((done) => (release = () => done([]))));
	await vi.advanceTimersByTimeAsync(11_000);
	announce();
	await vi.advanceTimersByTimeAsync(1_000);
	expect(fake.usage).toHaveBeenCalledTimes(2);

	announce();
	announce();
	await vi.advanceTimersByTimeAsync(30_000);
	expect(fake.usage).toHaveBeenCalledTimes(2);

	release();
	await vi.advanceTimersByTimeAsync(11_000);
	expect(fake.usage).toHaveBeenCalledTimes(3);
	await vi.advanceTimersByTimeAsync(30_000);
	expect(fake.usage).toHaveBeenCalledTimes(3);
});

it('reads nothing for other kinds of change, or for a library it does not list', async () => {
	render(Downloads, { libraries: mine });
	await seen();
	await vi.waitFor(() => expect(fake.usage).toHaveBeenCalledTimes(1));

	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	fake.listeners.forEach((listener) => listener('l1', ['tracks']));
	announce('other');
	await vi.advanceTimersByTimeAsync(30_000);
	expect(fake.usage).toHaveBeenCalledTimes(1);
});

it('counts only the libraries listed for the unplayable songs and the shared-song note', async () => {
	fake.summary.mockResolvedValue(summaryOf({ wantedUnplayable: 2 }));
	fake.usage.mockResolvedValue([pin('album', 'a1'), pin('album', 'a2')]);
	const shown = render(Downloads, { libraries: mine });
	await expect.element(page.getByText(/2 songs can’t be played/)).toBeVisible();
	await expect.element(page.getByText(/counted in each/)).toBeVisible();

	await shown.rerender({ libraries: [] });
	await expect.element(page.getByText(/can’t be played/)).not.toBeInTheDocument();
	await expect.element(page.getByText(/counted in each/)).not.toBeInTheDocument();
});

it('counts the bytes of queued and failed part-way files in a library’s total', async () => {
	fake.summary.mockResolvedValue(
		summaryOf({
			done: count(1, 10_000_000),
			downloading: count(1, 2_000_000),
			queued: count(1, 3_000_000),
			failed: count(1, 4_000_000)
		})
	);
	render(Downloads, { libraries: mine });
	await expect.element(page.getByText(/1 song downloaded, using\s+19 MB/)).toBeVisible();
});

it('says a failed removal in plain words, without the owner’s text', async () => {
	fake.names = { 'l1/a1': 'Signal' };
	fake.usage.mockResolvedValue([pin('album', 'a1')]);
	fake.unpin.mockRejectedValue(new Error('the catalog is for another account'));
	render(Downloads, { libraries: mine });
	await page.getByRole('button', { name: 'Remove download of Signal' }).click();
	await vi.waitFor(() =>
		expect(toaster.current?.message).toBe('Couldn’t remove the download of Signal. Try again.')
	);
});
