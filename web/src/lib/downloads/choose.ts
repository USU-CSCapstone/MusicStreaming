// Where the player takes a track's audio from (`design/web.md`, Player): the device's copy, the
// server's stream, or nowhere, so the track is passed over. Consulted only behind the downloads flag.

import type { Connectivity } from '$lib/connectivity.svelte';

/**
 * `'local'` where the device holds a complete copy (`local`) and a service worker controls the page
 * to answer it (`controlled`); else `'stream'` while requests may be made, `'absent'` when none may.
 */
export function choose({
	local,
	controlled,
	connectivity
}: {
	local: boolean;
	controlled: boolean;
	connectivity: Pick<Connectivity, 'blocked'>;
}): 'local' | 'stream' | 'absent' {
	if (local && controlled) return 'local';
	return connectivity.blocked ? 'absent' : 'stream';
}
