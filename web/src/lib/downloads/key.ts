// The account's download key on this device (`design/web.md`, Downloads, Encryption): imported once
// from the server as a non-extractable AES-CTR key and kept with its check value in IndexedDB, so
// an app started offline can play. This module alone sees the key's raw bytes. It imports nothing
// of the app, so the catalog worker and the service worker can use it; each context keeps one
// connection, which the service worker reads the key over for every request.

import { checkValue } from './cipher';

/** The database of every user's key record, and its one store. */
const DATABASE = 'jewelcase-keys';
const STORE = 'keys';

/** A user's key and its check value, as kept. */
export type KeyRecord = { key: CryptoKey; check: Uint8Array };

/** This context's connection, opened on first use and dropped when another wants it closed. */
let connection: Promise<IDBDatabase> | null = null;

/** The connection, opening it if there is none. */
function open() {
	const opening = (connection ??= new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(DATABASE, 1);
		request.onupgradeneeded = () => request.result.createObjectStore(STORE);
		request.onsuccess = () => {
			const db = request.result;
			db.onversionchange = db.onclose = () => {
				db.close();
				if (connection === opening) connection = null;
			};
			resolve(db);
		};
		request.onerror = () => reject(request.error);
	}).catch((error) => {
		if (connection === opening) connection = null;
		throw error;
	}));
	return opening;
}

/**
 * The record changed at every [`forgetKeys`](#forgetKeys), which a key fetched across one is not
 * kept past: under a name no user ID takes.
 */
const FORGOTTEN = '#forgotten';

/**
 * A transaction on the store that `use` makes its requests in, resolving with what the function
 * `use` returns answers once it commits.
 */
async function run<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => () => T) {
	const db = await open();
	return new Promise<T>((resolve, reject) => {
		const tx = db.transaction(STORE, mode);
		const result = use(tx.objectStore(STORE));
		tx.oncomplete = () => resolve(result());
		tx.onabort = tx.onerror = () => reject(tx.error);
	});
}

/**
 * `user`'s key: the record kept on this device, else, given `fetchKey`, the server's base64 key it
 * answers, imported and kept. Null when none is kept and there is no `fetchKey`; a failure of
 * `fetchKey` rejects, for the caller to tell an unreachable server from a signed-out account, and
 * so does a sign-out's [`forgetKeys`](#forgetKeys) between the read and the keeping, which keeps
 * nothing. Without `fetchKey` it is a plain read, which the service worker makes for every request.
 */
export async function loadKey(
	user: string,
	fetchKey?: () => Promise<string>
): Promise<KeyRecord | null> {
	const [kept, forgotten] = await run('readonly', (store) => {
		const kept = store.get(user);
		const forgotten = store.get(FORGOTTEN);
		return () => [kept.result as KeyRecord | undefined, forgotten.result as unknown];
	});
	if (kept) return kept;
	if (!fetchKey) return null;
	const raw = Uint8Array.from(atob(await fetchKey()), (char) => char.charCodeAt(0));
	const key = await crypto.subtle.importKey('raw', raw, 'AES-CTR', false, ['encrypt', 'decrypt']);
	raw.fill(0);
	const record = { key, check: await checkValue(key) };
	const stored = await run('readwrite', (store) => {
		const now = store.get(FORGOTTEN);
		now.onsuccess = () => now.result === forgotten && store.put(record, user);
		return () => now.result === forgotten;
	});
	if (!stored) throw new Error('the keys were forgotten while this one was fetched');
	return record;
}

/**
 * Deletes every user's key record in one transaction, settling once it commits; a key fetched
 * across it is not kept ([`loadKey`](#loadKey)).
 */
export async function forgetKeys() {
	await run('readwrite', (store) => {
		store.clear();
		store.put(crypto.randomUUID(), FORGOTTEN);
		return () => undefined;
	});
}
