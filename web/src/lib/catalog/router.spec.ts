import { afterEach, expect, it, vi } from 'vitest';
import { FakeClock } from './fake-clock';
import { PROTOCOL, type CatalogState, type Progress } from './protocol';
import { CatalogRouter, REPLY_IDLE_MS, Unanswered } from './router';

afterEach(() => vi.unstubAllGlobals());

/** A channel name of its own, so tests never hear each other. */
const channel = () => `router-${crypto.randomUUID()}`;

/** A state an owner could publish. */
const state = (serving = true): CatalogState => ({
	protocol: PROTOCOL,
	user: '7',
	serving,
	heavy: false,
	libraries: { '1': { onDevice: true, applying: false, indexed: false, downloads: 'ok' } }
});

/** How the downloads could be going. */
const progress: Progress = { active: 2, done: 5, total: 9, bytes: 1234 };

/**
 * Resolves with the next message of `name` that `match` accepts, heard by a probe that is closed
 * after.
 */
function hear(name: string, match: (data: Record<string, unknown>) => boolean) {
	const probe = new BroadcastChannel(name);
	return new Promise<Record<string, unknown>>((resolve) => {
		probe.onmessage = ({ data }) => {
			if (!match(data)) return;
			probe.close();
			resolve(data);
		};
	});
}

it('tells every tab, the announcing one too, which library changed and in what kinds', async () => {
	const name = `changed-${crypto.randomUUID()}`;
	const here = new CatalogRouter(name);
	const there = new CatalogRouter(name);
	const heardHere = vi.fn();
	const heardThere = vi.fn();
	here.listen(heardHere);
	const stop = there.listen(heardThere);

	here.announce('1', ['liked', 'playlists']);
	expect(heardHere).toHaveBeenCalledWith('1', ['liked', 'playlists']);
	await vi.waitFor(() => expect(heardThere).toHaveBeenCalledWith('1', ['liked', 'playlists']));

	stop();
	here.announce('2', ['tags']);
	await vi.waitFor(() => expect(heardHere).toHaveBeenCalledWith('2', ['tags']));
	expect(heardThere).toHaveBeenCalledTimes(1);
});

it('answers only the tab that asked: on its reply channel, never on the shared one', async () => {
	const name = channel();
	const owner = new CatalogRouter(name);
	const asker = new CatalogRouter(name);
	const bystander = new CatalogRouter(name);
	const posted: { channel: string; type: string }[] = [];
	const post = BroadcastChannel.prototype.postMessage;
	vi.spyOn(BroadcastChannel.prototype, 'postMessage').mockImplementation(function (
		this: BroadcastChannel,
		message: { type: string }
	) {
		posted.push({ channel: this.name, type: message.type });
		return post.call(this, message);
	});
	// The bystander waits for the same kind of request, which it would settle if it heard an answer.
	const heardAnswer = vi.fn();
	const shared = new BroadcastChannel(name);
	shared.onmessage = ({ data }) => data.type === 'answer' && heardAnswer();
	owner.serve(async () => 'json');
	void bystander.ask({ type: 'prepareIndex', library: '1' }).catch(() => {});

	expect(await asker.ask({ type: 'prepareIndex', library: '1' })).toBe('json');
	const answers = posted.filter((p) => p.type === 'answer');
	expect(answers.length).toBeGreaterThanOrEqual(1);
	for (const answer of answers) expect(answer.channel).toMatch(/-reply-/);
	expect(heardAnswer).not.toHaveBeenCalled();
	shared.close();
});

it('keeps a reply channel open for the next answer and closes it once idle', async () => {
	const name = channel();
	const clock = new FakeClock();
	const opened: string[] = [];
	const closed: string[] = [];
	vi.stubGlobal(
		'BroadcastChannel',
		class extends BroadcastChannel {
			constructor(channelName: string) {
				super(channelName);
				opened.push(channelName);
			}
			close() {
				closed.push(this.name);
				super.close();
			}
		}
	);
	const owner = new CatalogRouter(name, undefined, undefined, clock);
	const asker = new CatalogRouter(name);
	owner.serve(async () => 'json');
	const base = opened.length;

	await asker.ask({ type: 'prepareIndex', library: '1' });
	await asker.ask({ type: 'prepareIndex', library: '1' });
	await asker.ask({ type: 'prepareIndex', library: '1' });
	// One channel to the asker serves every answer, and stays open meanwhile.
	expect(opened.slice(base)).toHaveLength(1);
	expect(opened[base]).toMatch(/-reply-/);
	expect(closed).toEqual([]);

	await clock.advance(REPLY_IDLE_MS);
	expect(closed).toEqual([opened[base]]);
	expect(await asker.ask({ type: 'prepareIndex', library: '1' })).toBe('json');
	expect(opened.slice(base)).toHaveLength(2);
});

