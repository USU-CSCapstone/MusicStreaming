// The user's budget for the downloads on this device (`requirements/offline.md` §5): kept in this
// browser's storage, so its tabs share it, and told to the owner's worker by the layout as Work
// offline is (`client.svelte.ts` `setBudget`).

/** The `localStorage` key that keeps the budget, a whole number of bytes; absent for none. */
const KEY = 'jewelcase.downloadBudget';

/** The budget the browser kept, or null for none, for anything else, and where it keeps nothing. */
function kept(): number | null {
	try {
		const value = localStorage.getItem(KEY);
		return value !== null && /^\d+$/.test(value) ? Number(value) : null;
	} catch {
		return null;
	}
}

/** The budget of this device's downloads; the app uses the one instance, `deviceBudget`. */
export class DeviceBudget {
	/** The budget in bytes, or null for none below what the browser allows (D11). */
	value = $state(kept());

	/** Starts following the budget other tabs of this browser set. */
	constructor() {
		globalThis.addEventListener?.('storage', (event) => {
			if (event.key === KEY) this.value = kept();
		});
	}

	/**
	 * Sets the budget, or with null takes it away, and keeps it for this browser; storage that
	 * refuses it keeps it for this tab only.
	 */
	set(value: number | null) {
		this.value = value;
		try {
			if (value === null) localStorage.removeItem(KEY);
			else localStorage.setItem(KEY, String(Math.floor(value)));
		} catch {
			// Private windows and full disks: the budget then lasts until the page closes.
		}
	}
}

/** The one instance the app and its tabs' pages read. */
export const deviceBudget = new DeviceBudget();
