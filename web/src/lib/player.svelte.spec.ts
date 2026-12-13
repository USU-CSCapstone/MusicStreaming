import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
	PlayReport,
	PlayerState,
	RealtimeServerMessage,
	SentEdit,
	Track
} from '$lib/api/types';
import type { FromWorker, RowSection, StartRequest, ToWorker } from '$lib/queue/protocol';
import { ApiError } from '$lib/api/root';
import { connectivity } from '$lib/connectivity.svelte';
import { claim, mayActFor } from '$lib/last-known';
import { REASON_HEADER } from '$lib/downloads/local';
import { marks } from '$lib/marks.svelte';
import { sender } from '$lib/sync/sender';
import { memoryEnv } from '$lib/sync/store';

const fake = vi.hoisted(() => ({
	/** Makes the worker the queue client talks to; set below, before the player loads. */
	worker: null as unknown as () => Worker,
	/** Tracks whose fetch is held back, by ID; any other arrives at once, a minute long. */
	tracks: new Map<string, Promise<unknown>>(),
	/** The audio's playback info; by default it never arrives, so nothing plays. */
	info: null as (() => Promise<unknown>) | null,
	/** The device's copies, as the catalog's owner answers for them. */
	local: vi.fn<(library: string, track: string) => Promise<{ etag: string } | null>>(),
	/** Whether an owner serves that has the library on the device, once one does. */
	waitForDevice: vi.fn<(library: string) => Promise<boolean>>(),
	repair:
		vi.fn<(library: string, track: string, etag: string, decode: boolean) => Promise<string>>(),
	loadKey: vi.fn<(user: string, fetchKey: () => Promise<string>) => Promise<unknown>>(),
	/** How the downloads are going, as the owner last said; null while it has not said. */
	progress: null as { done: number; holdsFile?: boolean } | null,
	/** The waveform asks the player made, by track. */
	waveform: vi.fn<(library: string, track: string) => Promise<null>>(),
	/** What the player told the catalog's owner of its stream, in order. */
	streams: [] as string[],
	listeners: [] as ((message: RealtimeServerMessage) => void)[],
	/** Whether messages to the server fail to go. */
	offline: false,
	sent: [] as {
		type: string;
		report: {
			status: string;
			positionMs: number;
			start: boolean;
			itemId: string;
		};
		result: unknown;
	}[],
	plays: [] as PlayReport[],
	/** The plays sent by a request that outlives the page. */
	keptAlive: [] as PlayReport[],
	realtime: {
		deviceId: '1',
		connected: true,
		clockOffset: 0,
		on: (listener: (message: RealtimeServerMessage) => void) => fake.listeners.push(listener),
		send(message: never) {
			if (fake.offline) return false;
			fake.sent.push(message);
			return true;
		}
	}
}));

vi.mock('$lib/realtime.svelte', () => ({ realtime: fake.realtime }));
vi.mock('$lib/downloads/downloads.svelte', () => ({
	downloadsLost: () => {},
	pinsGone: () => {},
	rekeyed: () => {},
	local: (library: string, track: string) => fake.local(library, track),
	extras: async () => null,
	lostLocal: async (library: string, track: string) =>
		(await fake.waitForDevice(library)) ? fake.local(library, track) : null,
	repair: (library: string, track: string, etag: string, decode: boolean) =>
		fake.repair(library, track, etag, decode),
	streaming: (value: string) => fake.streams.push(value),
	progress: {
		get value() {
			return fake.progress;
		}
	}
}));
vi.mock('$lib/downloads/key', () => ({
	loadKey: (user: string, fetchKey: () => Promise<string>) => fake.loadKey(user, fetchKey),
	forgetKeys: async () => {}
}));
vi.mock('$lib/queue/client.svelte', async (actual) => {
	const { QueueClient } = await actual<typeof import('$lib/queue/client.svelte')>();
	const queue = new QueueClient(() => fake.worker());
	queue.connect({ on: () => () => {} }, '7');
	return { queue };
});
vi.mock('$lib/api/client', async (actual) => ({
	...(await actual<typeof import('$lib/api/client')>()),
	getTrack: (_: unknown, _library: string, id: string) =>
		fake.tracks.get(id) ?? Promise.resolve(track(id, 60)),
	getWaveform: (_: unknown, library: string, id: string) => fake.waveform(library, id),
	recordPlays: async (_: unknown, plays: PlayReport[], keepalive?: boolean) => {
		fake.plays.push(...plays);
		if (keepalive) fake.keptAlive.push(...plays);
	},
	getPlaybackInfo: () => fake.info?.() ?? new Promise(() => {})
}));

const track = (id: string, seconds: number, availability = 'available') =>
	({
		id,
		durationUs: seconds * 1e6,
		availability,
		album: {},
		artists: []
	}) as unknown as Track;

/** What a fake queue's row is: a track, one still being learned, or one that cannot be. */
type Slot = string | 'unknown' | 'unavailable';

/**
 * The queue worker, as far as the player meets it: one list of items, the first `at` of them
 * History, and a row for each that is known, being learned, or unavailable. It answers a
 * start, the edits that move through the list, and windows of rows, a moment after being asked
 * as a worker does.
 */
class FakeQueue {
	slots: Slot[] = [];
	at = 0;
	/** How many plays History holds: the moves made, which a wrap back to the first item does not undo. */
	moves = 0;
	key = '';
	repeat = 'off';
	shuffled = false;
	/** Whether the item playing is said to come from the Manual Queue. */
	playingManual = false;
	revision = 0;
	/** What the page sent, in order. */
	sent: ToWorker[] = [];
	edits: SentEdit[] = [];
	starts: StartRequest[] = [];
	/** While set, a start is not answered. */
	holdStart = false;
	/** Whether the server refuses the next start. */
	refuseStart = false;
	/** The kept queue a restore makes the active one: its items, the one playing, and the point in it. */
	kept: {
		key: string;
		slots: Slot[];
		at: number;
		positionMs: number;
		/** The item the position names, if not the current one. */
		positionItem?: string;
	} | null = null;
	/** While set, a restore is not answered until `release`. */
	holdRestore = false;
	/** Whether a Previous makes a new item, a copy, as one from History does. */
	copyOnPrevious = false;
	/** The copy that is the current item, if any. */
	copy: string | null = null;
	/** While set, the server has not confirmed the edits: the queue held is as before them. */
	holdEdits = false;
	/** The server's version, which a learned row advances. */
	version = 0;
	#heldItem: string | null = null;
	onmessage: ((event: MessageEvent<FromWorker>) => void) | null = null;
	#held: (() => void) | null = null;
	#context: unknown = null;

	postMessage(message: ToWorker) {
		this.sent.push(message);
		if (message.type === 'start') this.#start(message.id, message.request);
		else if (message.type === 'edit') this.#edit(message.edit);
		else if (message.type === 'restore') this.#restore(message.id);
		else if (message.type === 'rows') this.#rows(message.id, message.section, message.offset);
	}

	terminate() {}

	/** Tells the page, as the worker does after a change. */
	#say(message: FromWorker) {
		setTimeout(() => this.onmessage?.({ data: message } as MessageEvent<FromWorker>));
	}

	/** The item the queue is at now, which the page hears of a moment later. */
	get current() {
		return this.slots.length ? (this.copy ?? `${this.key}.${this.at}`) : null;
	}

	/** Tells the page what the queue is now. */
	#state() {
		this.revision++;
		const current = this.current;
		if (!this.holdEdits) this.#heldItem = current;
		this.#say({
			type: 'state',
			summary: {
				queueId: 'q',
				context: this.#context as never,
				version: this.version,
				revision: this.revision,
				current,
				playingManual: this.playingManual,
				held: this.#heldItem,
				manual: 0,
				upNext: Math.max(0, this.slots.length - this.at - 1),
				history: this.moves,
				repeat: this.repeat as never,
				shuffled: this.shuffled
			}
		});
	}

	#start(id: number, request: StartRequest) {
		this.starts.push(request);
		const reply = () => {
			const { source, total, loaded } = request;
			this.key = source.key;
			this.#context = request.context;
			this.slots = source.tracks ?? [
				...(loaded ?? []),
				...Array<Slot>(Math.max(0, (total ?? 0) - (loaded?.length ?? 0))).fill('unknown')
			];
			this.at = request.start;
			this.moves = 0;
			this.#state();
			this.#say({ type: 'started', id, ok: true });
			if (this.refuseStart) {
				this.#say({
					type: 'refused',
					refusal: {
						code: 'validation_failed',
						message: 'The server refused this start.',
						edit: null
					}
				});
			}
		};
		if (this.holdStart) this.#held = reply;
		else reply();
	}

	/** Answers a restore of `kept`, or with `not_found` if none; held back while `holdRestore` is set. */
	#restore(id: number) {
		const reply = () => {
			const kept = this.kept;
			if (!kept) {
				return this.#say({
					type: 'restored',
					id,
					result: { ok: false, code: 'not_found', message: 'That queue is gone.' }
				});
			}
			Object.assign(this, { key: kept.key, slots: kept.slots, at: kept.at, moves: 0 });
			this.#state();
			this.#say({
				type: 'restored',
				id,
				result: {
					ok: true,
					position: {
						item: kept.positionItem ?? `${kept.key}.${kept.at}`,
						positionMs: kept.positionMs
					}
				}
			});
		};
		if (this.holdRestore) this.#held = reply;
		else reply();
	}

	/** Confirms the edits held. */
	releaseEdits() {
		this.holdEdits = false;
		this.#state();
	}

	/** Answers the held start. */
	release() {
		this.#held?.();
		this.#held = null;
	}

	#edit(edit: SentEdit) {
		this.edits.push(edit);
		if (edit.type === 'next') {
			if (this.at + 1 < this.slots.length) this.at++;
			else if (this.repeat === 'all') this.at = 0;
			this.moves++;
		} else if (edit.type === 'jump') {
			this.at = Number(edit.item.split('.')[1]);
		} else if (edit.type === 'rewind') {
			this.at = Number(edit.play.item.split('.')[1]);
		} else if (edit.type === 'previous') {
			this.at = Math.max(0, this.at - 1);
			this.copy = this.copyOnPrevious ? `${this.key}.p` : null;
			this.moves = Math.max(0, this.moves - 1);
		} else if (edit.type === 'repeat') this.repeat = edit.mode;
		else if (edit.type === 'shuffle') this.shuffled = edit.on;
		this.#state();
	}

	#rows(id: number, section: RowSection, offset: number) {
		const at = section === 'current' ? this.at : section === 'upNext' ? this.at + 1 + offset : -1;
		const slot = this.slots[at];
		const rows =
			slot === undefined
				? []
				: [
						{
							item: section === 'current' && this.copy ? this.copy : `${this.key}.${at}`,
							libraryId: '11',
							status: (slot === 'unknown' || slot === 'unavailable' ? slot : 'known') as
								| 'known'
								| 'unknown'
								| 'unavailable',
							track: slot === 'unknown' || slot === 'unavailable' ? null : slot
						}
					];
		this.#say({
			type: 'rows',
			id,
			window: { section, offset, total: rows.length, revision: this.revision, rows }
		});
	}

	/** A row learned or given up on, as when its list or page arrives or fails. */
	learn(position: number, slot: Slot) {
		this.slots[position] = slot;
		this.version++;
		this.#state();
	}

	/** Another device's move, as the queue then says it. */
	moveTo(position: number) {
		this.at = position;
		this.#state();
	}
}

const queueWorker = new FakeQueue();
fake.worker = () => queueWorker as unknown as Worker;

// Before the player sets its handlers, so a test can act as the lock screen does.
const setAction = vi.spyOn(navigator.mediaSession, 'setActionHandler');
const action = (name: MediaSessionAction) =>
	setAction.mock.calls.findLast(([a]) => a === name)![1]!({ action: name });

