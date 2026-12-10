import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SearchResponse } from '$lib/api/types';
import { QuickSearch } from './quick.svelte';

const answer = (tag: string) => ({ tag }) as unknown as SearchResponse;

/** A `run` whose answers the test settles, in any order. */
function controlled() {
	const asked: { query: string; settle: (r: SearchResponse) => void }[] = [];
	const run = vi.fn(
		(query: string) =>
			new Promise<SearchResponse>((resolve) => asked.push({ query, settle: resolve }))
	);
	return { run, asked };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('asks once typing pauses, with the last words typed', async () => {
	const { run, asked } = controlled();
	const quick = new QuickSearch(run, 100);
	quick.query = 'n';
	await vi.advanceTimersByTimeAsync(60);
	quick.query = 'night ';
	await vi.advanceTimersByTimeAsync(99);
	expect(run).not.toHaveBeenCalled();
	expect(quick.busy).toBe(true);
	await vi.advanceTimersByTimeAsync(1);
	expect(run).toHaveBeenCalledExactlyOnceWith('night');
	asked[0].settle(answer('night'));
	await vi.advanceTimersByTimeAsync(0);
	expect(quick.results).toEqual(answer('night'));
	expect(quick.busy).toBe(false);
});

it('never lets a slow answer to an older query replace a newer one', async () => {
	const { run, asked } = controlled();
	const quick = new QuickSearch(run, 10);
	quick.query = 'old';
	await vi.advanceTimersByTimeAsync(10);
	quick.query = 'new';
	await vi.advanceTimersByTimeAsync(10);
	expect(asked.map((a) => a.query)).toEqual(['old', 'new']);
	asked[1].settle(answer('new'));
	await vi.advanceTimersByTimeAsync(0);
	asked[0].settle(answer('old'));
	await vi.advanceTimersByTimeAsync(0);
	expect(quick.results).toEqual(answer('new'));
	expect(quick.busy).toBe(false);
});

it('stays busy while the newest query is unanswered, whatever an older one says', async () => {
	const { run, asked } = controlled();
	const quick = new QuickSearch(run, 10);
	quick.query = 'old';
	await vi.advanceTimersByTimeAsync(10);
	quick.query = 'new';
	asked[0].settle(answer('old'));
	await vi.advanceTimersByTimeAsync(0);
	expect(quick.results).toBeNull();
	expect(quick.busy).toBe(true);
});

it('clears at once on an empty query, and drops an answer still on its way', async () => {
	const { run, asked } = controlled();
	const quick = new QuickSearch(run, 10);
	quick.query = 'night';
	await vi.advanceTimersByTimeAsync(10);
	asked[0].settle(answer('night'));
	await vi.advanceTimersByTimeAsync(0);
	quick.query = 'again';
	await vi.advanceTimersByTimeAsync(10);
	quick.query = '  ';
	expect(quick.results).toBeNull();
	expect(quick.busy).toBe(false);
	asked[1].settle(answer('again'));
	await vi.advanceTimersByTimeAsync(0);
	expect(quick.results).toBeNull();
});

it('asks nothing for a query emptied before the pause ended', async () => {
	const { run } = controlled();
	const quick = new QuickSearch(run, 10);
	quick.query = 'night';
	quick.query = '';
	await vi.advanceTimersByTimeAsync(50);
	expect(run).not.toHaveBeenCalled();
});

it('shows no results for a search that failed, rather than an older query’s', async () => {
	const quick = new QuickSearch(async (q) => {
		if (q === 'bad') throw new Error('no');
		return answer(q);
	}, 10);
	quick.query = 'good';
	await vi.advanceTimersByTimeAsync(10);
	expect(quick.results).toEqual(answer('good'));
	quick.query = 'bad';
	await vi.advanceTimersByTimeAsync(10);
	expect(quick.results).toBeNull();
	expect(quick.busy).toBe(false);
});
