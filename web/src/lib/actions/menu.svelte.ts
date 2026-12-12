// Which target's action menu is open, and what it sits beside: one menu at a time, for the
// shell's one `ActionMenu` to present.

import type { Target } from './target';

/** What a menu opens beside: the element that opened it, or a point such as a right-click's. */
export type MenuAnchor = Element | { x: number; y: number };

/**
 * The menu that is open: whose actions, and beside what; `held` when a finger held down opened
 * it, whose lift must not dismiss it.
 */
export type OpenMenu = { target: Target; at: MenuAnchor; held?: boolean };

class ActionMenuState {
	// Raw: a target holds songs as they were given, which the menu reads and never changes.
	#current = $state.raw<OpenMenu | null>(null);

	/** The open menu, or null. Each opening is a new object, so it can be told from the next. */
	get current(): OpenMenu | null {
		return this.#current;
	}

	/**
	 * Opens `target`'s menu beside `at`, in place of any menu open; `held` when a finger still
	 * down opened it, as a long press does.
	 */
	open(target: Target, at: MenuAnchor, held = false) {
		this.#current = { target, at, ...(held && { held }) };
	}

	close() {
		this.#current = null;
	}

	/** Whether the open menu is the one `at` opened. */
	isOpenAt(at: MenuAnchor): boolean {
		return this.#current?.at === at;
	}

	/** Opens `target`'s menu beside `at`, or closes it if `at` opened the one open, as a second press does. */
	toggle(target: Target, at: MenuAnchor) {
		if (this.isOpenAt(at)) this.close();
		else this.open(target, at);
	}
}

/** The app's action menu: whichever ⋯, right-click or key opened it last. */
export const actionMenu = new ActionMenuState();
