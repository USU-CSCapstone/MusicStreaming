// A downloaded track played from the device (`design/web.md`, Downloads, Playback): the service
// worker answers `{base}/local/<library>/<track>` from the encrypted file, decrypting on the fly.
// A ranged request gets a complete answer of at most 4 MiB, so nothing hangs on the worker staying
// alive mid-body; one with no `Range` (Playwright's WebKit asks so first) gets the whole file,
// streamed. A refusal says why in a header, so the player repairs only a file at fault. Imports
// nothing of the app, so the service worker and specs can use it.

import { HEADER_BYTES, crypt, readHeader } from './cipher';
import type { KeyRecord } from './key';

/** The header a refusal names its reason in. */
export const REASON_HEADER = 'x-jewelcase-reason';

/** Why a local track cannot be played. */
export type Reason = 'no-file' | 'short' | 'no-key' | 'wrong-key' | 'no-account' | 'no-library';

/** The most plaintext a ranged answer carries, and each read of a streamed one. */
export const MAX_ANSWER = 4 * 1024 * 1024;

/** The URL the service worker answers with `track` of `library` from the device. */
export const localUrl = (base: string, library: string, track: string) =>
	`${base}/local/${encodeURIComponent(library)}/${encodeURIComponent(track)}`;

/** The `404` that says why the track cannot be played. */
export const refuse = (reason: Reason) =>
	new Response(null, {
		status: 404,
		headers: { [REASON_HEADER]: reason, 'cache-control': 'no-store' }
	});

/**
 * The first and last plaintext byte the `Range` header `header` asks of `size`, `'unsatisfiable'`
 * past the end, or null for the whole file: no header, or one that is not a single range of
 * bytes, which is ignored as RFC 9110 §14.2 allows.
 */
function parseRange(
	header: string | null,
	size: number
): [number, number] | 'unsatisfiable' | null {
	const match = /^bytes=(\d*)-(\d*)$/i.exec(header ?? '');
	if (!match) return null;
	const [, from, to] = match;
	if (from === '') {
		if (to === '') return null;
		// A suffix: the last `to` bytes.
		const length = Number(to);
		return length === 0 || size === 0 ? 'unsatisfiable' : [Math.max(0, size - length), size - 1];
	}
	const start = Number(from);
	if (to !== '' && Number(to) < start) return null;
	if (start >= size) return 'unsatisfiable';
	return [start, to === '' ? size - 1 : Math.min(Number(to), size - 1)];
}

/**
 * The answer to `request` from `file`, the track's OPFS file (null if there is none), decrypted
 * with `key`, the account's key record (null if none is kept): a `206` of at most `MAX_ANSWER`
 * for a ranged request, a streamed `200` of the whole file without one, a `416` past the end, or a
 * refusal. Nothing of it may be cached.
 */
export async function answerLocal(
	request: Request,
	{ file, key }: { file: File | null; key: KeyRecord | null }
): Promise<Response> {
	if (!file) return refuse('no-file');
	// A file shorter than a header gives fewer bytes, which `readHeader` refuses.
	const header = readHeader(new Uint8Array(await file.slice(0, HEADER_BYTES).arrayBuffer()));
	if (!header) return refuse('short');
	if (!key) return refuse('no-key');
	if (!header.check.every((byte, i) => byte === key.check[i])) return refuse('wrong-key');

	const size = file.size - HEADER_BYTES;
	/** The plaintext from byte `start` up to `end`, exclusive. */
	const read = async (start: number, end: number) => {
		const bytes = await file.slice(HEADER_BYTES + start, HEADER_BYTES + end).arrayBuffer();
		return crypt(key.key, header.nonce, start, new Uint8Array(bytes));
	};
	const headers = {
		'accept-ranges': 'bytes',
		'cache-control': 'no-store',
		'content-type': header.type
	};
	const range = parseRange(request.headers.get('range'), size);
	if (range === 'unsatisfiable')
		return new Response(null, {
			status: 416,
			headers: { ...headers, 'content-range': `bytes */${size}` }
		});
	if (range) {
		const [start, last] = range;
		const end = Math.min(last + 1, start + MAX_ANSWER);
		return new Response(await read(start, end), {
			status: 206,
			headers: {
				...headers,
				'content-length': String(end - start),
				'content-range': `bytes ${start}-${end - 1}/${size}`
			}
		});
	}
	let at = 0;
	const body = new ReadableStream<Uint8Array>({
		async pull(controller) {
			if (at >= size) return controller.close();
			const end = Math.min(size, at + MAX_ANSWER);
			controller.enqueue(await read(at, end));
			at = end;
		}
	});
	return new Response(body, {
		status: 200,
		headers: { ...headers, 'content-length': String(size) }
	});
}
