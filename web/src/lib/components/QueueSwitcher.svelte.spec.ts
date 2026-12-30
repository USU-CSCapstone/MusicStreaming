import { page } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { KeptQueue, PlayContext } from '$lib/api/types';
import type { FromWorker, Summary } from '$lib/queue/protocol';
import { toaster } from '$lib/toast.svelte';

const fake = vi.hoisted(() => ({
	restore: (async () => null) as (id: string) => Promise<string | null>,
	restored: [] as string[],
	/** What the page told the queue worker, and how the test speaks for it. */
	worker: {
		onmessage: null as ((event: MessageEvent) => void) | null,
		postMessage() {},
		terminate() {},
		say(message: unknown) {
			this.onmessage?.({ data: message } as MessageEvent);
		}
	}
}));

vi.mock('$lib/queue/client.svelte', async (actual) => {
	const module = await actual<typeof import('$lib/queue/client.svelte')>();
	const queue = new module.QueueClient(() => fake.worker as unknown as Worker, {
		enqueue: () => {},
		onSettled: () => () => {}
	});
	queue.connect({ on: () => () => {} }, '7');
	return { ...module, queue };
});
vi.mock('$lib/controls.svelte', () => ({
	controls: { libraryId: '11', track: { id: '41', title: 'Brain Stew' } }
}));
vi.mock('$lib/player.svelte', () => ({
	player: {
		restore: (id: string) => {
			fake.restored.push(id);
			return fake.restore(id);
		}
	}
}));
vi.mock('$lib/queue/summaries', () => ({
	trackKey: (libraryId: string, trackId: string) => `${libraryId}/${trackId}`,
	lookup: async () => new Map()
}));
vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	getAlbum: async (_fetch: unknown, _library: string, id: string) => ({ title: `Album ${id}` }),
	getPlaylist: async (_fetch: unknown, _library: string, id: string) => ({ title: `Mix ${id}` })
}));

const { default: QueueSwitcher } = await import('./QueueSwitcher.svelte');

const album = (id: string): PlayContext => ({ type: 'album', id });

/** A kept queue that came from album `id`. */
const kept = (queueId: string, id: string): KeptQueue => ({
	queueId,
	context: album(id),
	lastActive: new Date().toISOString(),
	current: { libraryId: '11', trackId: null },
	upNext: 3,
	history: 1
});

/** The worker says queue `queueId`, from album `id`, is active, and the kept ones are `entries`. */
function hold(queueId: string, id: string, entries: KeptQueue[]) {
	const summary: Summary = {
		queueId,
		context: album(id),
		version: 1,
		revision: 1,
		current: null,
		playingManual: false,
		held: null,
		manual: 0,
		upNext: 2,
		history: 0,
		repeat: 'off',
		shuffled: false
	};
	fake.worker.say({ type: 'state', summary } satisfies FromWorker);
	fake.worker.say({ type: 'kept', entries } satisfies FromWorker);
}

const switcher = () => page.getByRole('group', { name: 'Switch queue' });
const named = () => switcher().getByRole('button', { name: /^Queues, now/ });

beforeEach(() => {
	fake.restored = [];
	fake.restore = async () => null;
});

describe('QueueSwitcher', () => {
	it('names the active queue, and steps to the queues beside it, back and forth', async () => {
		// Each restore makes the queue active and keeps the one it replaced, newest first.
		fake.restore = async (id) => {
			const was = { a: '1', b: '2', c: '3' } as Record<string, string>;
			const others = ['a', 'b', 'c'].filter((q) => q !== id);
			hold(
				id,
				was[id],
				others.map((q) => kept(q, was[q]))
			);
			return null;
		};
		hold('a', '1', [kept('b', '2'), kept('c', '3')]);
		render(QueueSwitcher);
		await expect.element(named()).toHaveTextContent('Album 1');
		await expect.element(switcher().getByRole('button', { name: 'Previous queue' })).toBeDisabled();

		await switcher().getByRole('button', { name: 'Next queue, Album 2' }).click();
		await expect.element(named()).toHaveTextContent('Album 2');
		// The order holds though the kept list now leads with the queue just left.
		await switcher().getByRole('button', { name: 'Next queue, Album 3' }).click();
		await expect.element(named()).toHaveTextContent('Album 3');
		await expect.element(switcher().getByRole('button', { name: 'Next queue' })).toBeDisabled();
		await switcher().getByRole('button', { name: 'Previous queue, Album 2' }).click();
		await expect.element(named()).toHaveTextContent('Album 2');
		expect(fake.restored).toEqual(['b', 'c', 'b']);
	});

	it('lists the kept queues in a dropdown, which a restore from it closes', async () => {
		hold('a', '1', [kept('b', '2')]);
		render(QueueSwitcher);
		await named().click();
		await expect.element(named()).toHaveAttribute('aria-expanded', 'true');
		const queues = page.getByRole('group', { name: 'Queues' });
		// The active queue leads, worded as the kept ones under it.
		expect(queues.element().querySelector('[aria-current="true"]')?.textContent).toMatch(
			/Album 1\s*2 up next · Brain Stew/
		);
		const list = queues.getByRole('list', { name: 'Kept queues' });
		await expect.element(list.getByRole('listitem')).toHaveTextContent('Album 2');
		await list.getByRole('button', { name: /^Restore/ }).click();
		expect(fake.restored).toEqual(['b']);
		await expect.element(queues).not.toBeInTheDocument();
	});

	it.each([
		[1280, 800],
		[390, 800]
	])('scrolls a long list of kept queues in one place, the list, at %ipx', async (w, h) => {
		await page.viewport(w, h);
		hold(
			'a',
			'1',
			Array.from({ length: 30 }, (_, i) => kept(`k${i}`, String(i + 2)))
		);
		render(QueueSwitcher);
		await named().click();
		const surface = page.getByRole('group', { name: 'Queues' }).element() as HTMLElement;
		await expect.poll(() => surface.querySelectorAll('li').length).toBe(30);
		// What can scroll: a box that clips with a scrollbar, and has more than it shows.
		const scrolls = [surface, ...surface.querySelectorAll<HTMLElement>('*')].filter((el) => {
			const { overflowX, overflowY } = getComputedStyle(el);
			const can = (o: string) => o === 'auto' || o === 'scroll';
			return (
				(can(overflowY) && el.scrollHeight > el.clientHeight + 1) ||
				(can(overflowX) && el.scrollWidth > el.clientWidth + 1)
			);
		});
		expect(scrolls.map((el) => el.className)).toEqual([expect.stringContaining('kept')]);
	});

	it('fits its row at 320px, with touch-sized buttons on the phone', async () => {
		await page.viewport(320, 700);
		hold('a', 'An album with a very long title that cannot fit', [kept('b', '2')]);
		render(QueueSwitcher);
		await expect.element(named()).toBeVisible();
		const row = switcher().element();
		expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
		expect(row.getBoundingClientRect().right).toBeLessThanOrEqual(innerWidth);
		for (const button of row.querySelectorAll('button')) {
			expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
		}
	});

	it('says why a step did not happen, and offers no step with no queue beside', async () => {
		fake.restore = async () => 'That queue is no longer kept.';
		hold('a', '1', [kept('b', '2')]);
		render(QueueSwitcher);
		await switcher().getByRole('button', { name: 'Next queue, Album 2' }).click();
		await expect.poll(() => toaster.current?.message).toBe('That queue is no longer kept.');
		await expect.element(named()).toHaveTextContent('Album 1');

		hold('a', '1', []);
		await expect.element(switcher().getByRole('button', { name: 'Next queue' })).toBeDisabled();
	});
});
