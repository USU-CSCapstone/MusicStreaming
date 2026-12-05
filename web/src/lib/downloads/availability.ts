// What a row says of a track the device cannot play from the server: "not on this device" for one
// the library has and the device lacks, "no longer in the library" for one the server lost. Both are
// skipped in place by the player (`requirements/conventions.md` §6).

import type { DownloadStatus } from '$lib/catalog/protocol';
import { connectivity } from '$lib/connectivity.svelte';
import { downloadsEnabled } from './flag';

/** Whether the device holds a complete copy of the track `status` describes. */
export const holdsCopy = (status?: DownloadStatus) => status?.done === 1 && status.wanted === 1;

/**
 * Whether a track the library has is not on this device: it is known to be held in no complete copy
 * while no request may be made. Only `connectivity.blocked` counts (offline, or Work offline): a
 * server that is `unreachable` with the browser online may be back at any moment, so the player
 * keeps trying its stream and the row says nothing. Never while the state is unknown, as before it
 * is asked for or with the downloads off.
 */
export const notOnDevice = (status?: DownloadStatus) =>
	status !== undefined && connectivity.blocked && !holdsCopy(status);

/** What a row says of a track the server lost; the plain word where the downloads are off. */
export const lostNote = () => (downloadsEnabled() ? 'No longer in the library' : 'Unavailable');
