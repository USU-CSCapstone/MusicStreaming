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

/** One request in a transaction on the store, resolving with its result once that commits. */
async function run<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>) {
	const db = await open();
	return new Promise<T>((resolve, reject) => {
		const tx = db.transaction(STORE, mode);
		const request = use(tx.objectStore(STORE));
		tx.oncomplete = () => resolve(request.result);
		tx.onabort = tx.onerror = () => reject(tx.error ?? request.error);
	});
}

/**
 * `user`'s key: the record kept on this device, else, given `fetchKey`, the server's base64 key it
 * answers, imported and kept. Null when none is kept and there is no `fetchKey`; a failure of
 * `fetchKey` rejects, for the caller to tell an unreachable server from a signed-out account.
 * Without `fetchKey` it is a plain read, which the service worker makes for every request.
 */
export async function loadKey(
	user: string,
	fetchKey?: () => Promise<string>
): Promise<KeyRecord | null> {
	const kept = await run<KeyRecord | undefined>('readonly', (store) => store.get(user));
	if (kept) return kept;
	if (!fetchKey) return null;
	const raw = Uint8Array.from(atob(await fetchKey()), (char) => char.charCodeAt(0));
	const key = await crypto.subtle.importKey('raw', raw, 'AES-CTR', false, ['encrypt', 'decrypt']);
	raw.fill(0);
	const record = { key, check: await checkValue(key) };
	await run('readwrite', (store) => store.put(record, user));
	return record;
}

/** Deletes every user's key record in one transaction, settling once it commits. */
export async function forgetKeys() {
	await run('readwrite', (store) => store.clear());
}
