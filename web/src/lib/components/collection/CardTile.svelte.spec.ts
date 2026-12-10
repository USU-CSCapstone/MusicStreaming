import { page, userEvent } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Card } from '$lib/cards';
import '../../../app.css';

const played = vi.hoisted(() => [] as unknown[][]);
vi.mock('$app/state', () => ({
	page: { data: { library: { id: '11' }, tagTypes: [] }, url: new URL('https://jewelcase.test/') }
}));
vi.mock('$app/paths', () => ({
	base: '',
	assets: '',
	asset: (file: string) => file,
	resolve: (path: string) => path,
	resolveRoute: (path: string) => path,
	match: async () => null
}));
vi.mock('$lib/catalog/client.svelte', () => ({
	catalog: {
		libraries: {},
		changes: 0,
		onChanged: () => () => {},
		changedSince: () => false,
		setStreaming: () => {}
	}
}));
vi.mock('$lib/adding.svelte', async (original) => ({
	...(await original<typeof import('$lib/adding.svelte')>()),
	cardFirst: async () => ({
		tracks: [{ id: 't1' }],
		context: { type: 'album', id: '31' },
		from: undefined
	})
}));
vi.mock('$lib/player.svelte', () => ({
	player: { play: (...args: unknown[]) => played.push(args) }
}));

const { default: CardTile } = await import('./CardTile.svelte');

const album = {
	type: 'album',
	id: '31',
	href: '/albums/31',
	title: 'Signal',
	subtitle: 'Aurora Lane',
	image: null
} as Card;

const tile = () => {
	const { container } = render(CardTile, { card: album });
	// A grid cell's width, off the pointer's resting place.
	container.style.width = '175px';
	container.style.marginLeft = '200px';
};

it('plays the card from its first song with a button named for it', async () => {
	tile();
	await page.getByRole('button', { name: 'Play Signal' }).click();
	await vi.waitFor(() => expect(played).toHaveLength(1));
	expect(played[0].slice(0, 3)).toEqual([[{ id: 't1' }], 0, { type: 'album', id: '31' }]);
});

it('reaches Play by keyboard right after the link, and shows it from the link on', async () => {
	tile();
	const li = document.querySelector('li')!;
	await userEvent.unhover(li);
	expect(li.matches(':hover')).toBe(false);
	const reveal = () => getComputedStyle(li.querySelector('.reveal')!).opacity;
	await expect.poll(reveal).toBe('0');

	await userEvent.tab();
	expect(document.activeElement).toBe(page.getByRole('link', { name: /Signal/ }).element());
	await expect.poll(reveal).toBe('1');
	await userEvent.tab();
	expect(document.activeElement).toBe(page.getByRole('button', { name: 'Play Signal' }).element());
	await expect.poll(reveal).toBe('1');
});

it('restyles thousands of skipped tiles at once faster than a fixed intrinsic size lets them', async () => {
	// A modal, `inert` or a theme restyles every tile at once. With a fixed intrinsic size that
	// costs Chromium time that grows with the square of the tiles: about 67 ms for 4,000 on a
	// desktop, against 16 ms with the size each last drew. Timed against that in the same run,
	// so a busy machine slows both alike.
	const { default: CollectionView } = await import('../CollectionView.svelte');
	const cards = Array.from({ length: 4000 }, (_, i) => ({ ...album, id: String(i + 1) }));
	const drawn = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));

	/** The median time to toggle `inert` over the grid, restyling and laying out every tile. */
	async function restyle() {
		const { container, unmount } = render(CollectionView, { cards, view: 'grid' });
		Object.assign(container.style, { width: '1100px', height: '800px', overflow: 'auto' });
		// Scrolled through, as paging in would, so every tile has drawn once and is skipped again.
		for (let top = 0; top < container.scrollHeight; top += 4000) {
			container.scrollTop = top;
			await drawn();
		}
		const times = Array.from({ length: 6 }, () => {
			const start = performance.now();
			container.inert = !container.inert;
			void container.offsetHeight;
			return performance.now() - start;
		});
		unmount();
		return times.sort((a, b) => a - b)[3];
	}

	const own = await restyle();
	const fixed = document.head.appendChild(document.createElement('style'));
	fixed.textContent = 'li { contain-intrinsic-size: auto 205px !important; }';
	const reference = await restyle();
	fixed.remove();
	expect(own).toBeLessThan(reference / 2);
});

it('is one link to its page, with no ⋯', async () => {
	tile();
	await expect
		.element(page.getByRole('link', { name: /Signal/ }))
		.toHaveAttribute('href', '/albums/31');
	expect(page.getByRole('button', { name: /Actions for/ }).elements()).toHaveLength(0);
});
