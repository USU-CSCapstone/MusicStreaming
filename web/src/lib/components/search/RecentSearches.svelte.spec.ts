import { page as view } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

vi.mock('$lib/api/client', () => ({ listRecentSearches: vi.fn() }));
const here = vi.hoisted(() => ({
	/** How many changes to recent searches this tab has made. */
	made: 0,
	/** Who listens for the device's copy changing. */
	listeners: new Set<(library: string, kinds: readonly string[]) => void>()
}));
vi.mock('$lib/search/settler', () => ({
	searchesReadable: () => Promise.resolve(),
	searchChanges: () => here.made,
	changeSearches: vi.fn(() => true)
}));
vi.mock('$lib/catalog/client.svelte', () => ({
	catalog: {
		changes: 0,
		changedSince: () => false,
		onChanged(listener: (library: string, kinds: readonly string[]) => void) {
			here.listeners.add(listener);
			return () => here.listeners.delete(listener);
		}
	}
}));

const { listRecentSearches } = await import('$lib/api/client');
const { default: RecentSearches } = await import('./RecentSearches.svelte');

/** Answers each library's read when the test says so. */
function answers() {
	const pending = new Map<string, (query: string) => void>();
	vi.mocked(listRecentSearches).mockImplementation(
		(_fetch, libraryId) =>
			new Promise((resolve) =>
				pending.set(libraryId as string, (query) =>
					resolve({ items: [{ id: `${libraryId}-1`, query }] } as never)
				)
			)
	);
	return async (libraryId: string, query: string) => {
		// A read for a change to the device's copy comes a moment after it (`RELOAD_MS`).
		await vi.waitFor(() => expect(pending.has(libraryId)).toBe(true), { timeout: 5000 });
		pending.get(libraryId)!(query);
		pending.delete(libraryId);
	};
}

it('reads again when the device’s copy of the searches changes', async () => {
	const answer = answers();
	render(RecentSearches, { libraryId: 'C', onpick: () => {} });
	// A copy that has just taken over from the server may not hold the newest search yet.
	await answer('C', 'held at first');
	await expect
		.element(view.getByRole('button', { name: 'held at first', exact: true }))
		.toBeVisible();
	const reads = vi.mocked(listRecentSearches).mock.calls.length;
	for (const listener of here.listeners) listener('C', ['albums']);
	for (const listener of here.listeners) listener('D', ['searches']);
	for (const listener of here.listeners) listener('C', ['searches']);
	await answer('C', 'kept meanwhile');
	await expect
		.element(view.getByRole('button', { name: 'kept meanwhile', exact: true }), { timeout: 5000 })
		.toBeVisible();
	// Once for the burst: neither another kind nor another library is read for.
	expect(vi.mocked(listRecentSearches).mock.calls.length).toBe(reads + 1);
});

it('reads again where a change was made here while the list was read', async () => {
	const answer = answers();
	render(RecentSearches, { libraryId: 'E', onpick: () => {} });
	await vi.waitFor(() => expect(listRecentSearches).toHaveBeenCalledWith(fetch, 'E'));
	here.made++;
	await answer('E', 'read before the change');
	await answer('E', 'read after the change');
	await expect
		.element(view.getByRole('button', { name: 'read after the change', exact: true }))
		.toBeVisible();
	await expect
		.element(view.getByRole('button', { name: 'read before the change', exact: true }))
		.not.toBeInTheDocument();
});
