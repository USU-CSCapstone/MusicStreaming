// Until the downloads interface is done, it is hidden behind a flag in this browser's storage.

/** The storage key of the flag. */
const KEY = 'jewelcase.downloads';

/**
 * Whether the downloads interface is on in this browser: its storage key holds anything but nothing,
 * `0` or `false`. Storage may be unavailable or throw, which leaves it off.
 */
export function downloadsEnabled() {
	try {
		const value = localStorage.getItem(KEY);
		return !!value && value !== '0' && value !== 'false';
	} catch {
		return false;
	}
}
