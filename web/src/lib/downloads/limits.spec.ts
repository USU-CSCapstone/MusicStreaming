import { describe, expect, it } from 'vitest';
import { limits, platform, type Env } from './limits';

/** Chromium in a tab whose storage is kept: only the sentence true everywhere. */
const BASE: Env = { engine: 'blink', installed: false, persisted: true };

const OPEN = 'Songs download only while Jewelcase is open.';
const WEEK =
	'Downloads may be deleted if Jewelcase is not opened for a week. Add it to the Home Screen or the Dock to keep them.';
const SPACE = 'The browser may delete downloads when the device runs low on space.';
const FIREFOX =
	'Firefox keeps up to about 10 GB of downloads unless you allow Jewelcase to store data on this device.';
const IOS = 'Downloads play only on iOS 18 or later.';

describe('limits', () => {
	it('always says downloads run only while the app is open, and nothing else where nothing else is true', () => {
		expect(limits(BASE)).toEqual([OPEN]);
		expect(limits({ ...BASE, installed: true })).toEqual([OPEN]);
	});

	it('says WebKit may delete downloads after a week, only in a tab', () => {
		expect(limits({ ...BASE, engine: 'webkit' })).toEqual([OPEN, WEEK]);
		expect(limits({ ...BASE, engine: 'webkit', installed: true })).toEqual([OPEN]);
		for (const engine of ['blink', 'gecko', 'other'] as const)
			expect(limits({ ...BASE, engine })).not.toContain(WEEK);
	});

	it('says the browser may clear downloads only where storage is not kept', () => {
		expect(limits({ ...BASE, persisted: false })).toEqual([OPEN, SPACE]);
		expect(limits({ ...BASE, engine: 'webkit', installed: true, persisted: false })).toEqual([
			OPEN,
			SPACE
		]);
		expect(limits(BASE)).not.toContain(SPACE);
	});

	it('says Firefox’s 10 GB only in Firefox, and only while storage is not kept', () => {
		expect(limits({ ...BASE, engine: 'gecko', persisted: false })).toEqual([OPEN, SPACE, FIREFOX]);
		expect(limits({ ...BASE, engine: 'gecko' })).toEqual([OPEN]);
		for (const engine of ['blink', 'webkit', 'other'] as const)
			expect(limits({ ...BASE, engine, persisted: false })).not.toContain(FIREFOX);
	});

	it('says downloads cannot play before iOS 18, only there', () => {
		const iPhone = { ...BASE, engine: 'webkit', installed: true } as const;
		expect(limits({ ...iPhone, ios: 17 })).toEqual([OPEN, IOS]);
		expect(limits({ ...iPhone, ios: 18 })).toEqual([OPEN]);
		expect(limits({ ...iPhone, ios: 26 })).toEqual([OPEN]);
		expect(limits({ ...BASE, engine: 'webkit' })).not.toContain(IOS);
	});
});

describe('platform', () => {
	it('tells the engine and the iOS version from real user agents', () => {
		const agents: [string, boolean, ReturnType<typeof platform>][] = [
			[
				'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
				true,
				{ engine: 'webkit', ios: 17 }
			],
			[
				'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
				true,
				{ engine: 'webkit', ios: 18 }
			],
			// An iPad asking for the desktop site names itself a Mac; only touch tells it apart.
			[
				'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Safari/605.1.15',
				true,
				{ engine: 'webkit', ios: 16 }
			],
			[
				'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Safari/605.1.15',
				false,
				{ engine: 'webkit' }
			],
			// Chrome and Firefox on iOS are WebKit.
			[
				'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1',
				true,
				{ engine: 'webkit', ios: 17 }
			],
			[
				'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/131.0 Mobile/15E148 Safari/605.1.15',
				true,
				{ engine: 'webkit', ios: 18 }
			],
			[
				'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
				false,
				{ engine: 'gecko' }
			],
			[
				'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0',
				true,
				{ engine: 'gecko' }
			],
			[
				'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
				false,
				{ engine: 'blink' }
			],
			[
				'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
				true,
				{ engine: 'blink' }
			],
			['curl/8.0', false, { engine: 'other' }]
		];
		for (const [ua, touch, expected] of agents) expect(platform(ua, touch), ua).toEqual(expected);
	});
});
