import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { rgbaToThumbHash } from 'thumbhash';

vi.mock('$app/state', () => ({ page: { data: { library: { id: '11' }, me: { id: '5' } } } }));
/** The URL the component asks for the picture at. */
const URL_ = '/api/v1/libraries/11/images/9?size=80';
vi.mock('$lib/api/client', () => ({ imageUrl: () => URL_ }));
const decode = vi.hoisted(() => ({ calls: 0 }));
vi.mock('$lib/placeholder', async (original) => {
	const { placeholderUrl } = await original<typeof import('$lib/placeholder')>();
	return {
		placeholderUrl: (hash: string) => {
			decode.calls++;
			return placeholderUrl(hash);
		}
	};
});

const { connectivity } = await import('$lib/connectivity.svelte');
const { SIGNED_IN_CACHE, imageCache, keepListed } = await import('$lib/image-cache');
const { forgetKeys, loadKey } = await import('$lib/downloads/key');
const IMAGE_CACHE = imageCache('5');
const { default: Artwork } = await import('./Artwork.svelte');

/** The base64 ThumbHash of a 4 by 4 red picture, as the server sends it. */
const hash = btoa(
	String.fromCharCode(
		...rgbaToThumbHash(
			4,
			4,
			new Uint8Array(64).map((_, i) => (i % 4 === 0 || i % 4 === 3 ? 255 : 0))
		)
	)
);
/** A 1 by 1 GIF, which a browser decodes. */
const PIXEL = Uint8Array.from(
	atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'),
	(c) => c.charCodeAt(0)
);
const props = { image: { id: '9', placeholder: hash }, seed: '9', size: 40 };

// The test says when the picture arrives: the browser never fetches it. Svelte sets a string
// `src` with `setAttribute`, so only a fetched one is dropped there.
const { setAttribute } = Element.prototype;
beforeEach(() => {
	HTMLImageElement.prototype.setAttribute = function (name: string, value: string) {
		if (name !== 'src' || /^(data|blob):/.test(value)) setAttribute.call(this, name, value);
	};
	decode.calls = 0;
});
afterEach(() => {
	HTMLImageElement.prototype.setAttribute = setAttribute;
});

/** The real picture's element, which is not the placeholder's. */
const picture = (container: Element) => container.querySelector('img:not(.thumb)')!;

