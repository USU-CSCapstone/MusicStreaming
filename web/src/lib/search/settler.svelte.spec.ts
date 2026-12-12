import { afterEach, expect, it, vi } from 'vitest';
import { STAND_MS } from '$lib/recent';

// The app's settler keeps the search on screen when the page closes, wherever it is shown: the
// search palette may be open over any page, not only the search page.

const enqueue = vi.hoisted(() => vi.fn(() => ({ applied: Promise.resolve() })));
vi.mock('$lib/sync/sender', () => ({ sender: { enqueue } }));

const { settler } = await import('./settler');

afterEach(() => {
	vi.useRealTimers();
	enqueue.mockClear();
});

it('keeps a search that stood when the page closes, to be sent once the app is open again', () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	settler.shown('1', 'blue');
	vi.advanceTimersByTime(STAND_MS + 100);
	dispatchEvent(new Event('pagehide'));
	expect(enqueue).toHaveBeenCalledWith(
		'recordSearch',
		expect.objectContaining({ libraryId: '1', query: 'blue' }),
		{ now: false }
	);
});

it('keeps nothing when the page closes on a search that had not stood', () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	settler.shown('1', 'red');
	dispatchEvent(new Event('pagehide'));
	expect(enqueue).not.toHaveBeenCalled();
});
