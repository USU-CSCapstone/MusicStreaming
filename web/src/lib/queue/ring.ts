// The order the queue switcher steps through the account's queues in (`requirements/queue.md`
// §6): the active one and the kept ones. Restoring a queue makes it active and keeps the one it
// replaces, which reorders a list kept by when each was last active; stepping through that list
// would only swap the two newest. So the switcher keeps its own order from one change to the
// next, in which each queue stays where it was first seen: a newly active queue first, as the
// newest, and a kept one not seen before last, after those that are. A queue that goes, even for
// a moment as a restore is under way, keeps its place, and is left out only of what is shown.

/** The order after a change: `order`, with `current` before it and `kept` after it where new. */
export function ringOrder(
	order: readonly string[],
	current: string | null,
	kept: readonly { queueId: string }[]
): string[] {
	const known = new Set(order);
	const head = current && !known.has(current) ? [current] : [];
	const tail = kept.map((k) => k.queueId).filter((id) => !known.has(id) && id !== current);
	return [...head, ...order, ...tail];
}

/** The queues of `order` that are there now: `current` and `kept`. */
export function ringOf(
	order: readonly string[],
	current: string | null,
	kept: readonly { queueId: string }[]
): string[] {
	const there = new Set([...(current ? [current] : []), ...kept.map((k) => k.queueId)]);
	return order.filter((id) => there.has(id));
}