const { player } = await import('./player.svelte');
const { controls } = await import('./controls.svelte');
const { playback } = await import('./playback.svelte');
const { queue } = await import('$lib/queue/client.svelte');

const send = (message: RealtimeServerMessage) =>
	fake.listeners.forEach((listener) => listener(message));

/** Sends the account's state, another device playing item `0`, with `changes` over it. */
function state(changes: Partial<PlayerState> = {}) {
	send({
		type: 'player',
		state: {
			status: 'playing',
			activeDeviceId: '2',
			itemId: '0',
			positionMs: 10_000,
			positionAt: new Date().toISOString(),
			volume: 0.2,
			...changes
		}
	});
}

/** The item the player's own queue is at, as the device playing it reports it. */
const own = () => `${queueWorker.key}.${queueWorker.at}`;

/**
 * Another tab says it plays, as a player does on starting. Settles once this player has heard it:
 * the message comes in a task of its own, late on a slow machine, and the player's channel, older
 * than the one listening here, is told first.
 */
async function anotherTabPlays() {
	const tab = new BroadcastChannel('jewelcase.player');
	const listening = new BroadcastChannel('jewelcase.player');
	const heard = new Promise((resolve) => (listening.onmessage = resolve));
	tab.postMessage('started');
	await heard;
	tab.close();
	listening.close();
}

/**
 * The queue holds `trackId` as its current item, and another device reports it plays it: the
 * state names the item, and the track is the queue's to say.
 */
async function heldAs(trackId: string, changes: Partial<PlayerState> = {}) {
	// Another tab plays, so this player, if it held a queue before, does not follow it to the track.
	await anotherTabPlays();
	queueWorker.key = `K${trackId}`;
	queueWorker.slots = [trackId];
	queueWorker.moveTo(0);
	await settle();
	state({ itemId: `K${trackId}.0`, ...changes });
}

const transfer = (play: boolean) =>
	send({
		type: 'execute',
		command: { type: 'transfer', commandId: crypto.randomUUID(), deviceId: '1', play }
	});

const result = () => vi.waitFor(() => fake.sent.find((m) => m.type === 'commandResult')!.result);

/**
 * The reports sent that took playback over. Only those: an earlier test's audio may still report
 * as it fails to load, late on a slow machine.
 */
const tookOver = () => fake.sent.filter((m) => m.type === 'progress' && m.report.start);

beforeEach(async () => {
	marks.clear();
	sender.start('7', { env: memoryEnv() });
	queueWorker.sent.length = queueWorker.edits.length = queueWorker.starts.length = 0;
	queueWorker.holdStart = false;
	queueWorker.copyOnPrevious = queueWorker.holdEdits = false;
	queueWorker.copy = null;
	queueWorker.refuseStart = false;
	queueWorker.repeat = 'off';
	queueWorker.shuffled = false;
	queueWorker.playingManual = false;
	queueWorker.release();
	fake.sent.length = 0;
	fake.plays.length = fake.keptAlive.length = 0;
	fake.offline = false;
	fake.tracks.clear();
	fake.info = null;
	fake.local.mockReset().mockResolvedValue(null);
	fake.waitForDevice.mockReset().mockResolvedValue(true);
	fake.repair.mockReset().mockResolvedValue('repaired');
	fake.loadKey.mockReset().mockResolvedValue({});
	fake.progress = null;
	fake.waveform.mockReset().mockResolvedValue(null);
	player.libraryId = '11';
	player.volume = 0.8;
	player.finished = false;
});

afterEach(() => {
	sender.stop();
	delete (navigator.serviceWorker as { controller?: unknown }).controller;
	connectivity.setWorkOffline(false);
	connectivity.reach();
});

/** Puts a service worker in control of the page, or none. */
function controller(on: boolean) {
	Object.defineProperty(navigator.serviceWorker, 'controller', {
		value: on ? {} : null,
		configurable: true
	});
}

describe('player', () => {
	it('takes playback over when another device moves it here', async () => {
		await heldAs('41');
		transfer(true);
		expect(await result()).toMatchObject({ status: 'applied' });
		const [report] = fake.sent;
		expect(report.type, 'taken over before answering').toBe('progress');
		expect(report.report).toMatchObject({
			start: true,
			itemId: 'K41.0',
			status: 'buffering',
			// Its own volume, not the other device's.
			volume: 0.8
		});
		expect(report.report.positionMs).toBeGreaterThanOrEqual(10_000);
		expect(player.current?.id).toBe('41');
	});

	it('says when there is nothing it can pick up', async () => {
		await heldAs('41');
		player.libraryId = '12';
		transfer(true);
		expect(await result()).toMatchObject({
			status: 'failed',
			reason: 'This device could not pick up playback.'
		});
		expect(tookOver()).toEqual([]);
	});

	it('does not take back what another device took over meanwhile', async () => {
		let arrive: (track: Track) => void = () => {};
		fake.tracks.set('43', new Promise((resolve) => (arrive = resolve)));
		await heldAs('43');
		transfer(true);
		state({ itemId: 'K43.0', activeDeviceId: '3' });
		arrive(track('43', 60));
		expect(await result()).toMatchObject({ status: 'failed' });
		expect(tookOver()).toEqual([]);
	});

	it('does not pick up what was playing elsewhere once a track is started here meanwhile', async () => {
		let arrive: (track: Track) => void = () => {};
		fake.tracks.set('46', new Promise((resolve) => (arrive = resolve)));
		await heldAs('46');
		const pickUp = player.pickUp();
		player.play([track('81', 60), track('82', 60)], 0, { type: 'album', id: '9' });
		await settle();
		arrive(track('46', 60));
		// The start won, which is no failure to show.
		await expect(pickUp).resolves.toBeUndefined();
		await settle();
		expect(player.current?.id).toBe('81');
		expect(player.item).toBe(queue.current);
	});

	it('picks up once when asked to twice', async () => {
		let arrive: (track: Track) => void = () => {};
		fake.tracks.set('48', new Promise((resolve) => (arrive = resolve)));
		await heldAs('48');
		const first = player.pickUp();
		const second = player.pickUp();
		arrive(track('48', 60));
		await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
		expect(player.current?.id).toBe('48');
		expect(player.item).toBe('K48.0');
		// One start: what the audio reports after it, as it loads on a slow machine, is not another.
		expect(tookOver()).toHaveLength(1);
	});

	it('starts no later than the end of the track', async () => {
		await heldAs('44', { positionMs: 0 });
		fake.tracks.set('45', Promise.resolve(track('45', 5)));
		await heldAs('45', { positionMs: 30_000 });
		transfer(true);
		await result();
		expect(tookOver()[0].report.positionMs).toBe(5000);
	});

	it('waits paused on a track that cannot play, rather than playing the next', async () => {
		fake.info = () => Promise.reject(new Error('gone'));
		await heldAs('47');
		transfer(false);
		await result();
		// For the failure to be handled.
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(player.current?.id).toBe('47');
	});

	it('stays the player shown once it runs out of tracks, until playback starts again', async () => {
		fake.info = () => Promise.reject(new Error('gone'));
		player.play([track('46', 60)], 0);
		// The server confirms the takeover before the track turns out to be the last.
		state({ status: 'paused', activeDeviceId: '1', itemId: own() });
		// As if it had played most of the way.
		player.position = 55;
		await vi.waitFor(() => expect(player.finished).toBe(true));
		expect(fake.sent.at(-1)?.report, 'at the start of the last track').toMatchObject({
			status: 'stopped',
			positionMs: 0
		});
		state({ status: 'stopped', activeDeviceId: null, itemId: own() });
		expect(controls.remote).toBe(false);

		void player.resume();
		expect(fake.sent.at(-1)?.report, 'loaded again, taking over').toMatchObject({
			status: 'buffering',
			positionMs: 0,
			start: true
		});
		// Its audio fails again: `finished` still holds from before, so it is the report that says so.
		await vi.waitFor(() => expect(fake.sent.at(-1)?.report).toMatchObject({ status: 'stopped' }));

		state({ activeDeviceId: '2', itemId: own() });
		expect(player.finished).toBe(false);
		state({ status: 'stopped', activeDeviceId: null, itemId: own() });
		expect(controls.remote, 'stopped elsewhere').toBe(true);
	});

	it('shows a stop that is not its own, as one heard on reconnecting', async () => {
		fake.info = () => Promise.reject(new Error('gone'));
		player.play([track('49', 60)], 0);
		state({ status: 'paused', activeDeviceId: '1', itemId: own() });
		await vi.waitFor(() => expect(player.finished).toBe(true));
		state({ status: 'stopped', activeDeviceId: null, itemId: 'other.0' });
		expect(player.finished).toBe(false);
	});

	it('stays paused when paused before the track has its audio', async () => {
		let arrive: (info: unknown) => void = () => {};
		fake.info = () => new Promise((resolve) => (arrive = resolve));
		const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
		player.play([track('51', 60)], 0);
		expect(player.playing, 'shown playing at once').toBe(true);
		send({ type: 'execute', command: { type: 'pause', commandId: crypto.randomUUID() } });
		expect(await result()).toMatchObject({ status: 'applied' });
		expect(player.playing).toBe(false);
		arrive({ variant: 'original' });
		await new Promise((resolve) => setTimeout(resolve));
		expect(play).not.toHaveBeenCalled();
		play.mockRestore();
	});

	it('stays on a track paused while it starts, rather than playing the next', async () => {
		fake.info = () => Promise.resolve({ variant: 'original' });
		let abort = () => {};
		const play = vi
			.spyOn(HTMLMediaElement.prototype, 'play')
			.mockImplementation(
				() => new Promise((_, reject) => (abort = () => reject(new DOMException('', 'AbortError'))))
			);
		player.play([track('52', 60), track('53', 60)], 0);
		await vi.waitFor(() => expect(play).toHaveBeenCalled());
		player.toggle();
		// As the browser does to a play cut short by a pause.
		abort();
		await new Promise((resolve) => setTimeout(resolve));
		expect(player.current?.id).toBe('52');
		expect(play).toHaveBeenCalledOnce();
		play.mockRestore();
	});

	it('stays on a track the browser pauses while it starts, rather than playing the next', async () => {
		fake.info = () => Promise.resolve({ variant: 'original' });
		let abort = () => {};
		const play = vi
			.spyOn(HTMLMediaElement.prototype, 'play')
			.mockImplementation(
				() => new Promise((_, reject) => (abort = () => reject(new DOMException('', 'AbortError'))))
			);
		player.play([track('54', 60), track('55', 60)], 0);
		await vi.waitFor(() => expect(play).toHaveBeenCalled());
		// As the browser does by itself, as when headphones are unplugged.
		(play.mock.contexts[0] as HTMLAudioElement).dispatchEvent(new Event('pause'));
		abort();
		await new Promise((resolve) => setTimeout(resolve));
		expect(player.current?.id).toBe('54');
		expect(player.playing).toBe(false);
		play.mockRestore();
	});

	it('starts where it was moved to before its audio arrived', async () => {
		fake.info = () => Promise.resolve({ variant: 'original' });
		const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
		await heldAs('56', { positionMs: 30_000 });
		transfer(true);
		await result();
		await vi.waitFor(() => expect(play).toHaveBeenCalled());
		const audio = play.mock.contexts[0] as HTMLAudioElement;
		player.seek(5);
		audio.dispatchEvent(new Event('loadedmetadata'));
		expect(audio.currentTime).toBe(5);
		play.mockRestore();
	});

	it('takes nothing over once another tab plays, though it could not say it played here', async () => {
		fake.offline = true;
		player.play([track('57', 60)], 0);
		const tab = new BroadcastChannel('jewelcase.player');
		tab.postMessage('started');
		await vi.waitFor(() => expect(player.playing).toBe(false));
		tab.close();
		fake.offline = false;
		send({ type: 'hello', deviceId: '1', serverTime: new Date().toISOString() });
		state();
		player.setVolume(0.5);
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(fake.sent).toEqual([]);
	});

	describe.each(['stream', 'local'] as const)('playing from the %s', (source) => {
		/** What the audio's URL says of where it plays from. */
		const sourced = source === 'local' ? '/local/11/' : '/audio?';
		beforeEach(() => {
			if (source !== 'local') return;
			controller(true);
			fake.local.mockResolvedValue({ etag: '"e1"' });
		});

		it('starts a new play when it plays again after the page was hidden', async () => {
			fake.info = () => Promise.resolve({ variant: 'original' });
			const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
			player.play([track('58', 60)], 0);
			await vi.waitFor(() => expect(play).toHaveBeenCalled());
			const audio = play.mock.contexts[0] as HTMLAudioElement;
			expect(audio.src).toContain(sourced);
			audio.dispatchEvent(new Event('playing'));
			dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
			// Back from the back/forward cache.
			audio.dispatchEvent(new Event('playing'));
			await sender.idle();
			// The last two: one the run before left under way ends as this one starts.
			const [first, second] = [...new Set(fake.plays.map((p) => p.playId))].slice(-2);
			expect(fake.plays.filter((p) => p.playId === first).at(-1)?.end).toBe('stopped');
			expect(fake.plays.filter((p) => p.playId === second).map((p) => p.end)).toEqual([null]);
			play.mockRestore();
		});

		/** A track of the queue playing, as its audio element says. */
		async function playingAudio(id: string) {
			fake.info = () => Promise.resolve({ variant: 'original' });
			const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
			player.play([track(id, 60)], 0);
			await vi.waitFor(() => expect(play).toHaveBeenCalled());
			const audio = play.mock.contexts[0] as HTMLAudioElement;
			expect(audio.src).toContain(sourced);
			audio.dispatchEvent(new Event('playing'));
			await sender.idle();
			return { audio, play };
		}

		it('checkpoints the play under way when the page goes to the background', async () => {
			const { play } = await playingAudio('62');
			const plays = vi.spyOn(sender, 'enqueue');
			Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
			try {
				document.dispatchEvent(new Event('visibilitychange'));
			} finally {
				delete (document as { visibilityState?: unknown }).visibilityState;
			}
			expect(plays).toHaveBeenCalledTimes(1);
			expect(plays.mock.calls[0][1]).toMatchObject({ trackId: '62', end: null });
			plays.mockRestore();
			play.mockRestore();
		});

		it('checkpoints the play every 30 seconds while it plays, and not once it is paused', async () => {
			vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
			try {
				const { audio, play } = await playingAudio('63');
				const plays = vi.spyOn(sender, 'enqueue');
				vi.advanceTimersByTime(29_000);
				expect(plays).not.toHaveBeenCalled();
				vi.advanceTimersByTime(1000);
				expect(plays).toHaveBeenCalledTimes(1);
				expect(plays.mock.calls[0][1]).toMatchObject({ trackId: '63', end: null });
				plays.mockClear();
				audio.dispatchEvent(new Event('pause'));
				plays.mockClear();
				vi.advanceTimersByTime(90_000);
				expect(plays).not.toHaveBeenCalled();
				plays.mockRestore();
				play.mockRestore();
			} finally {
				vi.useRealTimers();
			}
		});

		it('reports that it plays once its audio does', async () => {
			const { play } = await playingAudio('64');
			await settle();
			expect(fake.sent.at(-1)?.report).toMatchObject({ itemId: own(), status: 'playing' });
			play.mockRestore();
		});

		it('records a play of a Manual Queue item as manual', async () => {
			fake.info = () => Promise.resolve({ variant: 'original' });
			const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
			queueWorker.playingManual = true;
			player.play([track('61', 60)], 0);
			await vi.waitFor(() => expect(play).toHaveBeenCalled());
			expect(queue.playingManual).toBe(true);
			const audio = play.mock.contexts[0] as HTMLAudioElement;
			expect(audio.src).toContain(sourced);
			audio.dispatchEvent(new Event('playing'));
			await sender.idle();
			expect(fake.plays.filter((p) => p.trackId === '61').map((p) => p.origin)).toEqual(['manual']);
			play.mockRestore();
		});
	});

	describe('closing the page with a play under way', () => {
		/** The page's log, of an account of its own, on the device's own predicate. */
		const user = `spec-${crypto.randomUUID()}`;
		beforeEach(() => {
			sender.stop();
			claim(user);
			sender.start(user, { env: { ...memoryEnv(), mayActFor } });
		});
		afterEach(() => localStorage.removeItem('jewelcase-owner'));

		/** Plays a track until its play is reported, then closes the page. */
		async function closeWhilePlaying(id: string) {
			fake.info = () => Promise.resolve({ variant: 'original' });
			const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
			player.play([track(id, 60)], 0);
			await vi.waitFor(() => expect(play).toHaveBeenCalled());
			(play.mock.contexts[0] as HTMLAudioElement).dispatchEvent(new Event('playing'));
			await sender.idle();
			play.mockRestore();
			return () => dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
		}

		it('sends its last report by a request that outlives the page', async () => {
			const close = await closeWhilePlaying('65');
			close();
			expect(fake.keptAlive.map((p) => [p.trackId, p.end])).toEqual([['65', 'stopped']]);
		});

		it('sends nothing once a wipe has taken the device from the account', async () => {
			const close = await closeWhilePlaying('66');
			// Another tab's sign-in has begun its wipe: the cookie may be another account's already.
			localStorage.removeItem('jewelcase-owner');
			close();
			expect(fake.keptAlive).toEqual([]);
		});
	});

	it('leaves the lock screen to the device that took over', async () => {
		player.play([track('59', 60), track('60', 60)], 0);
		// Once the server has the queue, it hears of this device.
		await settle();
		expect(navigator.mediaSession.metadata).not.toBeNull();
		state({ activeDeviceId: '1', itemId: own() });
		state({ itemId: 'other.0' });
		expect(player.playing).toBe(false);
		expect(navigator.mediaSession.metadata).toBeNull();

		// As a headset does as it connects, which must not take playback back here.
		fake.sent.length = 0;
		action('play');
		action('nexttrack');
		expect(fake.sent).toEqual([]);
		expect(player.current?.id).toBe('59');
	});

	// Last, since its audio goes on loading.
	it('arrives paused, where playback stopped', async () => {
		const info = vi.fn(() => Promise.resolve({ variant: 'original' }));
		fake.info = info;
		const play = vi.spyOn(HTMLMediaElement.prototype, 'play');
		await heldAs('42', { activeDeviceId: null, status: 'stopped' });
		transfer(false);
		expect(await result()).toMatchObject({ status: 'applied' });
		expect(tookOver()[0].report).toMatchObject({
			start: true,
			itemId: 'K42.0',
			status: 'paused',
			positionMs: 10_000
		});
		await vi.waitFor(() => expect(info).toHaveBeenCalled());
		await new Promise((resolve) => setTimeout(resolve));
		expect(play).not.toHaveBeenCalled();
	});
});

