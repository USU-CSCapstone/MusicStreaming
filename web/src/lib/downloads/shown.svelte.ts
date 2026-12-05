// How a page asks the download states for what it shows: the entities in view, rows and cards
// through one shared observer, a header's own entity while it is there.

import type { Attachment } from 'svelte/attachments';
import type { DownloadStatus, PinKind } from '$lib/catalog/protocol';
import { downloadsEnabled } from './flag';
import { type DownloadStates, states } from './states.svelte';

/** How far outside the viewport an element counts as in view, so its state is there as it scrolls in. */
const MARGIN = '200px';

/** What each observed element does as it enters or leaves the view. */
const watchers = new WeakMap<Element, (visible: boolean) => void>();

/** The one observer all rows and cards share, made when first needed. */
let observer: IntersectionObserver | undefined;

/** Tells the watcher of each element that crossed the view's edge, whether it is now in. */
function observe(el: Element, watcher: (visible: boolean) => void): () => void {
	observer ??= new IntersectionObserver(
		(entries) => {
			for (const entry of entries) watchers.get(entry.target)?.(entry.isIntersecting);
		},
		{ rootMargin: MARGIN }
	);
	watchers.set(el, watcher);
	observer.observe(el);
	return () => {
		observer?.unobserve(el);
		watchers.delete(el);
	};
}

/**
 * An attachment for the element of one row or card: `store` shows `id` while the element is in
 * view, and lets it go when it leaves or is removed. Nothing with the downloads off.
 */
export function shownInView(store: DownloadStates, id: string): Attachment {
	return (el) => {
		if (!downloadsEnabled()) return;
		let release: (() => void) | undefined;
		const stop = observe(el, (visible) => {
			if (visible && !release) release = store.show([id]);
			else if (!visible) {
				release?.();
				release = undefined;
			}
		});
		return () => {
			stop();
			release?.();
		};
	};
}

/**
 * The state of one entity a page shows as a whole, such as its header's: shown while the calling
 * component lives, and followed as `entity` changes. Call during component setup.
 */
export function shownStatus(entity: () => { kind: PinKind; library: string; id: string }) {
	const store = $derived(states(entity().kind, entity().library));
	$effect(() => {
		if (downloadsEnabled()) return store.show([entity().id]);
	});
	return {
		get status(): DownloadStatus | undefined {
			return store.get(entity().id);
		}
	};
}
