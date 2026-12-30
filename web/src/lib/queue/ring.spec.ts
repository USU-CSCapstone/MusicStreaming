import { describe, expect, it } from 'vitest';
import { ringOf, ringOrder } from './ring';

const kept = (...ids: string[]) => ids.map((queueId) => ({ queueId }));

/** The order after each of `changes` in turn, from none, and what it shows after the last. */
function after(...changes: [string | null, string[]][]) {
	let order: string[] = [];
	for (const [current, ids] of changes) order = ringOrder(order, current, kept(...ids));
	const [current, ids] = changes.at(-1)!;
	return { order, shown: ringOf(order, current, kept(...ids)) };
}

describe('ringOrder', () => {
	it('starts with the active queue, then the kept ones as given', () => {
		expect(after(['a', ['b', 'c']]).shown).toEqual(['a', 'b', 'c']);
		expect(after([null, ['b', 'c']]).shown).toEqual(['b', 'c']);
		// The kept list arriving after the active queue goes after it.
		expect(after(['a', []], ['a', ['b', 'c']]).shown).toEqual(['a', 'b', 'c']);
	});

	it('keeps each queue in its place as restoring one reorders the kept list', () => {
		// Restoring b keeps a, now the most recently active; then restoring c keeps b.
		expect(after(['a', ['b', 'c']], ['b', ['a', 'c']]).shown).toEqual(['a', 'b', 'c']);
		expect(after(['a', ['b', 'c']], ['b', ['a', 'c']], ['c', ['b', 'a']]).shown).toEqual([
			'a',
			'b',
			'c'
		]);
	});

	it('keeps the place of a queue that is gone for a moment as a restore is under way', () => {
		// b is active before a, which it replaced, shows in the kept list.
		expect(after(['a', ['b']], ['b', []], ['b', ['a']]).shown).toEqual(['a', 'b']);
	});

	it('shows no queue that is gone, and puts a newly started one first', () => {
		// b was restored and a, never adjusted, was not kept; then d was started.
		expect(after(['a', ['b', 'c']], ['b', ['c']]).shown).toEqual(['b', 'c']);
		expect(after(['a', ['b', 'c']], ['b', ['c']], ['d', ['b', 'c']]).shown).toEqual([
			'd',
			'b',
			'c'
		]);
	});
});
