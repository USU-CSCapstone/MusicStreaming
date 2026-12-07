// The catalog's web worker: a thin shell around `CatalogSync`, so the device's copy of the
// libraries is kept current off the page's thread (`design/general.md` §7.1). `client.svelte.ts`
// is the page's side; `protocol.ts` is what they say.

import init from '$lib/catalog-wasm/jewelcase_catalog_wasm.js';
import { gated } from '$lib/gated-fetch';
import { dropLibraryImages, unlist } from '$lib/image-cache';
import { dropLibraryLists } from '$lib/queue/lists';
import type { Mutation } from '$lib/sync/mutation';
import { IdbPort } from '$lib/sync/store';
import { CatalogSync, describe } from './sync';
import type { FromWorker, ToWorker } from './protocol';

/** Sends a message to the page. */
const post = (message: FromWorker) => postMessage(message);

/** What the page sent, one message after another: starting and signing out take a while. */
let work: Promise<CatalogSync | undefined> = Promise.resolve(undefined);

/** The sync, once the module has loaded: what `busy` is answered from, outside the queue. */
let current: CatalogSync | undefined;

/** The device is working offline: no request leaves, and nothing pulls. */
let workingOffline = false;

/** The user's budget for the downloads on this device, in bytes, or null for none. */
let budget: number | null = null;

/** A tab's player waits on a stream, which the downloads pause for (A11). */
let waiting = false;

/** The sync is pausing or paused, so a read that fails now was cut short by it. */
let pausing = false;

/**
 * Handles a message from the page: `offline`, `budget` and `streaming` take effect at once,
 * `init` loads the module and makes the sync, `busy` is answered from the sync's state ahead of
 * queued work, and every other message waits, then goes to the sync in order. A read goes to the
 * sync in its turn but is answered whenever it settles, so one waiting for an index build or an
 * apply holds up neither other reads nor a pause; one the pause cuts short is left unanswered, and
 * the asking tab sends it to the next owner. The sync tells the page what each library stands at
 * whenever that changes, so no one asks. The answer to `busy` comes between the worker's
 * synchronous wasm calls, so it waits only on the call under way, but one call can outlast an
 * asker's wait: an apply chunk, an index build or a snapshot install each measured seconds on a
 * phone at 4× throttling.
 */
