// A fake server for the catalog sync's tests: the library list, each library's gzipped snapshot and
// change feed, the account feed, the account's download key, every track's audio and every image,
// held in memory
// and served as `fetch` does. A test sets what the server holds and how it misbehaves, and reads
// what was asked.

import { schemaVersion } from '$lib/catalog-wasm/jewelcase_catalog_wasm.js';

/** One entry of a change feed. */
type Change = {
	position: number;
	op: string;
	kind: string;
	id: string;
	key?: number;
	rows?: object;
};
/** A change feed: its entries in order and the position of the latest. */
type Feed = { changes: Change[]; head: number };

/** The bytes of a snapshot's body that arrive at a time. */
const PIECE = 1024;

/** The time to wait for a held response, so a test that forgets to release one fails. */
const HOLD_MS = 10_000;

/** The bytes of every track's audio, and of each piece of it that arrives, off the cipher's blocks. */
const AUDIO_BYTES = 60_000;
const AUDIO_PIECE = 7001;

/** Track `track`'s audio as the server holds it at `version`: the same bytes in every worker. */
export const audioOf = (track: string, version = 0) =>
	Uint8Array.from({ length: AUDIO_BYTES }, (_, i) => (i * 31 + Number(track) + version * 7) & 0xff);

/** Image `key` at `size` pixels as the server serves it: the same bytes in every worker. */
export const imageOf = (key: string, size: number) => {
	let seed = size;
	for (const char of key) seed = (seed * 31 + char.charCodeAt(0)) & 0xff;
	return Uint8Array.from({ length: 500 + (size % 97) }, (_, i) => (i * 13 + seed) & 0xff);
};

/** A JSON error as the API sends one. */
const problem = (status: number, headers: Record<string, string> = {}) =>
	new Response(JSON.stringify({ code: String(status) }), {
		status,
		headers: { 'content-type': 'application/problem+json', ...headers }
	});

/** The fake server; `fetch` is its only way in, and the setters shape what it holds. */
export class FakeApi {
	/** Every path asked, with its query, in order. */
	requests: string[] = [];
	/** The paths of the `HEAD`s asked, in order, which are not among `requests`. */
	heads: string[] = [];

