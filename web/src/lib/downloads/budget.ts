// The room the downloads may take on this device (`requirements/offline.md` §5): the budget the
// user set, if any, and what the browser still lets the origin write, the platform's ceiling (R11).
// Pure, so the engine and its specs share one rule.

/** What a check of the room is given, in bytes. */
export type Room = {
	/** The user's limit for this device, or null for none below what the browser allows (D11). */
	budget: number | null;
	/** What the downloads hold now, audio and art. */
	held: number;
	/** What the next file or image needs. */
	next: number;
	/** What `navigator.storage.estimate()` leaves (`quota - usage`), or null where it says nothing. */
	estimate: number | null;
};

/**
 * Whether `next` bytes fit under both limits, or how many bytes would have to be freed for them to,
 * and which limit stops them: the one with less left, the budget where both leave the same.
 */
export function room({ budget, held, next, estimate }: Room) {
	const underBudget = budget === null ? Infinity : budget - held;
	const onDevice = estimate ?? Infinity;
	const free = Math.min(underBudget, onDevice);
	if (next <= free) return 'ok';
	return { need: next - free, over: underBudget <= onDevice ? 'budget' : 'device' } as const;
}
