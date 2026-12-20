// What this browser and device limit about downloads, said plainly on Offline and downloads
// (`requirements/offline.md` §11): each sentence only where it is true here.

/** What the page can tell of where it runs. */
export type Env = {
	/** The browser engine: every browser on iOS is WebKit. */
	engine: 'webkit' | 'gecko' | 'blink' | 'other';
	/** The app is installed: opened from the Home Screen, the Dock or an app launcher. */
	installed: boolean;
	/** The major version of iOS or iPadOS, where the page runs on one. */
	ios?: number;
	/** The browser has agreed to keep the site's storage when space runs low. */
	persisted: boolean;
};

/** The sentences that are true where the page runs, as `env` describes it. */
export function limits({ engine, installed, ios, persisted }: Env): string[] {
	const said = ['Songs download only while Jewelcase is open.'];
	if (engine === 'webkit' && !installed)
		said.push(
			'Downloads may be deleted if Jewelcase is not opened for a week. Add it to the Home Screen or the Dock to keep them.'
		);
	if (!persisted) said.push('The browser may delete downloads when the device runs low on space.');
	if (engine === 'gecko' && !persisted)
		said.push(
			'Firefox keeps up to about 10 GB of downloads unless you allow Jewelcase to store data on this device.'
		);
	if (ios !== undefined && ios < 18) said.push('Downloads play only on iOS 18 or later.');
	return said;
}

/**
 * The engine and the iOS major version a user agent names; `touch` tells an iPad, which names
 * itself a Mac, from a Mac.
 */
export function platform(ua: string, touch: boolean): Pick<Env, 'engine' | 'ios'> {
	const ios = /iPhone|iPad|iPod/.test(ua) || (touch && /Macintosh/.test(ua));
	if (ios) {
		const version = /OS (\d+)_/.exec(ua) ?? /Version\/(\d+)/.exec(ua);
		return { engine: 'webkit', ...(version && { ios: Number(version[1]) }) };
	}
	if (/Firefox\//.test(ua)) return { engine: 'gecko' };
	if (/Chrome\/|Chromium\//.test(ua)) return { engine: 'blink' };
	if (/AppleWebKit\//.test(ua)) return { engine: 'webkit' };
	return { engine: 'other' };
}

/** What the page can tell of where it runs, read from the browser. */
export async function readEnv(): Promise<Env> {
	const persisted = (await navigator.storage?.persisted?.().catch(() => false)) ?? false;
	const installed =
		matchMedia('(display-mode: standalone)').matches ||
		(navigator as { standalone?: boolean }).standalone === true;
	return {
		...platform(navigator.userAgent, navigator.maxTouchPoints > 1),
		installed,
		persisted
	};
}
