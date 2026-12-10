import { page } from 'vitest/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { claim, remember } from '$lib/last-known';

const fake = vi.hoisted(() => ({
	libraries: {} as Record<string, object>,
	asked: [] as string[]
}));

vi.mock('$lib/catalog/client.svelte', () => ({
	catalog: {
		setStreaming: () => {},
		progress: null,
		onChanged: () => () => {},
		download: async ({ type }: { type: string }) => {
			fake.asked.push(type);
			return type === 'downloadsUsage'
				? '[]'
				: '{"done":{"items":0,"bytes":0},"downloading":{"items":0,"bytes":0},"queued":{"items":0,"bytes":0},"failed":{"items":0,"bytes":0},"art":{"items":0,"bytes":0},"wantedUnplayable":0}';
		},
		get libraries() {
			return fake.libraries;
		}
	}
}));
vi.mock('$app/state', () => ({
	page: {
		route: { id: '/settings/offline' },
		get data() {
			return {
				me: { id: '1', displayName: 'Owner', username: 'owner', role: 'owner' },
				tagTypes: []
			};
		}
	}
}));

const { default: Offline } = await import('./+page.svelte');
const { connectivity } = await import('$lib/connectivity.svelte');
const { sender } = await import('$lib/sync/sender');
const { memoryEnv } = await import('$lib/sync/store');

beforeEach(() => {
	fake.libraries = {};
	fake.asked = [];
	localStorage.clear();
});
afterEach(() => {
	vi.restoreAllMocks();
	sender.stop();
	connectivity.setWorkOffline(false);
});

it('offers to retry or discard a change set aside, but only to discard a queue change', async () => {
	const env = memoryEnv();
	const port = env.open('1');
	const aside = { rev: 'r', owner: 'tab', createdAt: 1, tries: 20, setAsideAt: 2, why: '' };
	await port.put('dead', {
		...aside,
		key: 'm',
		name: 'mark',
		scope: 'mark:1/5',
		args: { library: '1', track: '5', liked: true, what: 'like “Signal”' }
	} as never);
	await port.put('dead', {
		...aside,
		key: 'q',
		name: 'startQueue',
		scope: 'queue',
		args: {}
	} as never);
	sender.start('1', { env });
	render(Offline);
	const entry = (text: string) => page.getByRole('listitem').filter({ hasText: text });
	await expect.element(entry('Like “Signal”').getByRole('button', { name: 'Retry' })).toBeVisible();
	await expect
		.element(entry('Like “Signal”').getByRole('button', { name: 'Discard' }))
		.toBeVisible();
	await expect
		.element(entry('Start that queue').getByRole('button', { name: 'Discard' }))
		.toBeVisible();
	await expect
		.element(entry('Start that queue').getByRole('button', { name: 'Retry' }))
		.not.toBeInTheDocument();
	await expect.element(page.getByText('Everything has reached the server')).not.toBeInTheDocument();
});

it('says everything has reached the server when nothing is set aside', async () => {
	render(Offline);
	await expect.element(page.getByText('Everything has reached the server')).toBeVisible();
});

it.each([
	[true, 'The browser has agreed to keep it.'],
	[false, 'The browser has not agreed to keep it, and may clear it.']
])('says whether the browser granted persistent storage (%s)', async (granted, text) => {
	vi.spyOn(navigator.storage, 'persisted').mockResolvedValue(granted);
	render(Offline);
	await expect.element(page.getByText(text)).toBeVisible();
});

it('says plainly, per library, what the device holds and which download it left for want of room', async () => {
	claim('1');
	remember({
		libraries: {
			items: [
				{ id: '1', name: 'Main' },
				{ id: '2', name: 'Vinyl' }
			] as never
		}
	});
	fake.libraries = {
		'1': { onDevice: true, applying: false, indexed: false },
		'2': {
			onDevice: false,
			applying: false,
			indexed: false,
			noRoom: { need: 540_000_000, free: 120_000_000 }
		}
	};
	render(Offline);
	await expect.element(page.getByText('On this device', { exact: true })).toBeVisible();
	await expect
		.element(page.getByRole('region', { name: 'Libraries on this device' }).getByText('Main'))
		.toBeVisible();
	await expect.element(page.getByText('Vinyl')).toBeVisible();
	await expect
		.element(page.getByText('Not downloaded: a copy needs 540 MB free and this device has 120 MB.'))
		.toBeVisible();
});

it('says of a library already on the device that its new copy was not downloaded, and that it keeps up from the changes', async () => {
	fake.libraries = {
		'1': {
			onDevice: true,
			applying: false,
			indexed: false,
			noRoom: { need: 540_000_000, free: 120_000_000 }
		}
	};
	render(Offline);
	await expect
		.element(
			page.getByText(
				'Not downloaded again: a new copy needs 540 MB free and this device has 120 MB.'
			)
		)
		.toBeVisible();
	await expect.element(page.getByText('It keeps up with the server’s changes')).toBeVisible();
});

it('shows the Downloads section, and reads each library on the device', async () => {
	fake.libraries = { '1': { onDevice: true }, '2': { onDevice: false } };
	render(Offline);
	await expect.element(page.getByRole('heading', { name: 'Downloads', exact: true })).toBeVisible();
	await vi.waitFor(() => expect(fake.asked.sort()).toEqual(['downloadsSummary', 'downloadsUsage']));
});

it('turns Work offline on and off with its switch', async () => {
	render(Offline);
	const work = page.getByRole('switch', { name: /Work offline/ });
	await expect.element(work).not.toBeChecked();
	await work.click();
	expect(connectivity.workOffline).toBe(true);
	await work.click();
	expect(connectivity.workOffline).toBe(false);
});