	#libraries: string[] = [];
	#session = '1';
	#snapshot: Uint8Array = new Uint8Array(0);
	/** The size of the database the snapshot inflates to. */
	#database = 0;
	#position = new Map<string, number>();
	#rebuilds = new Map<string, number>();
	#schema: number | undefined;
	#etag = '';
	#feeds = new Map<string, Feed>();
	#account: Feed = { changes: [], head: 0 };
	#pageSize = 1000;
	/** The server's run, and the runs it can go on from. */
	#epoch = '1';
	#epochs = new Set(['1']);
	#failures: {
		match: string;
		after: number;
		status: number;
		signed: boolean;
		headers: Record<string, string>;
	}[] = [];
	#building = 0;
	#wrongEtags = 0;
	#bodyHeld: { release: () => void; reached: boolean } | undefined;
	#cuts = 0;
	#ignoreIfRange = false;
	#ranges: string[] = [];
	#sent = 0;
	#held: { match: string; release: () => void; reached: boolean } | undefined;
	#key: string | undefined;
	#audioVersions = new Map<string, number>();
	#extras = new Map<string, { rev: number; lyrics: object; waveform: object | null }>();
	#audioRanges: { track: string; range: string }[] = [];
	#audioHeld: { at: number; release: () => void; reached: boolean } | undefined;
	#audioCut: number | undefined;
	#unreachable: string | undefined;
	/** The paths asked at `priority: 'low'`, in order. */
	#low: string[] = [];
	/** The paths asked with `cache: 'no-store'`, in order. */
	#unkept: string[] = [];

	/** Serves the database `bytes`, gzipped, as every library's snapshot. */
	async setSnapshot(bytes: Uint8Array) {
		const gzip = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'));
		this.#snapshot = new Uint8Array(await new Response(gzip).arrayBuffer());
		this.#database = bytes.length;
		const hash = await crypto.subtle.digest('SHA-256', this.#snapshot as BufferSource);
		this.#etag = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
	}

	/** The gzipped snapshot served, and its ETag. */
	snapshot() {
		return { gzip: this.#snapshot, etag: this.#etag };
	}

	/** The library list. */
	setLibraries(ids: string[]) {
		this.#libraries = ids;
	}

	/** The account the session cookie is signed in as. */
	setSession(user: string) {
		this.#session = user;
	}

	/** The feed position the snapshot of `library` is current to. */
	setPosition(library: string, position: number) {
		this.#position.set(library, position);
	}

	/**
	 * Moves the snapshot of `library` on to `position` after the next time it is asked for, as the
	 * server serves a stale snapshot once more while that request rebuilds it.
	 */
	rebuild(library: string, position: number) {
		this.#rebuilds.set(library, position);
	}

	/** Serves snapshots as of device schema version `version`, rather than this build's. */
	setSchema(version: number) {
		this.#schema = version;
	}

	/** The library's change feed: `changes` in order, and the position of its latest. */
	setFeed(library: string, changes: Change[], head: number) {
		this.#feeds.set(library, { changes, head });
	}

	/** The account's change feed. */
	setAccount(changes: Change[], head: number) {
		this.#account = { changes, head };
	}

	/**
	 * Starts a new run `epoch`. A restart goes on from the positions of every earlier run; a
	 * `restored` backup knows none of the runs before, as if they had come after the backup.
	 */
	restart(epoch: string, restored = false) {
		if (restored) this.#epochs.clear();
		this.#epochs.add(epoch);
		this.#epoch = epoch;
	}

	/** Returns at most this many changes a page, whatever limit is asked. */
	setPageSize(size: number) {
		this.#pageSize = size;
	}

	/**
	 * Answers requests whose path contains `match` with `status` and `headers`, once `after` have
	 * been answered; unless `signed`, without naming the account, as a reverse proxy in front of the
	 * server does.
	 */
	failAfter(
		match: string,
		after: number,
		status = 500,
		signed = true,
		headers: Record<string, string> = {}
	) {
		this.#failures.push({ match, after, status, signed, headers });
	}

	/** Stops failing, and reaches every path again. */
	healed() {
		this.#failures = [];
		this.#unreachable = undefined;
	}

	/** Has every request whose path contains `match` fail as a lost network does, until `healed`. */
	unreachable(match: string) {
		this.#unreachable = match;
	}

	/** Gives the account `key`, base64 of 32 bytes, as its download key. */
	setKey(key: string) {
		this.#key = key;
	}

	/**
	 * Gives track `track` the lyrics and waveform `getTrackExtras` answers, at extras revision `rev`;
	 * a track given none is left out of an answer, as an unknown one is.
	 */
	setExtras(track: string, rev: number, lyrics: object, waveform: object | null = null) {
		this.#extras.set(track, { rev, lyrics, waveform });
	}

	/** Replaces track `track`'s audio with other bytes under another ETag. */
	replaceAudio(track: string) {
		this.#audioVersions.set(track, (this.#audioVersions.get(track) ?? 0) + 1);
	}

	/** Track `track`'s audio as the server holds it now. */
	audio(track: string) {
		return audioOf(track, this.#audioVersions.get(track) ?? 0);
	}

	/** The track and `Range` (`''` for none) of each audio request, in order. */
	audioRanges() {
		return this.#audioRanges;
	}

	/** Stops the next audio body once `at` bytes of it are sent, until `releaseAudio`. */
	holdAudio(at: number) {
		this.#audioHeld = { at, release: () => {}, reached: false };
	}

	/** Whether an audio body is stopped. */
	audioHeld() {
		return this.#audioHeld?.reached ?? false;
	}

	/** Lets the stopped audio body go on. */
	releaseAudio() {
		this.#audioHeld?.release();
		this.#audioHeld = undefined;
	}

	/** Breaks off the next audio body once `at` bytes of it are sent, as a lost network does. */
	cutAudio(at: number) {
		this.#audioCut = at;
	}

	/** Answers the next `times` snapshot requests `503 catalog_building`. */
	building(times: number) {
		this.#building = times;
	}

	/** Gives the next `times` snapshots an ETag that is not their hash. */
	wrongEtag(times: number) {
		this.#wrongEtags = times;
	}

	/** Holds the answer to the next request whose path contains `match`, until `release`. */
	hold(match: string) {
		this.#held = { match, release: () => {}, reached: false };
	}

	/**
	 * Breaks off the next `times` snapshot bodies after their first piece, as a lost network does.
	 */
	cutBody(times = 1) {
		this.#cuts = times;
	}

	/** Serves the range asked for whatever `If-Range` names, as a server that ignores it does. */
	ignoreIfRange() {
		this.#ignoreIfRange = true;
	}

	/** Stops the next snapshot's body after its first piece, until `releaseBody`. */
	holdBody() {
		this.#bodyHeld = { release: () => {}, reached: false };
	}

	/** Whether a snapshot's body is stopped. */
	bodyHeld() {
		return this.#bodyHeld?.reached ?? false;
	}

	/** Lets the stopped body go on. */
	releaseBody() {
		this.#bodyHeld?.release();
		this.#bodyHeld = undefined;
	}

	/** Whether a request is held. */
	holding() {
		return this.#held?.reached ?? false;
	}

	/** Lets the held answer go. */
	release() {
		this.#held?.release();
		this.#held = undefined;
	}

	/** The `Range` of each snapshot request, or `''` for one without, in order. */
	ranges() {
		return this.#ranges;
	}

	/** The bytes of snapshot bodies sent. */
	sent() {
		return this.#sent;
	}

	/** The paths asked that contain `match`. */
	asked(match: string) {
		return this.requests.filter((path) => path.includes(match));
	}

	/** The paths asked at `priority: 'low'` that contain `match`. */
	askedLow(match: string) {
		return this.#low.filter((path) => path.includes(match));
	}

	/** The paths asked with `cache: 'no-store'` that contain `match`. */
	askedUnkept(match: string) {
		return this.#unkept.filter((path) => path.includes(match));
	}

	/** Answers a request as the API would; the signature is `fetch`'s. */
	fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const url = new URL(String(input), 'http://localhost');
		const path = url.pathname.replace(/^\/api\/v1/, '') + url.search;
		if (init?.method === 'HEAD') {
			this.heads.push(path);
			return this.#signed(this.#head(url));
		}
		this.requests.push(path);
		if (init?.priority === 'low') this.#low.push(path);
		if (init?.cache === 'no-store') this.#unkept.push(path);
		if (this.#unreachable !== undefined && path.includes(this.#unreachable))
			throw new TypeError('Failed to fetch');
		const failure = this.#failures.find(
			(f) =>
				path.includes(f.match) && this.requests.filter((r) => r.includes(f.match)).length > f.after
		);
		// Answered when asked, though delivered when released.
		const response = failure
			? failure.signed
				? this.#signed(problem(failure.status, failure.headers))
				: problem(failure.status, failure.headers)
			: this.#signed(this.#answer(url, new Headers(init?.headers), init?.signal));
		const held = this.#held;
		if (held && path.includes(held.match) && !held.reached) {
			held.reached = true;
			await new Promise<void>((resolve, reject) => {
				held.release = resolve;
				setTimeout(() => reject(new Error('a held request was never released')), HOLD_MS);
				init?.signal?.addEventListener('abort', () => reject(new DOMException('', 'AbortError')), {
					once: true
				});
			});
		}
		return response;
	};

	/** `response` naming the session's account, as every signed-in answer but a `401` does. */
	#signed(response: Response) {
		if (response.status !== 401) response.headers.set('x-jewelcase-user', this.#session);
		return response;
	}

	/** A snapshot's `HEAD`: its sizes, or what a `GET` would answer where there is no file. */
	#head(url: URL): Response {
		const library = /^\/api\/v1\/libraries\/(\d+)\/catalog$/.exec(url.pathname);
		if (!library || !this.#libraries.includes(library[1])) return problem(404);
		if (this.#building > 0) return problem(503, { 'retry-after': '0' });
		return new Response(null, {
			headers: {
				etag: `"${this.#etag}"`,
				'content-length': String(this.#snapshot.length),
				'x-jewelcase-database-size': String(this.#database),
				'content-type': 'application/gzip'
			}
		});
	}

	/** The answer to a request that was not made to fail, with the request's `headers`. */
	#answer(url: URL, headers: Headers, signal?: AbortSignal | null): Response {
		const path = url.pathname.replace(/^\/api\/v1/, '');
		const json = (body: object) => Response.json(body);
		if (path === '/libraries') return json({ items: this.#libraries.map((id) => ({ id })) });
		if (path === '/me/changes') return this.#page(this.#account, url);
		if (path === '/me/download-key') return this.#key ? json({ key: this.#key }) : problem(404);
		const audio = /^\/libraries\/(\d+)\/tracks\/(\d+)\/audio$/.exec(path);
		if (audio && this.#libraries.includes(audio[1])) return this.#audio(audio[2], headers, signal);
		const image = /^\/libraries\/(\d+)\/images\/([^/]+)$/.exec(path);
		if (image && this.#libraries.includes(image[1])) {
			const size = Number(url.searchParams.get('size'));
			return new Response(imageOf(decodeURIComponent(image[2]), size), {
				headers: { 'content-type': 'image/jpeg' }
			});
		}
		const extras = /^\/libraries\/(\d+)\/track-extras$/.exec(path);
		if (extras && this.#libraries.includes(extras[1])) {
			const ids = (url.searchParams.get('ids') ?? '').split(',');
			const items = ids.flatMap((trackId) => {
				const held = this.#extras.get(trackId);
				return held
					? [{ trackId, extrasRev: held.rev, lyrics: held.lyrics, waveform: held.waveform }]
					: [];
			});
			return json({ items });
		}
		const library = /^\/libraries\/(\d+)\/(catalog|changes)$/.exec(path);
		if (!library || !this.#libraries.includes(library[1])) return problem(404);
		if (library[2] === 'changes') {
			const feed = this.#feeds.get(library[1]);
			return feed ? this.#page(feed, url) : problem(404);
		}
		if (this.#building > 0) {
			this.#building--;
			return problem(503, { 'retry-after': '0' });
		}
		const wrong = this.#wrongEtags > 0;
		if (wrong) this.#wrongEtags--;
		const position = this.#position.get(library[1]) ?? 0;
		const rebuilt = this.#rebuilds.get(library[1]);
		if (rebuilt !== undefined) {
			this.#rebuilds.delete(library[1]);
			this.#position.set(library[1], rebuilt);
		}
		const etag = `"${wrong ? '0'.repeat(64) : this.#etag}"`;
		const length = this.#snapshot.length;
		const answer = {
			etag,
			'x-jewelcase-position': String(position),
			'x-jewelcase-epoch': this.#epoch,
			'x-jewelcase-schema': String(this.#schema ?? schemaVersion()),
			// A stale snapshot is asked for again at once rather than after the sync's wait.
			'retry-after': '0',
			'content-type': 'application/gzip'
		};
		// A range of the file `If-Range` names, as the server serves one.
		const range = headers.get('range') ?? '';
		this.#ranges.push(range);
		const start = Number(/^bytes=(\d+)-$/.exec(range)?.[1] ?? 0);
		const ranged =
			start > 0 && (this.#ignoreIfRange || [null, etag].includes(headers.get('if-range')));
		if (ranged && start >= length) {
			return new Response(null, {
				status: 416,
				headers: { ...answer, 'content-range': `bytes */${length}` }
			});
		}
		const bytes = this.#snapshot.subarray(ranged ? start : 0);
		// In pieces, as a download arrives.
		let at = 0;
		const stall = this.#bodyHeld;
		const cut = this.#cuts > 0;
		if (cut) this.#cuts--;
		const body = new ReadableStream<Uint8Array>({
			pull: async (controller) => {
				if (at >= bytes.length) return controller.close();
				if (cut && at > 0) return controller.error(new TypeError('network error'));
				if (stall && at > 0 && !stall.reached) {
					stall.reached = true;
					await new Promise<void>((resolve) => (stall.release = resolve));
				}
				const piece = bytes.slice(at, (at += PIECE));
				this.#sent += piece.length;
				controller.enqueue(piece);
			}
		});
		if (!ranged) return new Response(body, { headers: answer });
		const parted = { ...answer, 'content-range': `bytes ${start}-${length - 1}/${length}` };
		return new Response(body, { status: 206, headers: parted });
	}

	/**
	 * Track `track`'s audio, a range of it from where `Range` asks, as `getAudio` serves it: `If-Range`
	 * ignored, `416` past the end. Its body arrives in pieces and fails once `signal` aborts.
	 */
	#audio(track: string, headers: Headers, signal?: AbortSignal | null): Response {
		const bytes = this.audio(track);
		const range = headers.get('range') ?? '';
		this.#audioRanges.push({ track, range });
		const etag = `"a${track}-${this.#audioVersions.get(track) ?? 0}"`;
		const start = Number(/^bytes=(\d+)-$/.exec(range)?.[1] ?? 0);
		const answer: Record<string, string> = { etag, 'content-type': 'audio/flac' };
		if (start >= bytes.length) {
			const refused = { ...answer, 'content-range': `bytes */${bytes.length}` };
			return new Response(null, { status: 416, headers: refused });
		}
		answer['content-length'] = String(bytes.length - start);
		if (start > 0) answer['content-range'] = `bytes ${start}-${bytes.length - 1}/${bytes.length}`;
		const held = this.#audioHeld;
		const cut = this.#audioCut;
		this.#audioCut = undefined;
		let at = start;
		let sent = 0;
		const body = new ReadableStream<Uint8Array>({
			pull: async (controller) => {
				if (held && sent >= held.at && !held.reached) {
					held.reached = true;
					await new Promise<void>((resolve) => {
						held.release = resolve;
						// A moment later, as a network stack lets go of a request.
						signal?.addEventListener('abort', () => setTimeout(resolve, 50), { once: true });
					});
				}
				if (signal?.aborted) return controller.error(new DOMException('', 'AbortError'));
				if (cut !== undefined && sent >= cut)
					return controller.error(new TypeError('network error'));
				if (at >= bytes.length) return controller.close();
				const piece = bytes.slice(at, Math.min(bytes.length, at + AUDIO_PIECE));
				at += piece.length;
				sent += piece.length;
				controller.enqueue(piece);
			}
		});
		return new Response(body, { status: start > 0 ? 206 : 200, headers: answer });
	}

	/**
	 * A page of `feed` after the `after` of the request, or `410` for a position past its head or
	 * of a run the server does not know.
	 */
	#page(feed: Feed, url: URL): Response {
		const after = Number(url.searchParams.get('after'));
		const limit = Math.min(Number(url.searchParams.get('limit')), this.#pageSize);
		if (after > feed.head) return problem(410);
		if (after > 0 && !this.#epochs.has(url.searchParams.get('epoch') ?? '')) return problem(410);
		const later = feed.changes.filter((change) => change.position > after);
		const changes = later.slice(0, limit);
		const next = changes.length === later.length ? feed.head : changes[changes.length - 1].position;
		return Response.json({ changes, next, head: feed.head, epoch: this.#epoch });
	}
}
