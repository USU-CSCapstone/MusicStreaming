import { page as view, userEvent } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

vi.mock('$lib/api/client', () => ({ listRecentSearches: vi.fn() }));
vi.mock('$lib/search/settler', () => ({
	searchesApplied: () => Promise.resolve(),
	changeSearches: vi.fn(() => true)
}));

const { listRecentSearches } = await import('$lib/api/client');
const { changeSearches } = await import('$lib/search/settler');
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
		await vi.waitFor(() => expect(pending.has(libraryId)).toBe(true));
		pending.get(libraryId)!(query);
		pending.delete(libraryId);
	};
}

it('shows only the library on screen, whichever answer comes last', async () => {
	const answer = answers();
	const props = (libraryId: string) => ({ libraryId, onpick: () => {} });
	const { rerender } = render(RecentSearches, props('A'));
	await answer('A', 'in library A');
	await expect
		.element(view.getByRole('button', { name: 'in library A', exact: true }))
		.toBeVisible();

	await rerender(props('B'));
	// The old list goes at once, so its Clear all can't clear the new library's.
	await expect
		.element(view.getByRole('region', { name: 'Recent searches' }))
		.not.toBeInTheDocument();

	// A slow second read of A, answered after B's.
	await rerender(props('A'));
	await rerender(props('B'));
	await answer('B', 'in library B');
	await answer('A', 'late from A');
	await expect
		.element(view.getByRole('button', { name: 'in library B', exact: true }))
		.toBeVisible();
	await new Promise((settle) => setTimeout(settle, 20));
	await expect
		.element(view.getByRole('button', { name: 'late from A', exact: true }))
		.not.toBeInTheDocument();

	await userEvent.click(view.getByRole('button', { name: 'Clear all' }));
	expect(changeSearches).toHaveBeenCalledWith('clearSearches', { libraryId: 'B' });
});
