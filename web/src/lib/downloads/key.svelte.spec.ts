import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkValue } from './cipher';
import { forgetKeys, loadKey } from './key';

/** 32 random bytes, as a server's key. */
const raw = () => crypto.getRandomValues(new Uint8Array(32));
/** `bytes` in base64, as the server sends a key. */
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
/** A key fetch with no network. */
const failing = () => Promise.reject(new TypeError('Failed to fetch'));

/** Deletes the database, which closes this context's connection to it first. */
const deleteDatabase = () =>
	new Promise<void>((resolve, reject) => {
		const request = indexedDB.deleteDatabase('jewelcase-keys');
		request.onsuccess = () => resolve();
		request.onerror = () => reject(request.error);
		request.onblocked = () => reject(new Error('The deletion was blocked.'));
	});

afterEach(deleteDatabase);

describe('loadKey', () => {
	it('fetches the key once, then loads it with no network', async () => {
		const bytes = raw();
		const fetchKey = vi.fn(async () => base64(bytes));
		const first = await loadKey('ada', fetchKey);
		const imported = await crypto.subtle.importKey('raw', bytes, 'AES-CTR', false, ['encrypt']);
		expect(first?.check).toEqual(await checkValue(imported));

		const again = await loadKey('ada', failing);
		expect(fetchKey).toHaveBeenCalledOnce();
		expect(again?.check).toEqual(first?.check);
		expect(again?.key).toBeInstanceOf(CryptoKey);
	});

	it('keeps the key unextractable once read back from the database', async () => {
		await loadKey('ada', async () => base64(raw()));
		const kept = await loadKey('ada');
		expect(kept?.key.extractable).toBe(false);
		await expect(crypto.subtle.exportKey('raw', kept!.key)).rejects.toThrow();
	});

	it('is null with nothing kept and no fetch, and rejects when the fetch fails', async () => {
		expect(await loadKey('ada')).toBeNull();
		await expect(loadKey('ada', failing)).rejects.toThrow('Failed to fetch');
		expect(await loadKey('ada')).toBeNull();
	});

	it('keeps each user’s key apart', async () => {
		const ada = await loadKey('ada', async () => base64(raw()));
		const bob = await loadKey('bob', async () => base64(raw()));
		expect((await loadKey('ada'))?.check).toEqual(ada?.check);
		expect((await loadKey('bob'))?.check).toEqual(bob?.check);
		expect(bob?.check).not.toEqual(ada?.check);
	});

	it('lets the database be deleted under it and opens it again', async () => {
		await loadKey('ada', async () => base64(raw()));
		await deleteDatabase();
		expect(await loadKey('ada')).toBeNull();
	});
});

describe('forgetKeys', () => {
	it('clears every key while another connection holds the database open', async () => {
		await loadKey('ada', async () => base64(raw()));
		await loadKey('bob', async () => base64(raw()));
		const other = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open('jewelcase-keys');
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		try {
			await forgetKeys();
			expect(await loadKey('ada')).toBeNull();
			expect(await loadKey('bob')).toBeNull();
		} finally {
			other.close();
		}
	});

	it('leaves no key stored by a fetch still in flight when it clears them, and the next fetch keeps its key', async () => {
		let answer: (key: string) => void = () => {};
		const held = new Promise<string>((resolve) => (answer = resolve));
		const fetchKey = vi.fn(() => held);
		const loading = loadKey('ada', fetchKey);
		// The fetch is asked for once the read has missed.
		await vi.waitFor(() => expect(fetchKey).toHaveBeenCalled());
		await forgetKeys();
		answer(base64(raw()));
		await expect(loading).rejects.toThrow('forgotten');
		expect(await loadKey('ada')).toBeNull();

		const again = await loadKey('ada', async () => base64(raw()));
		expect((await loadKey('ada'))?.check).toEqual(again?.check);
	});
});
