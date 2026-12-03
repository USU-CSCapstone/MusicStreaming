// A dedicated worker for the specs of the art's readers, since `writeArt` needs a sync access
// handle: it writes `{ file, bytes, type }` under the OPFS root with the key the device keeps for
// `file.user`, as the catalog worker does, and answers what `writeArt` answered, or `'no key'`.

import { writeArt, type ArtFile } from './art';
import { loadKey } from './key';

onmessage = async ({
	data: { file, bytes, type }
}: MessageEvent<{ file: ArtFile; bytes: Uint8Array<ArrayBuffer>; type: string }>) => {
	const key = await loadKey(file.user);
	const root = await navigator.storage.getDirectory();
	postMessage(key ? await writeArt(root, file, bytes, type, key) : 'no key');
};
