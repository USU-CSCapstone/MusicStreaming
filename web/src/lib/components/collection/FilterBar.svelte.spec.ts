import { page } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

vi.mock('$app/state', () => ({
	page: {
		data: {
			tagTypes: [
				{ key: 'genre', tagCount: 3 },
				{ key: 'mood', tagCount: 2 }
			]
		},
		url: new URL('https://jewelcase.test/albums')
	}
}));
vi.mock('$lib/api/client', async (original) => ({
	...(await original<typeof import('$lib/api/client')>()),
	getTag: vi.fn(async (_f: unknown, _lib: string, id: string) => ({
		id,
		type: id === '30' ? 'genre' : 'mood',
		name: id === '30' ? 'Rock' : 'Calm',
		trackCount: 1,
		albumCount: 1,
		artistCount: 1
	})),
	listTags: vi.fn(async () => ({ items: [], nextCursor: null, total: 0 }))
}));

const { default: FilterBar } = await import('./FilterBar.svelte');

it('has a button for each tag type, and no chips nor Clear filters while nothing is chosen', async () => {
	render(FilterBar, { libraryId: '1', filter: { all: [], any: [] }, onfilter: () => {} });

	await expect.element(page.getByRole('button', { name: 'Genre', exact: true })).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Mood', exact: true })).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
});

it('shows each chosen tag as a chip that takes only that tag out', async () => {
	const onfilter = vi.fn();
	render(FilterBar, { libraryId: '1', filter: { all: ['30'], any: ['41'] }, onfilter });

	await page.getByRole('button', { name: 'Remove Rock' }).click();

	expect(onfilter).toHaveBeenCalledWith({ all: [], any: ['41'] });
	await expect.element(page.getByRole('button', { name: 'Remove Calm' })).toBeVisible();
});

it('clears every tag at once', async () => {
	const onfilter = vi.fn();
	render(FilterBar, { libraryId: '1', filter: { all: ['30'], any: ['41'] }, onfilter });

	await page.getByRole('button', { name: 'Clear filters' }).click();

	expect(onfilter).toHaveBeenCalledWith({ all: [], any: [] });
});