onmessage = ({ data }: MessageEvent<ToWorker>) => {
	// At once, ahead of the work already queued: a switch must stop what comes next.
	if (data.type === 'offline') {
		workingOffline = data.value;
		return;
	}
	// At once too: a budget raised resumes the downloads paused for it.
	if (data.type === 'budget') {
		budget = data.value;
		current?.budgetChanged();
		return;
	}
	// At once too: a stream waiting must stop the download under way.
	if (data.type === 'streaming') {
		const was = waiting;
		waiting = data.value === 'waiting';
		if (waiting !== was) current?.streamingChanged();
		return;
	}
	if (current && data.type === 'busy') {
		post({ type: 'answer', id: data.id, result: current.busy() ? '1' : '' });
		return;
	}
	if (data.type === 'init') {
		work = init({ module_or_path: data.wasm }).then(
			() =>
				(current = new CatalogSync({
					api: data.api,
					user: data.user,
					fetch: gated(() => workingOffline),
					online: () => navigator.onLine && !workingOffline,
					budget: () => budget,
					waiting: () => waiting,
					report: (r) => post({ type: 'error', ...r }),
					changed: (libraryId, kinds) => post({ type: 'changed', libraryId, kinds }),
					state: (libraries) => post({ type: 'state', libraries }),
					heavy: (on) => post({ type: 'heavy', on }),
					progress: (progress) => post({ type: 'progress', ...progress }),
					rekeyed: (libraryId) => post({ type: 'rekeyed', libraryId }),
					downloadsLost: (libraryId) => post({ type: 'downloadsLost', libraryId }),
					pinsGone: (libraryId, pins) => post({ type: 'pinsGone', libraryId, pins }),
					lost: async (libraryId) => {
						// Written where the service worker reads it for every local track, since a
						// dedicated worker has no `navigator.serviceWorker` in every engine.
						await unlist(data.user, libraryId);
						await dropLibraryImages(data.user, libraryId, data.api);
						await dropLibraryLists(data.user, libraryId);
					},
					pending: (libraryId) => pending(data.user, libraryId),
					lyricWorker: () => new Worker(data.lyricWorker, { type: 'module' }),
					lyricModule: data.lyricModule
				})),
			(error) => {
				post({ type: 'error', ...describe(error) });
				return undefined;
			}
		);
		return;
	}
	work = work.then(async (sync) => {
		// Without a module, requests fail and `started` is never sent, so the page gives the lock up.
		if (!sync) {
			if ('id' in data) post({ type: 'answer', id: data.id, error: 'the catalog is not running' });
			else if (data.type === 'pause') post({ type: 'paused' });
			return sync;
		}
		try {
			if (data.type === 'start') {
				const found = await sync.start().catch((error) => {
					post({ type: 'error', ...describe(error) });
					return undefined;
				});
				post({ type: 'started', found });
				// Only now, so a start never waits for it.
				void sync.sweep();
			} else if (data.type === 'message') sync.message(data.message);
			else if (data.type === 'pause') {
				pausing = true;
				await sync.pause();
				post({ type: 'paused' });
			} else if (data.type === 'prepareIndex') {
				sync.prepareIndex(data.library);
				post({ type: 'answer', id: data.id, result: '' });
			} else if (data.type === 'query') {
				const { id } = data;
				sync.query(data.library, data.name, data.params, data.offline, data.slow).then(
					(result) => post({ type: 'answer', id, result }),
					(error) => {
						if (!pausing) post({ type: 'answer', id, error: describe(error).message });
					}
				);
			} else if (data.type === 'download') {
				const { id, request } = data;
				// The sync answers between slices, so the worker goes on to the next message.
				const answer = (async () => {
					switch (request.type) {
						case 'pin':
						case 'unpin':
							await sync.pin(request.library, request.kind, request.id, request.type === 'unpin');
							return '';
						case 'downloadsSummary':
							return sync.downloadsSummary(request.library);
						case 'downloadStatus':
							return sync.downloadStatus(request.library, request.kind, request.ids);
						case 'downloadsUsage':
							return sync.downloadsUsage(request.library);
						case 'local':
							return JSON.stringify(await sync.local(request.library, request.track));
						case 'extras':
							return JSON.stringify(await sync.extras(request.library, request.track));
						case 'repair':
							return JSON.stringify(
								await sync.repair(request.library, request.track, request.etag, request.decode)
							);
					}
				})();
				answer.then(
					(result) => post({ type: 'answer', id, result }),
					(error) => {
						if (!pausing) post({ type: 'answer', id, error: describe(error).message });
					}
				);
			} else if (data.type === 'mutate' || data.type === 'rebase' || data.type === 'confirmed') {
				const { id } = data;
				const done =
					data.type === 'mutate'
						? sync.mutate(data.library, data.calls, data.answered)
						: data.type === 'rebase'
							? sync.rebase(data.library)
							: sync.confirmed(data.library, data.playlistId, data.version);
				done.then(
					() => post({ type: 'answer', id, result: '' }),
					(error) => {
						if (!pausing) post({ type: 'answer', id, error: describe(error).message });
					}
				);
			} else if (data.type === 'signOut') {
				await sync.signOut(data.keep);
				post({ type: 'answer', id: data.id, result: '' });
			} else {
				// A newer build's request, from a tab of that version: its asker reads the server.
				throw new Error('unknown request');
			}
		} catch (error) {
			if ('id' in data) post({ type: 'answer', id: data.id, error: describe(error).message });
			else post({ type: 'error', ...describe(error) });
		}
		return sync;
	});
};

/** `user`'s log, which the worker reads the device's own writes from; opened on first use. */
let log: IdbPort | undefined;

/**
 * The writes of the mutations `user`'s log holds for library `library`, in the order they were
 * made. A log that cannot be read gives none, so the device shows the server's rows alone.
 */
async function pending(user: string, library: string) {
	log ??= new IdbPort(user);
	try {
		const mutations = await log.all<Mutation>('mutations');
		return mutations
			.filter((mutation) => mutation.local?.library === library)
			.sort((a, b) => a.seq - b.seq)
			.flatMap((mutation) => mutation.local!.calls);
	} catch (error) {
		console.error(error);
		return [];
	}
}