/** Lets the queue worker's answers, and what the player does with them, happen. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

describe('player and the queue', () => {
	const album = { type: 'album', id: '9' } as const;
	const recipe = { type: 'album', albumId: '9', sort: 'album', order: 'asc' } as const;
	/** Plays a started queue's audio, and answers with the element so a test can end its track. */
	async function playing(...ids: string[]) {
		fake.info = () => Promise.resolve({ variant: 'original' });
		const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
		player.play(
			ids.map((id) => track(id, 60) as never),
			0,
			album
		);
		await settle();
		return { play, audio: play.mock.contexts[0] as HTMLAudioElement };
	}

	it('stopStreaming pauses and lets go of the stream, and playing again asks for the audio anew', async () => {
		const { audio } = await playing('71');
		expect(audio.getAttribute('src')).not.toBeNull();
		const load = vi.spyOn(audio, 'load');

		player.stopStreaming();
		expect(player.playing).toBe(false);
		expect(audio.getAttribute('src')).toBeNull();
		expect(load).toHaveBeenCalled();

		const info = vi.fn(() => Promise.resolve({ variant: 'original' }));
		fake.info = info;
		void player.resume().catch(() => {});
		await settle();
		expect(info).toHaveBeenCalled();
		expect(audio.getAttribute('src')).not.toBeNull();
	});

	it('stops, once and quietly, when the account loses the library of the track it plays', async () => {
		const { audio } = await playing('72', '73');
		const pause = vi.spyOn(audio, 'pause');
		const fail = vi.spyOn(playback, 'fail');
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			let asked = 0;
			fake.info = () => {
				asked++;
				return Promise.reject(new ApiError(404, 'not_found', 'Not found'));
			};
			send({ type: 'accessChanged' });
			await vi.waitFor(() => expect(player.finished).toBe(true));
			await vi.advanceTimersByTimeAsync(30_000);

			expect(asked).toBe(1);
			expect(player.playing).toBe(false);
			expect(pause).toHaveBeenCalled();
			expect(queueWorker.edits).toEqual([]);
			expect(fail).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
			fail.mockRestore();
		}
	});

	it('plays on when the account’s access changes but still reaches the track it plays', async () => {
		const { play } = await playing('74');
		const played = play.mock.calls.length;
		const info = vi.fn(() => Promise.resolve({ variant: 'original' }));
		fake.info = info;
		send({ type: 'accessChanged' });
		await settle();

		expect(info).toHaveBeenCalledOnce();
		expect(player.playing).toBe(true);
		expect(player.finished).toBe(false);
		expect(play.mock.calls.length).toBe(played);
	});

	it('plays on when the check of access after a change cannot reach the server', async () => {
		await playing('75');
		const info = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
		fake.info = info;
		send({ type: 'accessChanged' });
		await settle();

		expect(info).toHaveBeenCalledOnce();
		expect(player.playing).toBe(true);
		expect(player.finished).toBe(false);
	});

	it('start plays immediately, and reports its item once the server has the queue', async () => {
		queueWorker.holdStart = true;
		player.play([track('61', 60), track('62', 60), track('63', 60)] as never, 1, album);

		expect(player.current?.id).toBe('62');
		expect(player.playing).toBe(true);
		const [request] = queueWorker.starts;
		expect(request).toMatchObject({
			start: 1,
			context: album,
			source: { libraryId: '11', tracks: ['61', '62', '63'] }
		});
		// The server refuses an item its queue lacks, and would not take the report again.
		expect(fake.sent, 'nothing reported while the start is on its way').toEqual([]);

		queueWorker.release();
		await settle();
		expect(fake.sent.at(-1)!.report).toMatchObject({
			start: true,
			itemId: `${request.source.key}.1`,
			status: 'buffering'
		});
	});

	it('restores a kept queue where it was left, and reports as a start once the server has it', async () => {
		const { play } = await playing('61', 'x');
		fake.sent.length = 0;
		queueWorker.kept = { key: 'K', slots: ['71', '72', '73'], at: 1, positionMs: 42_500 };
		queueWorker.holdRestore = true;

		const restored = player.restore('kept-queue');
		await settle();
		expect(player.current?.id, 'the queue playing stays until the server answers').toBe('61');
		expect(fake.sent, 'nothing is reported meanwhile').toEqual([]);

		queueWorker.release();
		expect(await restored).toBeNull();
		await settle();
		expect(player.current?.id).toBe('72');
		expect(player.position).toBeCloseTo(42.5, 1);
		expect(play.mock.calls.length).toBeGreaterThan(1);
		expect(fake.sent.at(-1)!.report).toMatchObject({ start: true, itemId: 'K.1' });
		queueWorker.holdRestore = false;
	});

	it('plays a restored queue whose current row is still unknown, on a device not holding playback', async () => {
		await playing('61', 'x');
		// Another tab plays, so this player no longer holds playback.
		await anotherTabPlays();
		fake.sent.length = 0;
		queueWorker.kept = { key: 'K', slots: ['71', 'unknown', '73'], at: 1, positionMs: 9_000 };
		expect(await player.restore('kept-queue')).toBeNull();
		await settle();
		expect(player.current?.id).toBe('61');

		queueWorker.learn(1, '72');
		await vi.waitFor(() => expect(player.current?.id).toBe('72'));
		expect(player.position).toBeCloseTo(9, 0);
		await vi.waitFor(() =>
			expect(fake.sent.at(-1)!.report).toMatchObject({ start: true, itemId: 'K.1' })
		);
	});

	it('starts a restored queue at the beginning when the position names another item', async () => {
		await playing('61', 'x');
		queueWorker.kept = {
			key: 'K',
			slots: ['71', '72'],
			at: 1,
			positionMs: 30_000,
			positionItem: 'K.0'
		};
		expect(await player.restore('kept-queue')).toBeNull();
		await settle();
		expect(player.current?.id).toBe('72');
		expect(player.position).toBeLessThan(1);
	});

	it('says why a kept queue was not restored, and plays on', async () => {
		await playing('61', 'x');
		queueWorker.kept = null;
		expect(await player.restore('kept-queue')).toBe('That queue is gone.');
		await settle();
		expect(player.current?.id).toBe('61');
		expect(player.playing).toBe(true);
	});

	it('moves on when a track ends while a restore that fails is awaited', async () => {
		const { audio } = await playing('61', '62');
		queueWorker.kept = null;
		queueWorker.holdRestore = true;
		const restored = player.restore('kept-queue');
		await settle();
		audio.dispatchEvent(new Event('ended'));
		expect(queueWorker.edits, 'the queue it would move is not the one held yet').toEqual([]);

		queueWorker.release();
		expect(await restored).toBe('That queue is gone.');
		expect(queueWorker.edits).toEqual([{ type: 'next' }]);
		await vi.waitFor(() => expect(player.current?.id).toBe('62'));
		queueWorker.holdRestore = false;
	});

	it('stops the audio of the queue it replaces when the restored queue has no current item', async () => {
		await playing('61');
		queueWorker.kept = { key: 'K', slots: [], at: 0, positionMs: 0 };
		expect(await player.restore('kept-queue')).toBeNull();
		await settle();
		expect(player.playing).toBe(false);
		expect(player.finished).toBe(true);
	});

	it('reports a Previous that makes a new item once the server has the edit', async () => {
		fake.info = () => Promise.resolve({ variant: 'original' });
		player.play([track('64', 60), track('65', 60), track('67', 60)] as never, 0, album);
		await settle();
		player.next();
		await settle();
		fake.sent.length = 0;
		queueWorker.copyOnPrevious = true;
		queueWorker.holdEdits = true;
		player.position = 0;
		player.previous();
		await settle();
		const named = () => fake.sent.filter((m) => m.report.itemId === `${queueWorker.key}.p`);
		expect(named(), "the copy is not the server's yet").toEqual([]);
		queueWorker.releaseEdits();
		await settle();
		expect(fake.sent.at(-1)!.report).toMatchObject({ itemId: `${queueWorker.key}.p` });
	});

	it('reports again when the queue reaches the item its report was refused for', async () => {
		fake.info = () => Promise.resolve({ variant: 'original' });
		player.play([track('66', 60)] as never, 0, album);
		await settle();
		const item = own();
		// The server answered with a state that does not have this device at the item.
		state({ activeDeviceId: null, status: 'stopped', itemId: 'older.0' });
		fake.sent.length = 0;
		queueWorker.learn(0, '66');
		await settle();
		expect(fake.sent.at(-1)?.report).toMatchObject({ itemId: item });
	});

	it("sends a view's recipe with the clicked row and the rows it loaded, and no tracks", () => {
		queueWorker.holdStart = true;
		player.play([track('61', 60), track('62', 60)] as never, 1, album, { recipe, total: 5 });

		const [request] = queueWorker.starts;
		expect(request).toMatchObject({ start: 1, startTrackId: '62', total: 5, loaded: ['61', '62'] });
		expect(request.source).toMatchObject({ libraryId: '11', recipe });
		expect(request.source).not.toHaveProperty('tracks');
	});

	it('moves on with a next edit, applied at once, and plays what the queue moves to', async () => {
		await playing('64', '65', '66');
		player.next();

		expect(queueWorker.edits).toEqual([{ type: 'next' }]);
		await vi.waitFor(() => expect(player.current?.id).toBe('65'));
		expect(fake.sent.at(-1)!.report.itemId).toBe(`${queueWorker.key}.1`);
	});

	it('stays paused on the next track when paused while it is looked up', async () => {
		let arrive: (track: unknown) => void = () => {};
		fake.tracks.set('68', new Promise((resolve) => (arrive = resolve)));
		const { play } = await playing('67', '68');
		player.next();
		await settle();
		expect(player.current?.id, 'still on the track before').toBe('67');
		const plays = play.mock.calls.length;

		player.toggle();
		expect(player.playing).toBe(false);
		arrive(track('68', 60));
		await vi.waitFor(() => expect(player.current?.id).toBe('68'));
		await settle();
		expect(player.playing).toBe(false);
		expect(play.mock.calls.length, 'its audio waits, paused').toBe(plays);
		expect(fake.sent.at(-1)!.report).toMatchObject({ itemId: own(), status: 'paused' });
	});

	it('plays the next track once it is looked up, when paused and played again meanwhile', async () => {
		let arrive: (track: unknown) => void = () => {};
		fake.tracks.set('70', new Promise((resolve) => (arrive = resolve)));
		const { play } = await playing('69', '70');
		player.next();
		await settle();
		player.toggle();
		player.toggle();
		const plays = play.mock.calls.length;

		arrive(track('70', 60));
		await vi.waitFor(() => expect(player.current?.id).toBe('70'));
		await settle();
		expect(player.playing).toBe(true);
		expect(play.mock.calls.length).toBeGreaterThan(plays);
	});

	it('stays paused when the track paused while it is looked up cannot play', async () => {
		let arrive: (track: unknown) => void = () => {};
		fake.tracks.set('91', new Promise((resolve) => (arrive = resolve)));
		const { play } = await playing('90', '91', '92');
		player.next();
		await settle();
		player.toggle();
		const plays = play.mock.calls.length;

		arrive(track('91', 60, 'missing'));
		await vi.waitFor(() => expect(player.current?.id).toBe('92'));
		await settle();
		expect(player.playing).toBe(false);
		expect(play.mock.calls.length).toBe(plays);
	});

	it('plays what Next moves to, when pressed again during a paused lookup', async () => {
		let arrive: (track: unknown) => void = () => {};
		fake.tracks.set('94', new Promise((resolve) => (arrive = resolve)));
		const { play } = await playing('93', '94', '95');
		player.next();
		await settle();
		player.toggle();
		const plays = play.mock.calls.length;

		player.next();
		await vi.waitFor(() => expect(player.current?.id).toBe('95'));
		await settle();
		expect(player.playing).toBe(true);
		expect(play.mock.calls.length).toBeGreaterThan(plays);
		arrive(track('94', 60));
	});

	it('moves on with a next edit when the track ends, or plays it again under Repeat One', async () => {
		const { play, audio } = await playing('64', '65');
		audio.dispatchEvent(new Event('ended'));
		expect(queueWorker.edits).toEqual([{ type: 'next' }]);
		await vi.waitFor(() => expect(player.current?.id).toBe('65'));

		player.setRepeat('one');
		await settle();
		const plays = play.mock.calls.length;
		audio.dispatchEvent(new Event('ended'));
		expect(queueWorker.edits.filter((e) => e.type === 'next')).toHaveLength(1);
		await vi.waitFor(() => expect(play.mock.calls.length).toBeGreaterThan(plays));
		expect(player.current?.id).toBe('65');
	});

	it('unknown rows wait or skip: waits for a row that is being learned, and plays it once it is', async () => {
		fake.info = () => Promise.resolve({ variant: 'original' });
		player.play([track('71', 60), track('72', 60)] as never, 1, album, { recipe, total: 4 });
		await settle();
		player.next();
		await settle();
		expect(queueWorker.edits).toEqual([{ type: 'next' }]);
		expect(player.current?.id, 'still on the track before').toBe('72');

		queueWorker.learn(2, '73');
		await vi.waitFor(() => expect(player.current?.id).toBe('73'));
		expect(queueWorker.edits, 'nothing skipped').toHaveLength(1);
	});

	it('unknown rows wait or skip: skips in place a row that cannot be learned, and stops at the end of the queue', async () => {
		fake.info = () => Promise.resolve({ variant: 'original' });
		player.play([track('71', 60), track('72', 60)] as never, 1, album, { recipe, total: 5 });
		await settle();
		queueWorker.learn(2, 'unavailable');
		queueWorker.learn(3, '74');
		queueWorker.learn(4, 'unavailable');
		player.next();
		await vi.waitFor(() => expect(player.current?.id).toBe('74'));
		expect(queueWorker.edits).toEqual([{ type: 'next' }, { type: 'next' }]);

		player.next();
		await vi.waitFor(() => expect(player.finished).toBe(true));
	});

	it('skips in place a track that is missing, in the way it was going', async () => {
		fake.tracks.set('82', Promise.resolve(track('82', 60, 'missing')));
		fake.info = () => Promise.resolve({ variant: 'original' });
		player.play([track('81', 60), track('82', 60), track('83', 60)] as never, 0, album);
		await settle();
		player.next();
		await vi.waitFor(() => expect(player.current?.id).toBe('83'));
		expect(queueWorker.edits).toEqual([{ type: 'next' }, { type: 'next' }]);

		queueWorker.learn(1, '82');
		player.position = 0;
		player.previous();
		await vi.waitFor(() => expect(player.current?.id).toBe('81'));
		expect(queueWorker.edits.map((e) => e.type)).toEqual(['next', 'next', 'previous', 'previous']);
		expect(queueWorker.edits[2]).toMatchObject({ key: expect.stringMatching(/^[0-9a-f-]{36}$/) });
	});

	it('skips in place a track the user hid since it was queued, as the server says or here', async () => {
		fake.tracks.set('82', Promise.resolve({ ...track('82', 60), hidden: true } as Track));
		fake.info = () => Promise.resolve({ variant: 'original' });
		marks.receive({ type: 'trackHidden', libraryId: '11', trackId: '84', hidden: true });
		player.play(
			[
				track('81', 60),
				track('82', 60),
				track('83', 60),
				track('84', 60),
				track('85', 60)
			] as never,
			0,
			album
		);
		await settle();
		player.next();
		await vi.waitFor(() => expect(player.current?.id).toBe('83'));
		player.next();
		await vi.waitFor(() => expect(player.current?.id).toBe('85'));
		expect(queueWorker.edits).toEqual([
			{ type: 'next' },
			{ type: 'next' },
			{ type: 'next' },
			{ type: 'next' }
		]);
	});

	describe('Previous', () => {
		it('restarts a track that is under way, and one with nothing played before it', async () => {
			await playing('84', '85');
			player.position = 10;
			player.previous();
			expect(player.position).toBe(0);
			player.previous();
			expect(queueWorker.edits, 'nothing is before the first').toEqual([]);
		});

		it('steps back, with a key for the copy it may make, near the start of a track', async () => {
			await playing('84', '85');
			player.next();
			await vi.waitFor(() => expect(player.current?.id).toBe('85'));
			player.position = 1;
			player.previous();

			expect(queueWorker.edits.at(-1)).toMatchObject({ type: 'previous', key: expect.any(String) });
			await vi.waitFor(() => expect(player.current?.id).toBe('84'));
		});
	});

	it('follows the queue when another device moves it, while this one plays', async () => {
		await playing('86', '87', '88');
		queueWorker.moveTo(2);
		await vi.waitFor(() => expect(player.current?.id).toBe('88'));
		expect(queueWorker.edits).toEqual([]);
	});

	it('jumps to an item of Up Next with a jump edit, and plays it', async () => {
		await playing('86', '87', '88');
		const [item] = [`${queueWorker.key}.2`];
		queueWorker.edits.length = 0;
		player.jump(item);

		expect(queueWorker.edits).toEqual([{ type: 'jump', item }]);
		await vi.waitFor(() => expect(player.current?.id).toBe('88'));
	});

	it('rewinds to a play of History with a rewind edit under a key of its own', async () => {
		await playing('86', '87', '88');
		queueWorker.edits.length = 0;
		player.rewind({ play: 4, item: `${queueWorker.key}.0` });

		expect(queueWorker.edits).toEqual([
			{
				type: 'rewind',
				play: { play: 4, item: `${queueWorker.key}.0` },
				key: expect.stringMatching(/^[0-9a-f-]{36}$/)
			}
		]);
	});

	it('takes playback over when it rewinds, though another device holds it', async () => {
		await playing('86', '87', '88');
		queueWorker.moveTo(2);
		await vi.waitFor(() => expect(player.current?.id).toBe('88'));
		// Another device takes playback, so this one only shows the queue.
		state({ itemId: own(), activeDeviceId: '1' });
		state({ itemId: own(), activeDeviceId: '3' });
		await settle();
		expect(player.playing).toBe(false);
		fake.sent.length = 0;

		player.rewind({ play: 0, item: `${queueWorker.key}.0` });
		await vi.waitFor(() => expect(player.current?.id).toBe('86'));
		expect(fake.sent.some((m) => m.type === 'progress' && m.report.start)).toBe(true);
	});

	it('loads the rewound item afresh even when it is another copy of the track playing', async () => {
		fake.info = () => Promise.resolve({ variant: 'original' });
		const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
		player.play([track('87', 60), track('87', 60), track('88', 60)] as never, 1, album);
		await settle();
		queueWorker.moves = 1;
		const before = play.mock.calls.length;

		player.rewind({ play: 0, item: `${queueWorker.key}.0` });
		await settle();
		expect(play.mock.calls.length).toBeGreaterThan(before);
	});

	it('steps back over a track that cannot play after a rewind, not forward', async () => {
		await playing('86', '87', '88');
		queueWorker.slots[1] = 'unavailable';
		queueWorker.moves = 2;
		queueWorker.moveTo(2);
		await vi.waitFor(() => expect(player.current?.id).toBe('88'));
		player.rewind({ play: 0, item: `${queueWorker.key}.1` });
		await vi.waitFor(() => expect(player.current?.id).toBe('86'));
	});

	it('moves on once the start is answered, if Next was pressed before', async () => {
		queueWorker.holdStart = true;
		player.play([track('61', 60), track('62', 60)] as never, 0, album);
		player.next();
		expect(queueWorker.edits).toEqual([]);
		queueWorker.release();
		await vi.waitFor(() => expect(player.current?.id).toBe('62'));
		expect(queueWorker.edits).toEqual([{ type: 'next' }]);
	});

	it('sends shuffle with a seed of its own, and repeat, as edits', () => {
		player.setShuffle(true);
		player.setRepeat('all');

		const [shuffle, repeat] = queueWorker.edits;
		expect(shuffle).toMatchObject({ type: 'shuffle', on: true });
		const { seed } = shuffle as { seed: number };
		expect(Number.isInteger(seed) && seed >= 0 && seed < 2 ** 32).toBe(true);
		expect(repeat).toEqual({ type: 'repeat', mode: 'all' });
	});

	it("records each play with the queue's context", async () => {
		const { audio } = await playing('89', '90');
		audio.dispatchEvent(new Event('playing'));
		await sender.idle();

		expect(fake.plays.at(-1)).toMatchObject({ trackId: '89', context: album, origin: 'context' });
	});

	describe('when tracks cannot play', () => {
		it('stops after one lap of a queue none of which can play, even under Repeat All', async () => {
			fake.info = () => Promise.reject(new Error('gone'));
			queueWorker.repeat = 'all';
			player.play([track('92', 60), track('93', 60)] as never, 0, album);
			await vi.waitFor(() => expect(player.finished).toBe(true));
			await settle();

			// Each track tried once, and the first again as the lap comes round.
			expect(queueWorker.edits).toEqual([{ type: 'next' }, { type: 'next' }]);
			expect(playback.error).toBe('None of the songs in the queue can play.');
		});

		it('tries every track before stopping, though it started in the middle, under Repeat All', async () => {
			fake.info = () => Promise.reject(new Error('gone'));
			queueWorker.repeat = 'all';
			player.play([track('92', 60), track('93', 60), track('94', 60)] as never, 1, album);
			await vi.waitFor(() => expect(player.finished).toBe(true));
			await settle();

			expect(queueWorker.edits).toHaveLength(3);
		});

		it('stops after one lap when the audio itself fails, under Repeat All', async () => {
			fake.info = () => Promise.resolve({ variant: 'original' });
			const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
			queueWorker.repeat = 'all';
			player.play([track('92', 60), track('93', 60)] as never, 0, album);
			await settle();
			const audio = play.mock.contexts[0] as HTMLAudioElement;
			// As if it were playing, which the mocked `play` leaves it not.
			Object.defineProperty(audio, 'paused', { value: false, configurable: true });
			for (let i = 0; i < 6 && !player.finished; i++) {
				audio.dispatchEvent(new Event('error'));
				await settle();
			}

			// The element is the player's for good: it is left as it was.
			delete (audio as { paused?: boolean }).paused;
			expect(player.finished).toBe(true);
			expect(queueWorker.edits.length).toBeLessThanOrEqual(2);
		});

		it('moves on in the new queue when the track fails before the start is answered', async () => {
			queueWorker.holdStart = true;
			fake.info = () => Promise.reject(new Error('gone'));
			player.play([track('92', 60), track('93', 60)] as never, 0, album);
			await settle();
			expect(queueWorker.edits).toEqual([]);
			queueWorker.release();

			await vi.waitFor(() => expect(queueWorker.edits).toEqual([{ type: 'next' }]));
		});

		it('does not ask again for a track once it is paused', async () => {
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
			try {
				let asked = 0;
				fake.info = () => {
					asked++;
					return Promise.reject(new TypeError('Failed to fetch'));
				};
				player.play([track('94', 60)] as never, 0, album);
				await vi.advanceTimersByTimeAsync(100);
				player.pause();
				const before = asked;
				await vi.advanceTimersByTimeAsync(10_000);

				expect(asked).toBe(before);
			} finally {
				vi.useRealTimers();
			}
		});

		it('waits and asks again when the server cannot be reached, and never skips', async () => {
			vi.useFakeTimers({ toFake: ['setTimeout'] });
			try {
				let asked = 0;
				fake.info = () => {
					asked++;
					return Promise.reject(new TypeError('Failed to fetch'));
				};
				player.play([track('94', 60), track('95', 60)] as never, 0, album);
				await vi.advanceTimersByTimeAsync(10_000);

				expect(asked).toBeGreaterThan(1);
				expect(queueWorker.edits).toEqual([]);
				expect(player.current?.id).toBe('94');
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe('taking over', () => {
		/** A queue of three here, `at` playing, which the other device reports it plays. */
		async function queued(slot: string) {
			queueWorker.key = 'K';
			queueWorker.slots = ['91', slot, '93'];
			queueWorker.moveTo(1);
			await settle();
		}

		it('plays the queue’s own current item, without starting a queue', async () => {
			await queued('92');
			state({ itemId: 'K.1' });
			transfer(true);

			expect(await result()).toMatchObject({ status: 'applied' });
			expect(queueWorker.starts).toEqual([]);
			expect(tookOver()[0].report).toMatchObject({ itemId: 'K.1' });
		});

		it('fails, and starts no queue, while the item’s row is still being learned', async () => {
			await queued('unknown');
			state({ itemId: 'K.1' });
			transfer(true);

			expect(await result()).toMatchObject({ status: 'failed' });
			expect(queueWorker.starts).toEqual([]);
		});

		it('fails, and starts no queue, for a place that is not an item of a queue', async () => {
			await queued('92');
			state({ itemId: '0' });
			transfer(true);

			expect(await result()).toMatchObject({ status: 'failed' });
			expect(queueWorker.starts).toEqual([]);
		});

		it('fails, and starts no queue, before the queue is here at all', async () => {
			queueWorker.key = 'L';
			queueWorker.slots = ['91'];
			queueWorker.moveTo(0);
			await settle();
			state({ itemId: 'K.1' });
			transfer(true);

			expect(await result()).toMatchObject({ status: 'failed' });
			expect(queueWorker.starts).toEqual([]);
		});
	});

	it('plays the first track again when the last ends under Repeat All', async () => {
		const { audio } = await playing('96', '97');
		player.setRepeat('all');
		player.next();
		await vi.waitFor(() => expect(player.current?.id).toBe('97'));
		audio.dispatchEvent(new Event('ended'));

		await vi.waitFor(() => expect(player.current?.id).toBe('96'));
		expect(queueWorker.edits.map((e) => e.type)).toEqual(['repeat', 'next', 'next']);
	});

	it('moves on once, not twice, when the track ends while the next row is being learned', async () => {
		fake.info = () => Promise.resolve({ variant: 'original' });
		const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
		player.play([track('71', 60), track('72', 60)] as never, 1, album, { recipe, total: 4 });
		await settle();
		player.next();
		await settle();
		(play.mock.contexts[0] as HTMLAudioElement).dispatchEvent(new Event('ended'));
		await settle();

		expect(queueWorker.edits).toEqual([{ type: 'next' }]);
	});

	it('keeps the track clicked while the queue it replaces is heard, until the start is answered', async () => {
		queueWorker.key = 'old';
		queueWorker.slots = ['881', '882'];
		queueWorker.holdStart = true;
		player.play([track('61', 60), track('62', 60)] as never, 0, album);
		queueWorker.moveTo(0);
		await settle();

		expect(player.current?.id).toBe('61');
	});

	it('goes on with the same track when the server’s queue made it another item', async () => {
		let asked = 0;
		fake.info = () => {
			asked++;
			return Promise.resolve({ variant: 'original' });
		};
		player.play([track('61', 60), track('62', 60)] as never, 0, album, { recipe, total: 3 });
		await settle();
		queueWorker.slots = ['60', '61', '62'];
		queueWorker.moveTo(1);
		await settle();

		expect(asked).toBe(1);
		expect(fake.sent.at(-1)!.report.itemId).toBe(`${queueWorker.key}.1`);
	});

	it('keeps playing when the queue could not be kept in the database, which is a notice and not a refused start', async () => {
		player.play([track('61', 60), track('62', 60)] as never, 0, album);
		await settle();
		expect(player.playing).toBe(true);
		const before = playback.error;
		queueWorker.onmessage?.({
			data: { type: 'notice', message: 'This browser couldn’t keep your queue for later.' }
		} as MessageEvent<FromWorker>);
		await settle();

		expect(player.playing).toBe(true);
		expect(playback.error).toBe(before);
	});

	it('pauses on the track chosen, and says so, when the server refuses the start', async () => {
		queueWorker.refuseStart = true;
		player.play([track('61', 60), track('62', 60)] as never, 0, album);
		await settle();

		expect(player.playing).toBe(false);
		expect(player.current?.id).toBe('61');
		expect(playback.error).toBe('The server refused this start.');
	});
});

describe('player with downloads', () => {
	const album = { type: 'album', id: '9' } as const;
	/** The player's reads of a copy, and the service worker's answer to the next. */
	let probes: { url: string; range: string | null }[];
	let answer: () => Promise<Response>;
	let fetches: ReturnType<typeof vi.spyOn>;
	/** The service worker's refusal of a copy, for `reason`. */
	const refusal = (reason: string) =>
		Promise.resolve(new Response(null, { status: 404, headers: { [REASON_HEADER]: reason } }));
	/** The service worker's two bytes of a copy it can read. */
	const healthy = () => Promise.resolve(new Response(new Uint8Array(2), { status: 206 }));

	beforeEach(() => {
		controller(true);
		claim('7');
		fake.local.mockResolvedValue({ etag: '"e1"' });
		fake.info = () => Promise.resolve({ variant: 'original' });
		probes = [];
		answer = () => refusal('no-file');
		const real = globalThis.fetch;
		fetches = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
			if (!String(input).includes('/local/')) return real(input, init);
			probes.push({ url: String(input), range: new Headers(init?.headers).get('range') });
			return answer();
		});
	});

	afterEach(async () => {
		// The player outlives the test: a move still on its way lands here, not in the next test.
		player.pause();
		await vi.waitFor(() => expect(player.item).toBe(queueWorker.current));
		await settle();
		fetches.mockRestore();
	});

	/** Starts a queue of `ids` here, playing the first; its audio element is the player's. */
	async function start(...ids: string[]) {
		const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
		// The spy is the prototype's own and keeps earlier tests' calls: the wait is for this start's.
		play.mockClear();
		player.play(ids.map((id) => track(id, 60)) as never, 0, album);
		await vi.waitFor(() => expect(play).toHaveBeenCalled());
		await settle();
		return { play, audio: play.mock.contexts[0] as HTMLAudioElement };
	}

	/** The audio fails as media while it plays, as a copy that will not play does. */
	async function breaks(audio: HTMLAudioElement) {
		Object.defineProperty(audio, 'paused', { value: false, configurable: true });
		audio.dispatchEvent(new Event('error'));
		delete (audio as { paused?: boolean }).paused;
		await settle();
	}

	/** Whether the audio is track 81's stream. */
	const streams = (audio: HTMLAudioElement) => audio.src.includes('/tracks/81/audio?');
	/**
	 * Waits for the audio to be track 81's stream: a refused copy is probed and read first, which
	 * takes longer than a settle on a busy machine.
	 */
	const streamsSoon = (audio: HTMLAudioElement, message?: string) =>
		vi.waitFor(() => expect(streams(audio), message).toBe(true));

	it('streams a track the device holds no copy of', async () => {
		fake.local.mockResolvedValue(null);
		const { audio } = await start('81', '82');

		await streamsSoon(audio);
	});

	it('plays a copy the device holds from the device, with no playback request', async () => {
		const info = vi.fn(() => Promise.resolve({ variant: 'original' }));
		fake.info = info;
		const { audio } = await start('81');

		expect(fake.local).toHaveBeenCalledWith('11', '81');
		expect(new URL(audio.src).pathname).toBe('/local/11/81');
		expect(info).not.toHaveBeenCalled();
	});

	it('streams on a page no service worker controls, and repairs nothing', async () => {
		controller(false);
		const { audio } = await start('81');

		await streamsSoon(audio);
		await breaks(audio);
		expect(probes).toEqual([]);
		expect(fake.repair).not.toHaveBeenCalled();
	});

	it('repairs nothing for a failure seen once the controller is gone, and streams', async () => {
		const { audio } = await start('81');
		controller(false);
		await breaks(audio);

		expect(probes).toEqual([]);
		expect(fake.repair).not.toHaveBeenCalled();
		await streamsSoon(audio);
	});

	it('repairs a missing or short file, and streams from where it got to', async () => {
		for (const reason of ['no-file', 'short']) {
			fake.repair.mockClear();
			answer = () => refusal(reason);
			const { audio, play } = await start('81');
			audio.dispatchEvent(new Event('playing'));
			player.seek(20);
			play.mockClear();
			await breaks(audio);

			expect(probes.at(-1)).toEqual({ url: '/local/11/81', range: 'bytes=0-1' });
			expect(fake.repair).toHaveBeenCalledExactlyOnceWith('11', '81', '"e1"', false);
			await streamsSoon(audio, reason);
			expect(audio.currentTime).toBe(20);
			expect(play, 'plays on').toHaveBeenCalledOnce();
		}
	});

	it('repairs a missing file offline, and passes the track over', async () => {
		const { audio } = await start('81', '82');
		connectivity.setWorkOffline(true);
		await breaks(audio);

		expect(fake.repair).toHaveBeenCalledExactlyOnceWith('11', '81', '"e1"', false);
		expect(queueWorker.edits).toEqual([{ type: 'next' }]);
	});

	it('passes over a track whose key is missing offline, deleting nothing', async () => {
		answer = () => refusal('no-key');
		const { audio } = await start('81', '82');
		connectivity.setWorkOffline(true);
		await breaks(audio);

		expect(fake.loadKey).not.toHaveBeenCalled();
		expect(fake.repair).not.toHaveBeenCalled();
		expect(queueWorker.edits).toEqual([{ type: 'next' }]);
	});

	describe('what it tells the downloads of its stream', () => {
		beforeEach(async () => {
			player.pause();
			await settle();
			fake.streams.length = 0;
		});

		it('waits while a stream loads or buffers, plays while it plays, and is none once paused', async () => {
			fake.local.mockResolvedValue(null);
			const { audio } = await start('81');
			await streamsSoon(audio);
			expect(fake.streams).toEqual(['waiting']);
			audio.dispatchEvent(new Event('playing'));
			await settle();
			audio.dispatchEvent(new Event('waiting'));
			await settle();
			audio.dispatchEvent(new Event('playing'));
			await settle();
			player.pause();
			await settle();

			expect(fake.streams).toEqual(['waiting', 'playing', 'waiting', 'playing', 'none']);
		});

		it('says nothing while the device’s copy loads, buffers or plays', async () => {
			answer = healthy;
			const { audio } = await start('81');
			expect(new URL(audio.src).pathname).toBe('/local/11/81');
			audio.dispatchEvent(new Event('waiting'));
			await settle();
			audio.dispatchEvent(new Event('playing'));
			await settle();

			expect(fake.streams).toEqual([]);
		});
	});

	it('fetches a missing key online and tries the copy once more, then streams', async () => {
		answer = () => refusal('no-key');
		const { audio, play } = await start('81');
		audio.dispatchEvent(new Event('playing'));
		play.mockClear();
		await breaks(audio);

		expect(fake.loadKey).toHaveBeenCalledExactlyOnceWith('7', expect.any(Function));
		expect(new URL(audio.src).pathname).toBe('/local/11/81');
		expect(play, 'tried once more').toHaveBeenCalledOnce();

		// Still no key: it is not fetched again.
		await breaks(audio);
		expect(fake.loadKey).toHaveBeenCalledOnce();
		expect(probes).toHaveLength(2);
		await streamsSoon(audio);
		expect(fake.repair).not.toHaveBeenCalled();
	});

	it('streams when the key cannot be fetched', async () => {
		answer = () => refusal('no-key');
		fake.loadKey.mockRejectedValue(new TypeError('Failed to fetch'));
		const { audio } = await start('81');
		await breaks(audio);

		await streamsSoon(audio);
		expect(fake.repair).not.toHaveBeenCalled();
	});

	it('refuses a key the server answers for another account, and streams', async () => {
		answer = () => refusal('no-key');
		let fetched: Promise<unknown> | undefined;
		fake.loadKey.mockImplementation((_, fetchKey) => (fetched = fetchKey()));
		const before = fetches.getMockImplementation()!;
		fetches.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) =>
			String(input).endsWith('/me/download-key')
				? Response.json({ key: 'AAAA' }, { headers: { 'x-jewelcase-user': '8' } })
				: before(input, init)
		);
		const { audio } = await start('81');
		await breaks(audio);

		await expect(fetched).rejects.toThrow('another account');
		await streamsSoon(audio);
	});

	it('repairs nothing for a refusal that is not the file’s, and streams or passes over', async () => {
		for (const reason of ['no-account', 'no-library', 'wrong-key']) {
			answer = () => refusal(reason);
			connectivity.setWorkOffline(false);
			let { audio } = await start('81', '82');
			await breaks(audio);
			await streamsSoon(audio, reason);

			queueWorker.edits.length = 0;
			({ audio } = await start('81', '82'));
			connectivity.setWorkOffline(true);
			await breaks(audio);
			await vi.waitFor(() => expect(queueWorker.edits, reason).toEqual([{ type: 'next' }]));
		}
		expect(fake.repair).not.toHaveBeenCalled();
		expect(fake.loadKey).not.toHaveBeenCalled();
	});

	it('repairs a healthy copy that would not play, of the ETag it played, and streams', async () => {
		answer = healthy;
		fake.repair.mockResolvedValueOnce('repaired').mockResolvedValueOnce('unplayable');
		let { audio } = await start('81');
		// The row is queued again meanwhile: what is repaired is still the copy that failed.
		fake.local.mockResolvedValue({ etag: '"e2"' });
		await breaks(audio);
		expect(fake.repair).toHaveBeenLastCalledWith('11', '81', '"e1"', true);
		await streamsSoon(audio);

		// Downloaded again with the same ETag, it fails the same way: the owner marks it unplayable.
		fake.local.mockResolvedValue({ etag: '"e1"' });
		({ audio } = await start('81'));
		await breaks(audio);
		expect(fake.repair).toHaveBeenLastCalledWith('11', '81', '"e1"', true);
		expect(fake.repair).toHaveBeenCalledTimes(2);
		await streamsSoon(audio);
	});

	it('streams once more where the owner says the row was queued again meanwhile', async () => {
		answer = healthy;
		fake.repair.mockResolvedValue('stale');
		const { audio } = await start('81');
		await breaks(audio);

		expect(fake.repair).toHaveBeenCalledExactlyOnceWith('11', '81', '"e1"', true);
		await streamsSoon(audio);
	});

	it('passes over a healthy copy that would not play offline, deleting nothing', async () => {
		answer = healthy;
		const { audio } = await start('81', '82');
		connectivity.setWorkOffline(true);
		await breaks(audio);

		expect(fake.repair).not.toHaveBeenCalled();
		expect(queueWorker.edits).toEqual([{ type: 'next' }]);
	});

	it('keeps the copy of a track the server lost that would not play, as nothing could replace it', async () => {
		answer = healthy;
		fake.tracks.set('771', Promise.resolve(track('771', 60, 'missing')));
		const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
		player.play(
			[track('771', 60, 'missing'), track('772', 60)] as never,
			0,
			album,
			undefined,
			true
		);
		await vi.waitFor(() => expect(play).toHaveBeenCalled());
		await settle();
		const audio = play.mock.contexts[0] as HTMLAudioElement;
		expect(new URL(audio.src).pathname).toBe('/local/11/771');
		await breaks(audio);
		await vi.waitFor(() => expect(audio.src).toContain('/tracks/771/audio'));

		expect(fake.repair).not.toHaveBeenCalled();
	});

	it('repairs nothing and streams where the service worker cannot read the copy', async () => {
		answer = () => Promise.reject(new TypeError('Failed to fetch'));
		const { audio } = await start('81');
		await breaks(audio);

		expect(fake.repair).not.toHaveBeenCalled();
		await streamsSoon(audio);
	});

	it('handles a copy that fails as it starts once, though the browser says so twice', async () => {
		const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (
			this: HTMLMediaElement
		) {
			return this.src.includes('/local/')
				? Promise.reject(new DOMException('', 'NotSupportedError'))
				: Promise.resolve();
		});
		player.play([track('81', 60)] as never, 0, album);
		await settle();
		await breaks(play.mock.contexts[0] as HTMLAudioElement);
		play.mockRestore();

		expect(probes).toHaveLength(1);
		expect(fake.repair).toHaveBeenCalledOnce();
	});

	it('plays nothing of a copy answered for after another track started', async () => {
		let reply: (copy: { etag: string }) => void = () => {};
		fake.local.mockReturnValueOnce(new Promise((resolve) => (reply = resolve)));
		// Not `start`: nothing plays until the copy is answered for.
		const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
		player.play([track('81', 60), track('82', 60)] as never, 0, album);
		await settle();
		player.next();
		await settle();
		reply({ etag: '"e1"' });
		await settle();

		expect(new URL((play.mock.contexts[0] as HTMLAudioElement).src).pathname).toBe('/local/11/82');
	});

	it('changes nothing when the answer comes after another track started', async () => {
		let reply: (response: Response) => void = () => {};
		answer = () => new Promise((resolve) => (reply = resolve));
		const { audio } = await start('81', '82');
		await breaks(audio);
		player.next();
		await settle();
		void reply(await refusal('no-file'));
		await settle();

		expect(fake.repair).not.toHaveBeenCalled();
		expect(new URL(audio.src).pathname).toBe('/local/11/82');
	});

	it('passes over offline a track the device holds no copy of, and stops after one lap', async () => {
		fake.local.mockResolvedValue(null);
		const info = vi.fn(() => Promise.reject(new TypeError('Work offline is on')));
		fake.info = info;
		connectivity.setWorkOffline(true);
		queueWorker.repeat = 'all';
		player.play([track('81', 60), track('82', 60)] as never, 0, album);
		await vi.waitFor(() => expect(player.finished).toBe(true));
		await settle();

		expect(info).not.toHaveBeenCalled();
		expect(queueWorker.edits).toEqual([{ type: 'next' }, { type: 'next' }]);
		expect(playback.error).toBe('None of the songs in the queue can play.');
	});

	/** The server's stream as a server gone away fails it: lost, as `api/client.ts` records it, then a network failure. */
	const gone = vi.fn(() => {
		connectivity.lose();
		return Promise.reject(new TypeError('Failed to fetch'));
	});

	/** Plays the queue of `ids` with fake timers; the device holds a copy of `held` only. */
	async function outage(ids: string[], held: string[]) {
		gone.mockClear();
		fake.local.mockImplementation(async (_, id) => (held.includes(id) ? { etag: '"e1"' } : null));
		fake.info = gone;
		const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
		player.play(ids.map((id) => track(id, 60)) as never, 0, album);
		await vi.advanceTimersByTimeAsync(100);
		return play.mock.contexts as HTMLAudioElement[];
	}

	it('retries a track with no copy while the server is unreachable, holding its place, on a device holding no download, and plays it once the server is back', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout'] });
		try {
			const audios = await outage(['81', '82'], ['82']);
			await vi.advanceTimersByTimeAsync(10_000);

			expect(gone.mock.calls.length).toBeGreaterThan(3);
			expect(queueWorker.edits).toEqual([]);
			expect(player.item).toBe(queueWorker.current);
			expect(player.current?.id).toBe('81');
			expect(connectivity.canStream).toBe(true);

			fake.info = () => Promise.resolve({ variant: 'original' });
			connectivity.reach();
			await vi.advanceTimersByTimeAsync(3_000);
			expect(queueWorker.edits).toEqual([]);
			expect(streams(audios.at(-1)!)).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	describe('on a device holding a download, while the server is unreachable', () => {
		beforeEach(() => {
			fake.progress = { done: 1, holdsFile: true };
			vi.useFakeTimers({ toFake: ['setTimeout'] });
		});
		afterEach(() => vi.useRealTimers());

		it('passes over the tracks with no copy once three tries have found no server, and plays the held ones in order with no message', async () => {
			playback.error = null;
			const audios = await outage(['81', '82', '83', '84'], ['82', '84']);
			await vi.advanceTimersByTimeAsync(3_000);
			expect(gone).toHaveBeenCalledTimes(2);
			expect(queueWorker.edits, 'one or two failed tries skip nothing').toEqual([]);
			expect(connectivity.canStream).toBe(true);

			await vi.advanceTimersByTimeAsync(3_000);
			expect(gone).toHaveBeenCalledTimes(3);
			expect(connectivity.canStream).toBe(false);
			expect(queueWorker.edits).toEqual([{ type: 'next' }]);
			expect(player.current?.id).toBe('82');
			const audio = audios.at(-1)!;
			expect(new URL(audio.src).pathname).toBe('/local/11/82');

			// The next track with no copy is passed over at once, asking nothing.
			audio.dispatchEvent(new Event('playing'));
			audio.dispatchEvent(new Event('ended'));
			await vi.advanceTimersByTimeAsync(100);
			expect(gone).toHaveBeenCalledTimes(3);
			expect(queueWorker.edits).toEqual([{ type: 'next' }, { type: 'next' }, { type: 'next' }]);
			expect(player.current?.id).toBe('84');
			expect(new URL(audio.src).pathname).toBe('/local/11/84');
			expect(playback.error).toBeNull();
		});

		it('counts the tries again from an answer between them', async () => {
			await outage(['81', '82'], ['82']);
			await vi.advanceTimersByTimeAsync(3_000);
			expect(gone).toHaveBeenCalledTimes(2);
			// A late answer of another request, as the server's back for a moment.
			connectivity.reach();
			await vi.advanceTimersByTimeAsync(6_000);
			expect(gone).toHaveBeenCalledTimes(4);
			expect(queueWorker.edits).toEqual([]);

			await vi.advanceTimersByTimeAsync(3_000);
			expect(gone).toHaveBeenCalledTimes(5);
			expect(queueWorker.edits).toEqual([{ type: 'next' }]);
		});

		it('once the server answers again, streams the tracks with no copy, replaying and skipping nothing', async () => {
			const audios = await outage(['81', '82', '83'], ['82']);
			await vi.advanceTimersByTimeAsync(6_000);
			const audio = audios.at(-1)!;
			expect(new URL(audio.src).pathname).toBe('/local/11/82');
			audio.dispatchEvent(new Event('playing'));

			fake.info = () => Promise.resolve({ variant: 'original' });
			connectivity.reach();
			await vi.advanceTimersByTimeAsync(3_000);
			expect(connectivity.canStream).toBe(true);
			expect(queueWorker.edits).toEqual([{ type: 'next' }]);
			expect(new URL(audio.src).pathname).toBe('/local/11/82');

			audio.dispatchEvent(new Event('ended'));
			await vi.advanceTimersByTimeAsync(100);
			expect(queueWorker.edits).toEqual([{ type: 'next' }, { type: 'next' }]);
			expect(player.current?.id).toBe('83');
			expect(audio.src).toContain('/tracks/83/audio?');
		});

		it('counts no try whose failure the server answered while online', async () => {
			gone.mockClear();
			fake.local.mockImplementation(async (_, id) => (id === '82' ? { etag: '"e1"' } : null));
			fake.info = () => Promise.reject(new ApiError(503, undefined, 'busy'));
			vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
			player.play([track('81', 60), track('82', 60)] as never, 0, album);
			await vi.advanceTimersByTimeAsync(10_000);

			expect(queueWorker.edits).toEqual([]);
			expect(player.current?.id).toBe('81');
		});
	});

	/** The audio's stream fails while it plays, with the media error `code`. */
	async function breaksOff(audio: HTMLAudioElement, code: number) {
		Object.defineProperty(audio, 'error', { value: { code }, configurable: true });
		await breaks(audio);
		delete (audio as { error?: unknown }).error;
	}

	/** Starts a queue of 81 and 82 here, streaming 81: the device holds a copy of 82 only. */
	async function streaming() {
		fake.local.mockImplementation(async (_, id) => (id === '82' ? { etag: '"e1"' } : null));
		const started = await start('81', '82');
		expect(streams(started.audio)).toBe(true);
		return started;
	}

	it('passes over at once a stream that fails as a file it cannot decode', async () => {
		const { audio } = await streaming();
		await breaksOff(audio, MediaError.MEDIA_ERR_DECODE);

		expect(queueWorker.edits).toEqual([{ type: 'next' }]);
	});

	it('passes over at once a stream that breaks off while the browser has no network', async () => {
		const { audio } = await streaming();
		const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
		try {
			await breaksOff(audio, MediaError.MEDIA_ERR_NETWORK);
		} finally {
			onLine.mockRestore();
		}

		expect(queueWorker.edits).toEqual([{ type: 'next' }]);
	});

	it('passes over at once a stream that breaks off once its tries have found no server', async () => {
		fake.progress = { done: 1, holdsFile: true };
		const { audio } = await streaming();
		connectivity.lose();
		for (let i = 0; i < 3; i++) connectivity.miss();
		expect(connectivity.canStream).toBe(false);
		await breaksOff(audio, MediaError.MEDIA_ERR_NETWORK);

		expect(queueWorker.edits).toEqual([{ type: 'next' }]);
	});

	it('loads a stream that broke off afresh when paused and played again while it waits', async () => {
		const info = vi.fn(() => Promise.resolve({ variant: 'original' }));
		fake.info = info;
		const { audio } = await streaming();
		await breaksOff(audio, MediaError.MEDIA_ERR_NETWORK);
		expect(queueWorker.edits, 'not skipped at once').toEqual([]);
		info.mockClear();

		player.pause();
		await player.resume();
		await settle();

		expect(info).toHaveBeenCalledTimes(1);
		expect(queueWorker.edits).toEqual([]);
	});

	describe.each([
		['holding a download', { done: 1, holdsFile: true }],
		['holding no download', null]
	])('a track streaming when the server goes, on a device %s', (_, progress) => {
		it('is tried again as one about to start is', async () => {
			fake.progress = progress;
			vi.useFakeTimers({ toFake: ['setTimeout'] });
			try {
				fake.local.mockImplementation(async (_, id) => (id === '82' ? { etag: '"e1"' } : null));
				fake.info = () => Promise.resolve({ variant: 'original' });
				const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
				player.play([track('81', 60), track('82', 60)] as never, 0, album);
				await vi.advanceTimersByTimeAsync(100);
				const audio = play.mock.contexts[0] as HTMLAudioElement;
				await streamsSoon(audio);
				audio.dispatchEvent(new Event('playing'));
				player.seek(25);

				// The stream breaks off as the server goes.
				gone.mockClear();
				fake.info = gone;
				Object.defineProperty(audio, 'paused', { value: false, configurable: true });
				Object.defineProperty(audio, 'error', {
					value: { code: MediaError.MEDIA_ERR_NETWORK },
					configurable: true
				});
				audio.dispatchEvent(new Event('error'));
				delete (audio as { paused?: boolean }).paused;
				delete (audio as { error?: unknown }).error;
				await vi.advanceTimersByTimeAsync(100);
				expect(queueWorker.edits, 'not skipped at once').toEqual([]);

				await vi.advanceTimersByTimeAsync(3_000);
				expect(gone).toHaveBeenCalledTimes(1);
				expect(player.position, 'tried again from where it got to').toBe(25);

				await vi.advanceTimersByTimeAsync(6_000);
				if (progress) {
					expect(gone).toHaveBeenCalledTimes(3);
					expect(queueWorker.edits).toEqual([{ type: 'next' }]);
					expect(new URL(audio.src).pathname).toBe('/local/11/82');
				} else {
					expect(gone.mock.calls.length).toBeGreaterThan(1);
					expect(queueWorker.edits).toEqual([]);
					expect(player.current?.id).toBe('81');

					fake.info = () => Promise.resolve({ variant: 'original' });
					connectivity.reach();
					await vi.advanceTimersByTimeAsync(3_000);
					await streamsSoon(audio);
					expect(player.position, 'goes on from where it got to').toBe(25);
				}
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe.each([
		['holding only a file kept for grace, none wanted', { done: 0, holdsFile: true }, true],
		['holding no complete file', { done: 0, holdsFile: false }, false],
		['not yet told what it holds', null, false],
		['with progress that does not say', { done: 2 }, false]
	])('on a device %s', (_, progress, counts) => {
		it(`${counts ? 'counts' : 'does not count'} the failed tries of a stream`, async () => {
			fake.progress = progress;
			vi.useFakeTimers({ toFake: ['setTimeout'] });
			try {
				await outage(['81', '82'], ['82']);
				await vi.advanceTimersByTimeAsync(6_000);
				if (counts) {
					expect(connectivity.canStream).toBe(false);
					expect(queueWorker.edits).toEqual([{ type: 'next' }]);
					expect(player.current?.id).toBe('82');
				} else {
					expect(connectivity.canStream).toBe(true);
					expect(queueWorker.edits).toEqual([]);
					expect(player.current?.id).toBe('81');
				}
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe('the waveform', () => {
		it('is not asked of the server for a track passed over once its tries found no server', async () => {
			fake.progress = { done: 1, holdsFile: true };
			fake.local.mockImplementation(async (_, id) => (id === '84' ? { etag: '"e1"' } : null));
			vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
			connectivity.lose();
			for (let i = 0; i < 3; i++) connectivity.miss();
			expect(connectivity.canStream).toBe(false);
			player.play(['81', '82', '83', '84'].map((id) => track(id, 60)) as never, 0, album);
			await vi.waitFor(() => expect(player.current?.id).toBe('84'));
			await settle();

			expect(fake.waveform.mock.calls).toEqual([['11', '84']]);
		});

		it('is asked once for a track that plays from the device and once for one that streams', async () => {
			fake.local.mockImplementation(async (_, id) => (id === '82' ? { etag: '"e1"' } : null));
			fake.info = () => Promise.resolve({ variant: 'original' });
			vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
			player.play([track('81', 60), track('82', 60)] as never, 0, album);
			await vi.waitFor(() => expect(fake.waveform).toHaveBeenCalledTimes(1));
			await settle();
			expect(fake.waveform.mock.calls).toEqual([['11', '81']]);

			fake.waveform.mockClear();
			player.next();
			await vi.waitFor(() => expect(fake.waveform).toHaveBeenCalledTimes(1));
			await settle();
			expect(fake.waveform.mock.calls).toEqual([['11', '82']]);
		});

		it('of an earlier track that arrives late is dropped', async () => {
			let late: (w: null) => void = () => {};
			fake.waveform.mockImplementationOnce(() => new Promise((resolve) => (late = resolve)));
			fake.info = () => Promise.resolve({ variant: 'original' });
			vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
			player.play([track('81', 60), track('82', 60)] as never, 0, album);
			await vi.waitFor(() => expect(fake.waveform).toHaveBeenCalledTimes(1));
			player.next();
			await vi.waitFor(() => expect(fake.waveform).toHaveBeenCalledTimes(2));
			late(null);
			await settle();
			expect(player.waveform).toBeNull();
		});
	});

	it('starts on a track the server lost where the caller says the device holds it', async () => {
		fake.tracks.set('771', Promise.resolve(track('771', 60, 'missing')));
		connectivity.setWorkOffline(true);
		const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
		player.play(
			[track('771', 60, 'missing'), track('772', 60)] as never,
			0,
			album,
			undefined,
			true
		);
		await vi.waitFor(() => expect(play).toHaveBeenCalled());
		await settle();

		expect(new URL((play.mock.contexts[0] as HTMLAudioElement).src).pathname).toBe('/local/11/771');
		expect(queueWorker.edits).toEqual([]);
	});

	it('starts on a first track the server lost from the copy the device holds, though the caller does not say', async () => {
		fake.tracks.set('773', Promise.resolve(track('773', 60, 'missing')));
		const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
		player.play([track('773', 60, 'missing'), track('774', 60)] as never, 0, album);
		await vi.waitFor(() => expect(play).toHaveBeenCalled());
		await settle();

		expect(player.current?.id).toBe('773');
		expect(new URL((play.mock.contexts[0] as HTMLAudioElement).src).pathname).toBe('/local/11/773');
	});

	it('starts after a first track the server lost that the device holds none of', async () => {
		fake.local.mockImplementation((_: string, id: string) =>
			Promise.resolve(id === '775' ? null : { etag: '"e1"' })
		);
		const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
		play.mockClear();
		player.play([track('775', 60, 'missing'), track('776', 60)] as never, 0, album);
		await vi.waitFor(() => expect(play).toHaveBeenCalled());

		expect(player.current?.id).toBe('776');
		expect(fake.local).toHaveBeenCalledWith('11', '775');
	});

	describe('while no owner of the catalog serves yet', () => {
		let serve: () => void;
		beforeEach(() => {
			let serving = false;
			fake.waitForDevice.mockReturnValue(
				new Promise((resolve) => (serve = () => resolve((serving = true))))
			);
			// Online, the device is asked only once an owner serves; before, it says it holds nothing.
			fake.local.mockImplementation(async () => (serving ? { etag: '"e1"' } : null));
		});

		it('starts on a first track the server lost from the copy the device holds, once one serves', async () => {
			fake.tracks.set('786', Promise.resolve(track('786', 60, 'missing')));
			const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
			play.mockClear();
			player.play([track('786', 60, 'missing'), track('787', 60)] as never, 0, album);
			await settle();
			expect(play).not.toHaveBeenCalled();

			serve();
			await vi.waitFor(() => expect(play).toHaveBeenCalled());
			expect(player.current?.id).toBe('786');
			expect(new URL((play.mock.contexts[0] as HTMLAudioElement).src).pathname).toBe(
				'/local/11/786'
			);
		});

		it('streams a track the server has without waiting, and plays on to a lost one’s copy once one serves', async () => {
			fake.tracks.set('82', Promise.resolve(track('82', 60, 'missing')));
			fake.info = () => Promise.resolve({ variant: 'original' });
			const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
			play.mockClear();
			player.play([track('81', 60), track('82', 60, 'missing')] as never, 0, album);
			await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(1));
			expect(new URL((play.mock.contexts[0] as HTMLAudioElement).src).pathname).not.toMatch(
				/^\/local\//
			);
			expect(fake.waitForDevice).not.toHaveBeenCalled();

			player.next();
			await settle();
			expect(player.current?.id).toBe('81');
			serve();
			await vi.waitFor(() => expect(player.current?.id).toBe('82'));
			await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(2));
			expect(new URL((play.mock.contexts[1] as HTMLAudioElement).src).pathname).toBe(
				'/local/11/82'
			);
			expect(queueWorker.edits).toEqual([{ type: 'next' }]);
		});
	});

	it('starts a first track the server has at once, without waiting for the device', () => {
		vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
		player.play([track('779', 60), track('780', 60)] as never, 0, album);
		expect(player.current?.id).toBe('779');
	});

	it('plays on to a track the server lost from the copy the device holds, and passes one it holds none of over', async () => {
		fake.tracks.set('782', Promise.resolve(track('782', 60, 'missing')));
		fake.tracks.set('783', Promise.resolve(track('783', 60, 'missing')));
		fake.local.mockImplementation((_: string, id: string) =>
			Promise.resolve(['783', '784'].includes(id) ? null : { etag: '"e1"' })
		);
		const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
		player.play(
			[
				track('781', 60),
				track('782', 60, 'missing'),
				track('783', 60, 'missing'),
				track('784', 60)
			] as never,
			0,
			album
		);
		await vi.waitFor(() => expect(play).toHaveBeenCalled());
		await settle();
		const audio = play.mock.contexts[0] as HTMLAudioElement;
		player.next();
		await vi.waitFor(() => expect(new URL(audio.src).pathname).toBe('/local/11/782'));
		expect(queueWorker.edits).toEqual([{ type: 'next' }]);

		connectivity.setWorkOffline(true);
		player.next();
		await vi.waitFor(() => expect(player.finished).toBe(true));
		expect(queueWorker.edits).toEqual([{ type: 'next' }, { type: 'next' }, { type: 'next' }]);
	});

	it('asks for the next track’s copy as it fetches it ahead', async () => {
		const { audio } = await start('81', '82');
		await vi.waitFor(() => expect(fake.local).toHaveBeenLastCalledWith('11', '82'));
		// Any question asked from here on is never answered.
		fake.local.mockReturnValue(new Promise(() => {}));
		player.next();

		await vi.waitFor(() => expect(new URL(audio.src).pathname).toBe('/local/11/82'));
	});

	/** Makes playing a copy reject with `name`; a stream plays. */
	const refusesCopy = (name: string) =>
		vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (
			this: HTMLMediaElement
		) {
			return this.src.includes('/local/')
				? Promise.reject(new DOMException('', name))
				: Promise.resolve();
		});

	it('repairs a copy that failed while waiting paused, once play is pressed', async () => {
		const { audio } = await start('81', '82');
		player.pause();
		audio.dispatchEvent(new Event('error'));
		refusesCopy('NotSupportedError');
		await player.resume().catch(() => {});

		await vi.waitFor(() => expect(fake.repair).toHaveBeenCalled());
		expect(fake.repair).toHaveBeenCalledExactlyOnceWith('11', '81', '"e1"', false);
	});

	it('plays a copy that arrived after the look-ahead found none, offline', async () => {
		fake.local.mockResolvedValue(null);
		const { audio } = await start('81', '82');
		fake.local.mockResolvedValue({ etag: '"e1"' });
		connectivity.setWorkOffline(true);
		player.next();

		await vi.waitFor(() => expect(new URL(audio.src).pathname).toBe('/local/11/82'));
	});

	it.each(['NotAllowedError', 'AbortError'])(
		'neither probes nor repairs a copy whose play was refused with %s',
		async (name) => {
			answer = healthy;
			refusesCopy(name);
			player.play([track('81', 60)] as never, 0, album);
			await settle();

			expect(probes).toEqual([]);
			expect(fake.repair).not.toHaveBeenCalled();
			expect(player.playing).toBe(false);
		}
	);

	it('keeps a healthy copy that would not play while the server is out of reach', async () => {
		answer = healthy;
		const { audio } = await start('81');
		connectivity.lose();
		try {
			await breaks(audio);
		} finally {
			connectivity.reach();
		}

		expect(fake.repair).not.toHaveBeenCalled();
		await streamsSoon(audio);
	});

	it('sets nothing for a key answered after another track started', async () => {
		answer = () => refusal('no-key');
		let reply: (key: unknown) => void = () => {};
		fake.loadKey.mockReturnValue(new Promise((resolve) => (reply = resolve)));
		const { audio } = await start('81', '82');
		await breaks(audio);
		player.next();
		await settle();
		reply({});
		await settle();

		expect(new URL(audio.src).pathname).toBe('/local/11/82');
	});

	it('is not stopped by an earlier copy’s play refused after another track started', async () => {
		let refuse: (error: DOMException) => void = () => {};
		let first = true;
		vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => {
			if (!first) return Promise.resolve();
			first = false;
			return new Promise((_, reject) => (refuse = reject));
		});
		player.play([track('81', 60), track('82', 60)] as never, 0, album);
		await settle();
		player.next();
		await settle();
		refuse(new DOMException('', 'AbortError'));
		await settle();

		expect(player.playing).toBe(true);
	});

	it('stops a copy of a library the account loses, as a stream does, and plays on offline', async () => {
		await start('81');
		fake.info = () => Promise.reject(new TypeError('Work offline is on'));
		connectivity.setWorkOffline(true);
		send({ type: 'accessChanged' });
		await settle();
		expect(player.playing).toBe(true);
		expect(player.finished).toBe(false);

		connectivity.setWorkOffline(false);
		fake.info = () => Promise.reject(new ApiError(404, 'not_found', 'Not found'));
		send({ type: 'accessChanged' });
		await vi.waitFor(() => expect(player.finished).toBe(true));
		expect(player.playing).toBe(false);
	});
});
