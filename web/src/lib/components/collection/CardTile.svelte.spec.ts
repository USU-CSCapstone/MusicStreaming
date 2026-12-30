import { page, userEvent } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Card } from '$lib/cards';
import { contrast, stacked } from '$lib/test-contrast';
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

it('draws a tag’s name and count on its tile, readable whatever the colour', async () => {
	const tag = { ...album, type: 'tag', shape: 'tile', title: 'Ska', subtitle: '12 songs' } as Card;
	const { container } = render(CardTile, { card: tag });
	container.style.width = '175px';
	const words = page.getByText('12 songs').element() as HTMLElement;
	const art = container.querySelector<HTMLElement>('.art')!;
	expect(words.getBoundingClientRect().bottom).toBeLessThan(art.getBoundingClientRect().bottom);
	expect(getComputedStyle(words).opacity).toBe('1');

	// The gradient's lighter end, where the words start, at every hue.
	const ground = art.querySelector<HTMLElement>('.placeholder')!;
	const worst = Array.from({ length: 72 }, (_, i) => {
		ground.style.setProperty('--hue', String(i * 5));
		const lightest = getComputedStyle(ground).backgroundImage.match(/oklch\([^)]*\)/)![0];
		return contrast(stacked(getComputedStyle(words).color), stacked(lightest));
	});
	expect(Math.min(...worst)).toBeGreaterThanOrEqual(4.5);
});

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

it('is skipped off screen holding the height it last drew, not a fixed one', async () => {
	// A modal, `inert` or a theme restyles every tile at once. In Chromium a fixed intrinsic size
	// makes that cost the square of the tiles: about 67 ms for 4,000 on a desktop, against 16 ms
	// with the size each last drew. Checked by its style, since timing it differs by machine.
	tile();
	const li = document.querySelector('li')!;
	expect(getComputedStyle(li).contentVisibility).toBe('auto');
	expect(getComputedStyle(li).containIntrinsicHeight).toBe('auto none');
	expect(getComputedStyle(li).containIntrinsicWidth).toBe('auto none');
});

it('is one link to its page, with no ⋯', async () => {
	tile();
	await expect
		.element(page.getByRole('link', { name: /Signal/ }))
		.toHaveAttribute('href', '/albums/31');
	expect(page.getByRole('button', { name: /Actions for/ }).elements()).toHaveLength(0);
});