it('a request nobody answers fails with Unanswered after its own timeout, on the clock it was given', async () => {
	const clock = new FakeClock();
	const router = new CatalogRouter(channel(), 5000, undefined, clock);
	const settled = vi.fn();
	const asked = router.ask({ type: 'prepareIndex', library: '1' }, 100);
	asked.catch(settled);
	await clock.advance(99);
	expect(settled).not.toHaveBeenCalled();
	await clock.advance(1);
	await expect(asked).rejects.toBeInstanceOf(Unanswered);
});

it('a joining tab asks once and the owner tells it its state; a tab that does not serve does not answer', async () => {
	const name = channel();
	const owner = new CatalogRouter(name);
	const idle = new CatalogRouter(name);
	const joiner = new CatalogRouter(name);
	const told = vi.fn();
	joiner.onState(told);
	// Nothing is served yet: no one answers.
	idle.publish(state());
	await vi.waitFor(() => expect(told).toHaveBeenCalledTimes(1));
	told.mockClear();

	owner.serve(async () => '');
	owner.publish(state());
	await vi.waitFor(() => expect(told).toHaveBeenCalledWith(state(), false));
	told.mockClear();
	const probe = hear(name, (data) => data.type === 'probe');
	joiner.who();
	new BroadcastChannel(name).postMessage({ protocol: PROTOCOL, type: 'probe' });
	await vi.waitFor(() => expect(told).toHaveBeenCalledWith(state(), false));
	await probe;
	// Only the owner answered: the tab that published before it served stays quiet.
	expect(told).toHaveBeenCalledTimes(1);
});

it('a message of another protocol is no owner’s word: it settles nothing, tells nothing, and is noted', async () => {
	const name = channel();
	const clock = new FakeClock();
	const asker = new CatalogRouter(name, undefined, undefined, clock);
	const told = vi.fn();
	asker.onState(told);
	const progressed = vi.fn();
	asker.onProgress(progressed);
	const old = new BroadcastChannel(name);
	// A version 1 owner answers on the shared channel with the ID of the request it heard.
	const request = hear(name, (data) => data.type === 'request');
	const outcome = asker.ask({ type: 'prepareIndex', library: '1' }, 50).then(
		() => 'answered',
		(error) => error
	);
	const { id } = await request;
	old.postMessage({ type: 'answer', id, result: 'json' });
	old.postMessage({ type: 'state', state: state() });
	old.postMessage({ type: 'state', protocol: 1, state: state() });
	// What a build of the version before this one sends, as its tabs still open do.
	old.postMessage({ type: 'state', protocol: 2, state: state() });
	old.postMessage({ type: 'progress', protocol: 2, progress });
	old.postMessage({ type: 'answer', protocol: 2, id, result: 'json' });
	await vi.waitFor(() => expect(asker.foreign).toBe(true));
	expect(told).not.toHaveBeenCalled();
	expect(progressed).not.toHaveBeenCalled();
	// Its answer is not taken: the request waits out its time and fails.
	await clock.advance(50);
	expect(await outcome).toBeInstanceOf(Unanswered);
	old.close();
});

it('an owner ignores a request of another protocol, as from a tab of an older build', async () => {
	const name = channel();
	const owner = new CatalogRouter(name);
	const asker = new CatalogRouter(name);
	const handled = vi.fn(async () => 'json');
	owner.serve(handled);
	const old = new BroadcastChannel(name);
	old.postMessage({ type: 'request', id: 'old', request: { type: 'prepareIndex', library: '1' } });
	old.postMessage({
		type: 'request',
		id: 'older',
		protocol: 2,
		reply: 'nowhere',
		request: { type: 'prepareIndex', library: '1' }
	});
	// Heard in order, so once this one is answered the old one has been dealt with.
	expect(await asker.ask({ type: 'prepareIndex', library: '2' })).toBe('json');
	expect(handled).toHaveBeenCalledTimes(1);
	expect(handled).toHaveBeenCalledWith({ type: 'prepareIndex', library: '2' });
	expect(owner.foreign).toBe(true);
	old.close();
});

it('a download request goes to the owner whole, from a tab that is not it, with the entity’s ID and the user', async () => {
	const name = channel();
	const owner = new CatalogRouter(name);
	const asker = new CatalogRouter(name);
	const handled = vi.fn(async () => '');
	owner.serve(handled);
	const request = {
		type: 'pin',
		library: '1',
		kind: 'album',
		id: '101',
		user: '7'
	} as const;

	expect(await asker.ask(request)).toBe('');
	expect(handled).toHaveBeenCalledWith(request);
});