describe('Artwork', () => {
	it('draws the placeholder until the image loads', async () => {
		const { container } = await render(Artwork, props);

		await vi.waitFor(() => expect(container.querySelector('img.thumb')).not.toBeNull());
		expect((container.querySelector('img.thumb') as HTMLImageElement).outerHTML).toContain(
			'data:image/png;base64,'
		);
		picture(container).dispatchEvent(new Event('load'));
		await vi.waitFor(() => expect(container.querySelector('.placeholder')).toBeNull());
		expect(container.querySelector('img.thumb')).toBeNull();
		expect(picture(container).classList).toContain('loaded');
	});

	it.each(['square', 'circle', 'stack', 'tile'] as const)(
		'still loads the image lazily as a %s',
		async (shape) => {
			const { container } = await render(Artwork, { ...props, shape });

			expect(container.querySelector('.art')!.classList).toContain(shape);
			expect(picture(container).getAttribute('loading')).toBe('lazy');
			expect(picture(container).getAttribute('decoding')).toBe('async');
			picture(container).dispatchEvent(new Event('load'));
			await vi.waitFor(() => expect(picture(container).classList).toContain('loaded'));
		}
	);

	it('keeps the placeholder when the image cannot be fetched', async () => {
		const { container } = await render(Artwork, props);

		await vi.waitFor(() => expect(container.querySelector('img.thumb')).not.toBeNull());
		picture(container).dispatchEvent(new Event('error'));
		await vi.waitFor(() => expect(container.querySelectorAll('img')).toHaveLength(1));
		expect(container.querySelector('img.thumb')).not.toBeNull();
	});

	it('draws the stand-in icon when there is no placeholder', async () => {
		const { container } = await render(Artwork, {
			...props,
			image: { id: '11', placeholder: null }
		});

		expect(container.querySelector('.placeholder svg')).not.toBeNull();
		expect(container.querySelector('img.thumb')).toBeNull();
	});

	it('does not decode the placeholder of a row far off screen until it nears', async () => {
		const target = document.body.appendChild(document.createElement('div'));
		target.style.cssText = 'position: fixed; top: 20000px; width: 40px';
		const { container } = await render(Artwork, { props, target });

		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(decode.calls).toBe(0);
		expect(container.querySelector('img.thumb')).toBeNull();

		target.style.top = '0';
		await vi.waitFor(() => expect(container.querySelector('img.thumb')).not.toBeNull());
		expect(decode.calls).toBe(1);
		target.remove();
	});

	describe('working offline', () => {
		afterEach(async () => {
			connectivity.setWorkOffline(false);
			await caches.delete(IMAGE_CACHE);
		});

		it('asks for no image the device does not keep, and shows the placeholder', async () => {
			connectivity.setWorkOffline(true);
			const { container } = await render(Artwork, props);

			await vi.waitFor(() => expect(container.querySelector('img.thumb')).not.toBeNull());
			expect(picture(container)).toBeNull();
		});

		it('reads the cache only for a picture that nears the viewport', async () => {
			connectivity.setWorkOffline(true);
			const open = vi.spyOn(caches, 'open');
			const target = document.body.appendChild(document.createElement('div'));
			target.style.cssText = 'position: fixed; top: 20000px; width: 40px';
			await render(Artwork, { props, target });

			// The test before may still be reading which libraries are listed, a cache of its own.
			await new Promise((resolve) => setTimeout(resolve, 200));
			expect(open).not.toHaveBeenCalledWith(IMAGE_CACHE);
			target.style.top = '0';
			await vi.waitFor(() => expect(open).toHaveBeenCalledWith(IMAGE_CACHE));
			target.remove();
			open.mockRestore();
		});

		it('shows a kept image from the cache, not the network', async () => {
			await (
				await caches.open(IMAGE_CACHE)
			).put(URL_, new Response(PIXEL, { headers: { 'content-type': 'image/gif' } }));
			connectivity.setWorkOffline(true);
			const { container } = await render(Artwork, props);

			await vi.waitFor(() => expect(picture(container)?.outerHTML).toContain('src="blob:'));
		});

		it('shows a downloaded image with no request', async () => {
			await keepListed('5', ['11']);
			await loadKey('5', async () => btoa(String.fromCharCode(...new Uint8Array(32).fill(3))));
			// Written by `writeArt` in a worker, as the catalog worker writes it.
			const writer = new Worker(new URL('../downloads/fake-art-worker.ts', import.meta.url), {
				type: 'module'
			});
			await new Promise((resolve, reject) => {
				writer.onmessage = ({ data }) =>
					typeof data === 'number' ? resolve(data) : reject(new Error(data));
				writer.onerror = reject;
				writer.postMessage({
					file: { user: '5', library: '11', key: '9', size: 256 },
					bytes: PIXEL,
					type: 'image/gif'
				});
			});
			writer.terminate();
			const requests = vi.spyOn(globalThis, 'fetch');
			connectivity.setWorkOffline(true);
			try {
				const { container } = await render(Artwork, props);

				await vi.waitFor(() => expect(picture(container)?.outerHTML).toContain('src="blob:'));
				const shown = await (await fetch(picture(container).getAttribute('src')!)).bytes();
				expect(shown).toEqual(PIXEL);
				expect(requests.mock.calls.filter(([url]) => !String(url).startsWith('blob:'))).toEqual([]);
			} finally {
				requests.mockRestore();
				await forgetKeys();
				await caches.delete(SIGNED_IN_CACHE);
				await (await navigator.storage.getDirectory()).removeEntry('art', { recursive: true });
			}
		});
	});
});
