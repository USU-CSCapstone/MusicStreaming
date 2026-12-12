// The phone's player (`NowPlaying.svelte`): whether it is open, which of its tabs is chosen, and
// getting out of it. It is open while the history entry it pushed is the current one
// (`page.state.nowPlaying`, shallow routing), so the browser's Back closes it without leaving the
// page; any other way out goes back first, so that entry never lingers. Each opening pushes its own
// token: a page's data loading again clears `page.state` but not the entry's, and that entry,
// reached by Back later, must not read as this opening's.

import { goto, pushState } from '$app/navigation';
import { page } from '$app/state';
import type { PlayerTab } from './components/QueueTabs.svelte';

/** Where a request to show the player asked to be: at its top, or scrolled to its tabs. */
export type ShowRequest = { tabs: boolean };

let tab = $state<PlayerTab>('upNext');
let request = $state.raw<ShowRequest>({ tabs: false });
// The token of the latest opening, which the entry it pushed carries.
let token = $state<string>();
// The leave under way and where it ends, so a second navigation before the browser has gone back
// changes the destination instead of going back again.
let leaving: Promise<void> | null = null;
let destination: URL;

/** Goes back one entry and resolves once the browser has moved there. */
function back(): Promise<void> {
	return new Promise((moved) => {
		addEventListener('popstate', () => moved(), { once: true });
		history.back();
	});
}

/** The phone's player's state: open or not, its tab, and the ways in and out. */
export const nowPlaying = {
	get open(): boolean {
		return token !== undefined && page.state.nowPlaying === token;
	},
	get tab(): PlayerTab {
		return tab;
	},
	/**
	 * The latest request to show the player. Each is a new object, so the player sees a request
	 * repeated (scrolling to the tabs again) as well as a changed one.
	 */
	get request(): ShowRequest {
		return request;
	},
	choose(t: PlayerTab) {
		tab = t;
	},
	/** Opens the player at its top or, given a tab, scrolled to that tab; already open, it moves there. */
	show(at?: PlayerTab) {
		if (at) tab = at;
		request = { tabs: at !== undefined };
		if (this.open) return;
		token = Math.random().toString(36).slice(2);
		pushState('', { nowPlaying: token });
	},
	/** Closes the player, as Back does. */
	async close() {
		if (this.open) await back();
	},
	/**
	 * Closes the player, then goes to `to`, so the entry the player pushed is not left behind it.
	 * Asked again while that is under way, it goes to the latest `to` and goes back only once.
	 */
	leave(to: URL): Promise<void> {
		destination = to;
		leaving ??= (async () => {
			await this.close();
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- a navigation's own URL, already resolved
			await goto(destination, { replaceState: destination.href === location.href });
		})().finally(() => (leaving = null));
		return leaving;
	}
};