it('tells every tab how the downloads are going, and a tab that joins later when it asks', async () => {
	const name = channel();
	const owner = new CatalogRouter(name);
	const other = new CatalogRouter(name);
	const heardHere = vi.fn();
	const heardThere = vi.fn();
	owner.onProgress(heardHere);
	other.onProgress(heardThere);

	owner.serve(async () => '');
	owner.publishProgress(progress);
	expect(heardHere).toHaveBeenCalledWith(progress, true);
	await vi.waitFor(() => expect(heardThere).toHaveBeenCalledWith(progress, false));
	heardThere.mockClear();

	other.who();
	await vi.waitFor(() => expect(heardThere).toHaveBeenCalledWith(progress, false));
});

it('a tab that owns the catalog again does not repeat the progress it told before', async () => {
	const name = channel();
	const first = new CatalogRouter(name);
	const second = new CatalogRouter(name);
	// The first owner said the device holds nothing, then the second took over and downloaded.
	const stop = first.serve(async () => '');
	first.publish(state());
	first.publishProgress({ active: 0, done: 0, total: 0, bytes: 0, holdsFile: false });
	stop();
	second.serve(async () => '')();
	second.publishProgress({ active: 0, done: 3, total: 3, bytes: 0, holdsFile: true });
	first.serve(async () => '');

	const joiner = new CatalogRouter(name);
	const told = vi.fn();
	const progressed = vi.fn();
	joiner.onState(told);
	joiner.onProgress(progressed);
	joiner.who();
	await vi.waitFor(() => expect(told).toHaveBeenCalledTimes(1));
	// Heard in order: once this state is, all the owner said in answer to `who` has been too.
	first.publish(state());
	await vi.waitFor(() => expect(told).toHaveBeenCalledTimes(2));
	expect(progressed).not.toHaveBeenCalled();
});

it('tells a listener what the tabs’ streams come to, once for each change, a repeat sent to no one', async () => {
	const name = channel();
	const owner = new CatalogRouter(name);
	const tab = new CatalogRouter(name);
	const heard = vi.fn();
	owner.onStreams(heard);
	const sent = vi.fn();
	const probe = new BroadcastChannel(name);
	probe.onmessage = ({ data }) => data.type === 'streaming' && sent(data.value);

	tab.stream('playing');
	tab.stream('playing');
	await vi.waitFor(() => expect(heard).toHaveBeenLastCalledWith('playing'));
	tab.stream('waiting');
	await vi.waitFor(() => expect(heard).toHaveBeenLastCalledWith('waiting'));
	tab.stream('waiting');
	owner.stream('playing');
	tab.stream('playing');
	await vi.waitFor(() => expect(heard).toHaveBeenLastCalledWith('playing'));
	owner.stream('none');
	tab.stream('none');
	await vi.waitFor(() => expect(heard).toHaveBeenLastCalledWith('none'));

	expect(heard.mock.calls.flat()).toEqual(['playing', 'waiting', 'playing', 'none']);
	expect(sent.mock.calls.flat()).toEqual([
		'playing',
		'waiting',
		'playing',
		'playing',
		'none',
		'none'
	]);
	expect(owner.streams).toBe('none');
	probe.close();
});

it('lets its lock go when a wait ends, so the same tab’s next wait is heard', async () => {
	const name = channel();
	const owner = new CatalogRouter(name);
	const tab = new CatalogRouter(name);
	const heard = vi.fn();
	owner.onStreams(heard);

	tab.stream('waiting');
	await vi.waitFor(() => expect(heard).toHaveBeenLastCalledWith('waiting'));
	tab.stream('playing');
	await vi.waitFor(() => expect(heard).toHaveBeenLastCalledWith('playing'));
	heard.mockClear();
	tab.stream('waiting');
	await vi.waitFor(() => expect(heard).toHaveBeenLastCalledWith('waiting'));
	expect(owner.streams).toBe('waiting');
});

it('tells a new owner of a stream that waits, which it did not hear', async () => {
	const name = channel();
	const tab = new CatalogRouter(name);
	const said = hear(name, (data) => data.type === 'streaming');
	tab.stream('waiting');
	await said;

	const owner = new CatalogRouter(name);
	const heard = vi.fn();
	owner.onStreams(heard);
	owner.serve(async () => '');
	await vi.waitFor(() => expect(heard).toHaveBeenCalledWith('waiting'));
	expect(owner.streams).toBe('waiting');
});
