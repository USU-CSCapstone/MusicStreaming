// The queue's lists on this device: a store of them by hash, one for each account, and the
// download of one (`design/queue.md` §8, `design/web.md`, Queue worker). A list never changes
// under its hash, so what is stored is never stale, only unreferenced.

import { IdbPort, type Port, type Stored } from '$lib/sync/store';

/** A record of the account database's `lists` store: the list's JSON body under its hash. */
type ListRecord = Stored & { body: string };

/** The record that keeps `body` under `hash`; a list has no owner, revision or tries of any meaning. */
const record = (hash: string, body: string): ListRecord => ({
	key: hash,
	rev: '',
	owner: '',
	createdAt: Date.now(),
	tries: 0,
	body
});

/**
 * Deletes the lists of `library` kept for `user`, which the account no longer reaches. Opens the
 * account's database and lets go of it in every outcome; one body is held at a time. Never throws.
 */
export async function dropLibraryLists(user: string, library: string) {
	const port = new IdbPort(user);
	try {
		for (const hash of await port.keys('lists')) {
			const body = (await port.get<ListRecord>('lists', hash))?.body;
			let list: { libraryId?: unknown } | null = null;
			try {
				list = JSON.parse(body ?? '');
			} catch {
				// A body that is not JSON belongs to no library.
			}
			if (String(list?.libraryId) === library) await port.remove('lists', hash);
		}
	} catch (error) {
		console.error(error);
	} finally {
		port.close();
	}
}

/** What a download came to: the list's JSON, `gone` for a `404`, or `failed` for anything else. */
export type Download = { body: string } | 'gone' | 'failed';

/**
 * Lists by hash, as the JSON body of `GET /me/queue/lists/{hash}`, in the `lists` store of the
 * account's database, which unlike the HTTP cache the browser keeps until told otherwise. With no
 * port, with one that refuses, or after one did not answer in time, as can happen in a private
 * window, lists are kept in memory instead, and so are lost with the worker; once the port times
 * out it is not tried again. Nothing here throws, and nothing waits longer than the port's own
 * bound.
 */
export class ListCache {
	/** Lists being written, and all of them where the database cannot be used. */
	#memory = new Map<string, string>();
	#port: Port | null;
	/** The calls to the port that have not settled, which `close` waits for. */
	#running = new Set<Promise<void>>();

	/** Makes the store over `port`, which it owns and closes; null keeps lists in memory alone. */
	constructor(port: Port | null) {
		this.#port = port;
	}

	/**
	 * Runs `use` on the port. The result is undefined where there is no port, `use` fails, or the
	 * port did not answer in time, which also gives it up for good.
	 */
	async #run<T>(use: (port: Port) => Promise<T>): Promise<T | undefined> {
		const port = this.#port;
		if (!port) return undefined;
		const work = use(port);
		const settled: Promise<void> = work
			.then(
				() => {},
				() => {}
			)
			.then(() => void this.#running.delete(settled));
		this.#running.add(settled);
		try {
			return await work;
		} catch (error) {
			if (error instanceof DOMException && error.name === 'TimeoutError') this.#port = null;
			return undefined;
		}
	}

	/**
	 * Lets go of the port once the calls begun are done; later calls use memory alone, so nothing is
	 * written to a database that is being wiped, nor made again.
	 */
	close() {
		const port = this.#port;
		this.#port = null;
		if (port) void Promise.all(this.#running).then(() => port.close());
	}

	/** The list under `hash`, or null if it is not held. */
	async get(hash: string): Promise<string | null> {
		const held = this.#memory.get(hash);
		if (held !== undefined) return held;
		return (await this.#run((port) => port.get<ListRecord>('lists', hash)))?.body ?? null;
	}

	/** Keeps `body` under `hash`. It can be read back at once, before the write is done. */
	async put(hash: string, body: string): Promise<void> {
		this.#memory.set(hash, body);
		const done = await this.#run(async (port) => {
			await port.put('lists', record(hash, body));
			return true;
		});
		if (done) this.#memory.delete(hash);
	}

	/** Forgets the list under `hash`. */
	async delete(hash: string): Promise<void> {
		this.#memory.delete(hash);
		await this.#run((port) => port.remove('lists', hash));
	}

	/**
	 * Forgets every list but those in `hashes`. After a reload nothing else knows what was
	 * kept, and lists share the site's quota with downloaded music.
	 */
	async keep(hashes: Set<string>): Promise<void> {
		for (const hash of this.#memory.keys()) if (!hashes.has(hash)) this.#memory.delete(hash);
		await this.#run(async (port) => {
			for (const hash of await port.keys('lists'))
				if (!hashes.has(hash)) await port.remove('lists', hash);
		});
	}
}

/**
 * Downloads the list under `hash` with `get`, which answers a path under the API or null if it
 * could not be made. A `404` means the server will not give it, now or later.
 */
export async function download(
	get: (path: string) => Promise<Response | null>,
	hash: string
): Promise<Download> {
	const response = await get(`/me/queue/lists/${hash}`);
	if (response?.status === 404) return 'gone';
	if (!response?.ok) return 'failed';
	try {
		return { body: await response.text() };
	} catch {
		return 'failed';
	}
}
