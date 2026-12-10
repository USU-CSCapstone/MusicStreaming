import { describe, expect, it } from 'vitest';
import { SearchSettler, STAND_MS, type Overlay, type Selected } from './recent';

function settler() {
	let now = 0;
	const recorded: [string, string, Selected | undefined, boolean][] = [];
	const s = new SearchSettler(
		(libraryId, query, selected, closing) => recorded.push([libraryId, query, selected, closing]),
		() => now
	);
	return { s, recorded, wait: (ms: number) => (now += ms) };
}

const album: Selected = { type: 'album', id: '101' };

describe('SearchSettler', () => {
	it('records nothing while the user types', () => {
		const { s, recorded, wait } = settler();
		for (const q of ['b', 'bo', 'bon']) {
			s.shown('1', q);
			wait(100);
		}
		expect(recorded).toEqual([]);
	});

	it('records a search left after it stood, even one that found nothing', () => {
		const { s, recorded, wait } = settler();
		s.shown('1', 'bon');
		wait(STAND_MS);
		s.leave();
		expect(recorded).toEqual([['1', 'bon', undefined, false]]);
	});

	it('does not record a search left before it stood', () => {
		const { s, recorded, wait } = settler();
		s.shown('1', 'bon');
		wait(STAND_MS - 1);
		s.leave();
		expect(recorded).toEqual([]);
	});

	it('records a submitted search once, and again only to add the result acted on', () => {
		const { s, recorded } = settler();
		s.shown('1', ' bon iver ');
		s.settle();
		s.settle();
		s.settle(album);
		s.leave();
		expect(recorded).toEqual([
			['1', 'bon iver', undefined, false],
			['1', 'bon iver', album, false]
		]);
	});

	it('records as closing when the page is closing', () => {
		const { s, recorded, wait } = settler();
		s.shown('1', 'bon');
		wait(STAND_MS);
		s.leave(true);
		expect(recorded).toEqual([['1', 'bon', undefined, true]]);
	});

	it('treats the same words searched again after leaving as a new search', () => {
		const { s, recorded } = settler();
		s.shown('1', 'bon');
		s.settle();
		s.leave();
		s.shown('1', 'bon');
		s.settle();
		expect(recorded).toHaveLength(2);
	});

	it('records nothing for an empty box', () => {
		const { s, recorded, wait } = settler();
		s.shown('1', '   ');
		wait(STAND_MS);
		s.settle();
		s.leave();
		expect(recorded).toEqual([]);
	});

	it('records a search that stood when the box is emptied, and not one that had not', () => {
		const { s, recorded, wait } = settler();
		s.shown('1', 'bon');
		wait(STAND_MS);
		s.shown('1', '');
		s.shown('1', 'iver');
		s.shown('1', ' ');
		s.leave();
		expect(recorded).toEqual([['1', 'bon', undefined, false]]);
	});
});

describe('SearchSettler with an overlay', () => {
	const bar = (o: Overlay) => o.shown('1', 'bar');

	// Each starts with the page showing "foo", which has stood, and an overlay opened over it.
	it.each<[string, (o: Overlay, run: ReturnType<typeof settler>) => void, string[][]]>([
		['ended before its search stood', (o) => (bar(o), o.end()), []],
		['ended after its search stood', (o, { wait }) => (bar(o), wait(STAND_MS), o.end()), [['bar']]],
		[
			'a result opened from it, the page left before it ends',
			(o, { s }) => (bar(o), o.settle(album), s.settle(album), s.leave(), o.end()),
			[['bar', 'album']]
		],
		[
			'a result opened from it, ended before the page is left',
			(o, { s }) => (bar(o), o.settle(album), o.end(), s.leave()),
			[['bar', 'album']]
		],
		[
			'ended, the page’s search followed from then',
			(o, { s, wait }) => (wait(STAND_MS), o.end(), wait(STAND_MS - 1), s.leave()),
			[]
		],
		[
			'ended, the page’s search kept once it stands again',
			(o, { s, wait }) => (wait(STAND_MS), o.end(), wait(STAND_MS), s.leave()),
			[['foo']]
		],
		[
			'the page’s search changed under it, which is the one followed after',
			(o, { s, wait }) => (s.shown('1', 'baz'), o.end(), wait(STAND_MS), s.leave()),
			[['baz']]
		],
		[
			'the page cleared under it',
			(o, { s, wait }) => (s.shown('1', ''), o.end(), wait(STAND_MS), s.leave()),
			[]
		],
		[
			'handed on after its search stood, kept once when the page it went on in is left',
			(o, { s, wait }) => (
				bar(o),
				wait(STAND_MS),
				o.handOn(),
				s.shown('1', 'bar'),
				wait(STAND_MS),
				s.leave(),
				o.end()
			),
			[['bar']]
		],
		[
			'ended, then used again',
			(o, { s }) => (o.end(), bar(o), o.settle(album), o.end(), s.leave()),
			[]
		]
	])('%s', (_, steps, expected) => {
		const run = settler();
		run.s.shown('1', 'foo');
		run.wait(STAND_MS);
		const o = run.s.over();
		steps(o, run);
		const named = run.recorded.map(([, q, selected]) => (selected ? [q, 'album'] : [q]));
		// Covering the page's search left it, as it stood.
		expect(named).toEqual([['foo'], ...expected]);
	});

	it('keeps the overlay’s search that stood when the page under it closes', () => {
		const { s, recorded, wait } = settler();
		const o = s.over();
		o.shown('1', 'bar');
		wait(STAND_MS);
		s.leave(true);
		o.end();
		expect(recorded).toEqual([['1', 'bar', undefined, true]]);
	});
});
