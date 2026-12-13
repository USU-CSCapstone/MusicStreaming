// Builds, feeds and runs the real server for the E2E tests.

import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { createServer as createHttpServer, request } from 'node:http';
import { type Socket, connect, createServer } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
// Where cargo puts the build, as `scripts/wasm.sh` finds it.
const binary = join(
	resolve(root, process.env.CARGO_TARGET_DIR ?? 'target'),
	'debug/jewelcase-server'
);
const API = '/api/v1';

/**
 * This process's environment without its `JEWELCASE_` settings, which the test servers set for
 * themselves: one left in a developer's shell, such as a base path, would change or stop them.
 */
const inherited = Object.fromEntries(
	Object.entries(process.env).filter(([key]) => !key.startsWith('JEWELCASE_'))
);

/**
 * The environment variable that tells workers the run's folder, which `globalSetup` makes and
 * removes: the generated music is in `music` there, and each server's folders beside it.
 */
export const RUN_ENV = 'E2E_RUN_DIR';

/** The generated tracks, in the order they are added to a server's library. */
const TRACKS = [
	{
		title: 'Signal Part 1',
		album: 'Signal',
		artist: 'Aurora Lane',
		disc: '1/2',
		track: '1',
		genre: 'Ambient',
		mood: 'Calm'
	},
	{
		title: 'Signal Part 2',
		album: 'Signal',
		artist: 'Aurora Lane',
		disc: '1/2',
		track: '2',
		genre: 'Ambient'
	},
	{
		title: 'Signal Remix',
		album: 'Signal',
		artist: 'Aurora Lane',
		disc: '2/2',
		track: '1',
		genre: 'Electronic',
		mood: 'Calm'
	},
	{
		title: 'Kindling',
		album: 'Hearth',
		artist: 'Birch Hollow',
		disc: '1/1',
		track: '1',
		genre: 'Folk'
	}
].map((track) => ({ ...track, file: `${track.artist}/${track.album}/${track.title}.flac` }));

/** Part 1's synced lyrics, as the `.lrc` beside its file holds them. */
const LYRICS = '[00:00.00]First line of the song\n[00:01.00]Second line of the song\n';

/** The packed test plugin, which `buildAll` makes, for the tests to install. */
export const TEST_PLUGIN = join(root, 'web/e2e/test-plugin/target/e2e-test-plugin.wasm');

/**
 * Builds the web app the server serves, the debug server the tests run, then the test plugin, one
 * build after the other.
 */
export function buildAll() {
	const env = { ...process.env, CARGO_BUILD_JOBS: '4' };
	execFileSync('pnpm', ['build'], { cwd: join(root, 'web'), env, stdio: 'inherit' });
	execFileSync('cargo', ['build', '-q', '-p', 'jewelcase-server'], {
		cwd: root,
		env,
		stdio: 'inherit'
	});
	execFileSync(join(root, 'web/e2e/test-plugin/build.sh'), { env, stdio: 'inherit' });
}

/**
 * Writes the music into `dir` with ffmpeg: silent FLACs of 60 s, so no track ends during a test.
 * Album "Signal" by Aurora Lane has Part 1 (Ambient, Calm), Part 2 (Ambient) and, on disc 2,
 * Remix (Electronic, Calm); "Hearth" by Birch Hollow has one Folk track. Part 1 has a `.lrc`.
 */
export function generateMusic(dir: string) {
	for (const { file, artist, ...tags } of TRACKS) {
		const path = join(dir, file);
		mkdirSync(dirname(path), { recursive: true });
		const metadata = { ...tags, artist, album_artist: artist };
		const args = ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '60'];
		for (const [key, value] of Object.entries(metadata)) args.push('-metadata', `${key}=${value}`);
		execFileSync('ffmpeg', [...args, '-c:a', 'flac', path]);
	}
	writeFileSync(join(dir, sidecar(TRACKS[0].file)), LYRICS);
}

/** The `.lrc` beside a track's file. */
const sidecar = (file: string) => file.replace(/\.flac$/, '.lrc');

/** The ports each Playwright worker hands out, in turn, from its own block. */
const PORTS_EACH = 500;
/**
 * How many ports this worker has handed out, counted from a place in its block that is this run's
 * own: two runs at once on one machine, as from two worktrees, have the same blocks, and from
 * one starting place both would find the same port free and start a server on it.
 */
let handedOut = Math.floor(Math.random() * PORTS_EACH);

/**
 * A free TCP port on the loopback, below the ports the system gives outgoing connections (from
 * 32768 on Linux, 49152 on macOS and Windows): one the system hands out could be taken by any
 * connection, such as one polling a restarting server, between this check and its use, and again
 * while its server restarts. Each worker takes its ports in turn from a block of its own, so two
 * workers, or two servers one worker starts at once, never pick the same port; another run's
 * workers seldom do (`handedOut`).
 */
async function freePort(): Promise<number> {
	const first = 20_000 + (Number(process.env.TEST_PARALLEL_INDEX ?? 0) % 24) * PORTS_EACH;
	for (let tries = 0; tries < PORTS_EACH; tries++) {
		const port = first + (handedOut++ % PORTS_EACH);
		const free = await new Promise<boolean>((done) => {
			const probe = createServer()
				.unref()
				.once('error', () => done(false));
			probe.listen(port, '127.0.0.1', () => probe.close(() => done(true)));
		});
		if (free) return port;
	}
	throw new Error(`No port free from ${first} to ${first + PORTS_EACH - 1}`);
}

/** Polls `check` until it is truthy, or throws after `ms`. A throwing check counts as not yet. */
async function until(what: string, ms: number, check: () => Promise<unknown>) {
	const end = Date.now() + ms;
	while (!(await check().catch(() => false))) {
		if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
		await new Promise((r) => setTimeout(r, 100));
	}
}

/** The IDs the server gave, looked up by name; it picks them at random. */
export interface Ids {
	library: string;
	tracks: Record<string, string>;
	albums: Record<string, string>;
	artists: Record<string, string>;
	tags: Record<string, string>;
}

/** A request the browser sent through a watched server's pass-through. */
export interface Seen {
	method: string;
	/** The path and query, as the browser sent them. */
	url: string;
	range: string | null;
	/** The answer's body bytes that were passed on to the browser. */
	served: number;
}

export interface Server {
	/**
	 * Where the server, and so the web app it serves, answers: for a watched server, the
	 * pass-through the browser talks to.
	 */
	url: string;
	/** The server itself, which the harness's own calls (`api`) reach without being counted. */
	direct: string;
	/** The owner's login; the password is random per server. */
	username: string;
	password: string;
	ids: Ids;
	/** Calls the API as the owner, with a bearer token, and returns the JSON. Throws on a failing status. */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read the JSON they expect
	api: (path: string, init?: { method?: string; body?: unknown }) => Promise<any>;
	/** Where the server's own folders are: `music`, the `waiting` copy to add from, and `data`. */
	home: string;
	/** Stops the process and removes its folders. Safe to call twice. */
	stop: () => Promise<void>;
	/** Stops the process and keeps its folders, as a server that went away: nothing answers. */
	halt: () => Promise<void>;
	/**
	 * Starts a halted server again on the same port and data, so its origin and the devices' storage
	 * survive.
	 */
	restart: () => Promise<void>;
	/**
	 * Every request the browser has sent to a watched server, in order, as the pass-through saw it;
	 * throws on a server that is not watched.
	 */
	seen: Seen[];
	/**
	 * How many of the requests the browser has sent so far `match` accepts; throws on a server that
	 * is not watched.
	 */
	requests: (match: (request: Seen) => boolean) => number;
	/**
	 * Holds the next request `match` accepts: with `stopAfter`, its answer's body stops after that
	 * many bytes, sent once the engine's progress can tell of them, and never ends, as a network that
	 * stalls; without, the request is not sent to the server until the returned function is called.
	 * Releasing a stall does nothing. Throws on a server that is not watched.
	 */
	hold: (match: (request: Seen) => boolean, stopAfter?: number) => () => void;
}

/** A server process that is running, not yet set up. */
export type Launched = Pick<
	Server,
	'url' | 'direct' | 'home' | 'stop' | 'halt' | 'restart' | 'seen' | 'requests' | 'hold'
>;

/**
 * A server on `127.0.0.1:target` as the browser's origin, passing everything through to it and
 * noting each request: bodies are piped, headers pass unchanged (`Host` too, which agrees with the
 * `Origin` the pages send), and WebSocket upgrades are tunnelled. Playwright's routes miss a
 * worker's requests in WebKit, so a count is taken here. `open` and `close` start and stop its
 * serving: closed, a connection is ended as it opens, as a server that is down fails it. It keeps
 * its port meanwhile: a port given up while the server restarts can be taken by any socket, the
 * ones polling for the restart included, and listening on it again would then fail.
 */
function passThrough(target: number, port: number) {
	const seen: Seen[] = [];
	const holds: {
		match: (request: Seen) => boolean;
		stopAfter?: number;
		/** What a held request does once released; set when it arrives, or run as it does. */
		send?: () => void;
		released: boolean;
	}[] = [];
	const proxy = createHttpServer((incoming, outgoing) => {
		const note: Seen = {
			method: incoming.method!,
			url: incoming.url!,
			range: incoming.headers.range ?? null,
			served: 0
		};
		seen.push(note);
		const at = holds.findIndex((hold) => hold.match(note));
		const [hold] = at < 0 ? [] : holds.splice(at, 1);
		const send = () => {
			const upstream = request(
				{
					port: target,
					host: '127.0.0.1',
					method: incoming.method,
					path: incoming.url,
					headers: incoming.headers,
					agent: false
				},
				(answer) => {
					outgoing.writeHead(answer.statusCode!, answer.statusMessage, answer.rawHeaders);
					// A server that goes away mid-answer leaves the browser a connection that broke.
					answer.on('close', () => answer.complete || incoming.socket.destroy());
					if (hold?.stopAfter === undefined) {
						answer.on('data', (chunk: Buffer) => (note.served += chunk.length));
						answer.pipe(outgoing);
						return;
					}
					const chunks: Buffer[] = [];
					let kept = 0;
					answer.on('data', (chunk: Buffer) => {
						chunks.push(chunk.subarray(0, hold.stopAfter! - kept));
						kept += chunks.at(-1)!.length;
					});
					// The engine tells its progress at most every 250 ms after the file begins.
					answer.on('end', () =>
						setTimeout(() => {
							const body = Buffer.concat(chunks);
							note.served = body.length;
							outgoing.write(body);
						}, 500)
					);
				}
			);
			upstream.on('error', () => incoming.socket.destroy());
			outgoing.on('close', () => upstream.destroy());
			incoming.pipe(upstream);
		};
		if (hold && hold.stopAfter === undefined && !hold.released) hold.send = send;
		else send();
	});
	// Tunnels belong to no HTTP connection the server tracks, so `close` ends them itself.
	const tunnels = new Set<Socket>();
	let serving = false;
	proxy.on('connection', (socket: Socket) => serving || socket.destroy());
	proxy.on('upgrade', (incoming, socket, head) => {
		seen.push({ method: incoming.method!, url: incoming.url!, range: null, served: 0 });
		const upstream = connect(target, '127.0.0.1', () => {
			const lines = [`${incoming.method} ${incoming.url} HTTP/1.1`];
			for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
				lines.push(`${incoming.rawHeaders[i]}: ${incoming.rawHeaders[i + 1]}`);
			}
			upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
			upstream.write(head);
			upstream.pipe(socket);
			socket.pipe(upstream);
		});
		for (const end of [socket, upstream]) {
			tunnels.add(end);
			end.on('close', () => tunnels.delete(end));
		}
		upstream.on('error', () => socket.destroy());
		upstream.on('close', () => socket.destroy());
		socket.on('error', () => upstream.destroy());
		socket.on('close', () => upstream.destroy());
	});
	return {
		seen,
		requests: (match: (request: Seen) => boolean) => seen.filter(match).length,
		hold: (match: (request: Seen) => boolean, stopAfter?: number) => {
			const hold = { match, stopAfter, released: false } as (typeof holds)[number];
			holds.push(hold);
			return () => {
				hold.released = true;
				hold.send?.();
			};
		},
		open: async () => {
			if (!proxy.listening)
				await new Promise<void>((done) => proxy.listen(port, '127.0.0.1', done));
			serving = true;
		},
		/** Ends every connection and fails new ones until `open`; `stop` lets the port go too. */
		close: async () => {
			serving = false;
			proxy.closeAllConnections();
			for (const tunnel of tunnels) tunnel.destroy();
		},
		stop: () =>
			new Promise<void>((done) => {
				serving = false;
				if (!proxy.listening) return done();
				proxy.close(() => done());
				proxy.closeAllConnections();
				for (const tunnel of tunnels) tunnel.destroy();
			})
	};
}

/**
 * Starts a server with its own data folder, on a free port, and waits until it answers. With
 * `withMusic`, its music folder holds Part 1, and the rest of the generated music (`RUN_ENV`) waits
 * in `home/waiting`; without it, the server has no music folder. With `watched`, its `url` is a
 * pass-through that counts and holds the browser's requests (`passThrough`); the others' is the
 * server itself. Call `stop` when done, also on failure.
 */
export async function launch(withMusic = true, watched = false): Promise<Launched> {
	const home = mkdtempSync(join(process.env[RUN_ENV]!, 'server-'));
	let log = '';
	let child: ChildProcess | undefined;
	let watch: ReturnType<typeof passThrough> | undefined;
	/**
	 * Stops serving, if watched, so a connection fails; stops the process and waits for it to exit,
	 * leaving the folders; does nothing if they are not running.
	 */
	const halt = async () => {
		await watch?.close();
		if (child && child.exitCode === null && child.signalCode === null) {
			const exited = new Promise((done) => child!.once('exit', done));
			child.kill('SIGTERM');
			const timer = setTimeout(() => child!.kill('SIGKILL'), 5000);
			await exited;
			clearTimeout(timer);
		}
	};
	/** Halts the process, lets the pass-through's port go, and removes the folders. */
	const stop = async () => {
		await halt();
		await watch?.stop();
		rmSync(home, { recursive: true, force: true });
	};
	try {
		const env = { ...inherited };
		if (withMusic) {
			mkdirSync(join(home, 'music'));
			cpSync(join(process.env[RUN_ENV]!, 'music'), join(home, 'waiting'), { recursive: true });
			moveIn(join(home, 'waiting'), join(home, 'music'), TRACKS[0].file);
			env.JEWELCASE_MUSIC = join(home, 'music');
		}
		const port = await freePort();
		const direct = `http://127.0.0.1:${port}`;
		const proxyPort = watched ? await freePort() : 0;
		if (watched) watch = passThrough(port, proxyPort);
		/**
		 * Spawns the process on `port` and `data`, and resolves when it answers; rejects if it exits
		 * first.
		 */
		const run = async () => {
			child = spawn(binary, [], {
				env: {
					...env,
					JEWELCASE_DATA_DIR: join(home, 'data'),
					JEWELCASE_PORT: String(port),
					JEWELCASE_WEB_DIR: join(root, 'web/build')
				},
				stdio: ['ignore', 'pipe', 'pipe']
			});
			for (const stream of [child.stdout!, child.stderr!]) {
				stream.on('data', (chunk) => (log = (log + chunk).slice(-4000)));
			}
			const died = new Promise<never>((_, fail) =>
				child!.once('exit', (code) => fail(new Error(`Server exited with ${code}:\n${log}`)))
			);
			await Promise.race([
				until('the server to answer', 60_000, () =>
					fetch(`${direct}${API}/health`).then((r) => r.ok)
				),
				died
			]);
			await watch?.open();
		};
		await run();
		const needed = (): never => {
			throw new Error('The server is not watched: start it with `watched`');
		};
		return {
			url: watch ? `http://127.0.0.1:${proxyPort}` : direct,
			direct,
			home,
			stop,
			halt,
			restart: run,
			get seen() {
				return watch?.seen ?? needed();
			},
			requests: watch?.requests ?? needed,
			hold: watch?.hold ?? needed
		};
	} catch (error) {
		await stop();
		throw error;
	}
}

/**
 * Completes a new server's setup with a random password, and returns the owner's login and an
 * API client acting as the owner, and the bearer token it uses.
 */
export async function setupOwner(url: string) {
	const username = 'owner';
	const password = `e2e-${crypto.randomUUID()}`;
	const setup = await fetch(`${url}${API}/setup`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ username, password, device: { name: 'E2E harness', type: 'desktop' } })
	});
	if (setup.status !== 201) throw new Error(`Setup failed: ${setup.status} ${await setup.text()}`);
	const { token } = (await setup.json()) as { token: string };
	const api: Server['api'] = async (path, { method = 'GET', body } = {}) => {
		const res = await fetch(`${url}${API}${path}`, {
			method,
			headers: {
				Authorization: `Bearer ${token}`,
				...(body !== undefined && { 'Content-Type': 'application/json' })
			},
			body: body === undefined ? undefined : JSON.stringify(body)
		});
		if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
		return res.status === 204 ? undefined : res.json();
	};
	return { username, password, api, token };
}

/**
 * Starts a server, sets up its owner, and adds the music one track at a time, so each track's date
 * added differs as it does for real. Call `stop` when done, also on failure.
 */
export async function startServer(): Promise<Server> {
	const launched = await launch();
	try {
		return await populate(launched);
	} catch (error) {
		await launched.stop();
		throw error;
	}
}

/**
 * Sets up the owner of a server `launch` started with music, and adds the music to its library as
 * `startServer` does.
 */
export async function populate(launched: Launched): Promise<Server> {
	const { direct: url, home } = launched;
	const music = join(home, 'music');
	const waiting = join(home, 'waiting');
	const { username, password, api, token } = await setupOwner(url);

	const library = (await api('/libraries')).items[0].id as string;
	/** Waits until the library holds `count` tracks and is not scanning. */
	const scanned = (count: number) =>
		until(`${count} tracks to be scanned`, 30_000, async () => {
			const lib = await api(`/libraries/${library}`);
			return lib.trackCount === count && !lib.scanning;
		});
	await scanned(1);
	for (const [i, { file }] of TRACKS.slice(1).entries()) {
		moveIn(waiting, music, file);
		await scanned(i + 2);
	}

	// Each track's loudness and waveform are changes in the library's feed, and on a library this
	// small a device catching up on a few changes downloads the library whole again. The server's
	// analysis passes over a library with nothing waiting for 30 s, so music scanned after it started
	// would be analyzed only then, in the middle of a test. It analyzes what is waiting as it starts:
	// start it again, and wait for every track's waveform.
	await launched.halt();
	await launched.restart();
	await scanned(TRACKS.length);
	const trackIds = (await api(`/libraries/${library}/tracks?limit=100`)).items.map(
		(track: { id: string }) => track.id
	) as string[];
	await until('the music to be analyzed', 30_000, async () => {
		const waveforms = trackIds.map((id) => api(`/libraries/${library}/tracks/${id}/waveform`));
		// No content while a track is not analyzed yet.
		return (await Promise.all(waveforms)).every((waveform) => waveform !== undefined);
	});

	// A search starts rebuilding a stale index and answers from the old one meanwhile; ask until
	// it knows the track added last, so every test finds the whole library.
	const last = TRACKS.at(-1)!.title;
	await until('the search index to hold the music', 30_000, async () => {
		const found = await api(`/libraries/${library}/search?q=${encodeURIComponent(last)}`);
		return found.top;
	});

	// The first request for a library's device catalog is answered `503` while the server builds
	// it, and a device waits out `Retry-After` (30 s); ask until it is built, so every device that
	// syncs finds it ready.
	await until('the device catalog to be built', 60_000, async () => {
		const res = await fetch(`${url}${API}/libraries/${library}/catalog`, {
			headers: { Authorization: `Bearer ${token}` }
		});
		await res.body?.cancel();
		return res.status === 200;
	});

	/** Maps each item's `key` to its ID, for the first 100 items at `path` in the library. */
	const byName = async (path: string, key: 'title' | 'name') =>
		Object.fromEntries(
			(await api(`/libraries/${library}${path}?limit=100`)).items.map(
				(item: Record<string, string>) => [item[key], item.id]
			)
		);
	const ids: Ids = {
		library,
		tracks: await byName('/tracks', 'title'),
		albums: await byName('/albums', 'title'),
		artists: await byName('/artists', 'name'),
		tags: await byName('/tags', 'name')
	};
	// Not a spread, which would read `seen` on a server that is not watched.
	return Object.assign(launched, { username, password, ids, api });
}

/**
 * Moves a generated file, and the `.lrc` beside it if there is one, from one folder tree to the
 * same place in another.
 */
function moveIn(from: string, to: string, file: string) {
	mkdirSync(dirname(join(to, file)), { recursive: true });
	for (const name of [file, sidecar(file)]) {
		if (existsSync(join(from, name))) renameSync(join(from, name), join(to, name));
	}
}

/**
 * Runs `change` on the database of the server whose folders are under `home`, which may be running.
 */
function inDatabase(home: string, change: (db: DatabaseSync) => void) {
	const db = new DatabaseSync(join(home, 'data/state/jewelcase.db'), { timeout: 10_000 });
	try {
		change(db);
	} finally {
		db.close();
	}
}

/**
 * The plays the server holds, each with its track and the listen time it has: the API has no way to
 * read them.
 */
export function playsHeld(home: string) {
	let rows: { track_id: bigint; listen_time_ms: bigint }[] = [];
	inDatabase(home, (db) => {
		// IDs can be larger than a JavaScript number holds.
		const select = db.prepare('SELECT track_id, listen_time_ms FROM plays');
		select.setReadBigInts(true);
		rows = select.all() as typeof rows;
	});
	return rows.map((row) => ({
		track: String(row.track_id),
		listenTimeMs: Number(row.listen_time_ms)
	}));
}

/**
 * Has the server end every browser's session but the harness's, as a password change does: the
 * next request of such a session is refused as `session_revoked`. The server has no API for
 * it yet.
 */
export function endBrowserSessions(home: string) {
	inDatabase(home, (db) =>
		db
			.prepare("UPDATE devices SET revoked_reason = 'credentials_changed' WHERE name <> ?")
			.run('E2E harness')
	);
}

/**
 * Adds an admin, who reaches every library, with the owner's password; the server has no API for
 * accounts yet.
 */
export function addAdmin(home: string, username: string) {
	inDatabase(home, (db) => {
		const insert = db.prepare(
			`INSERT INTO users (username, display_name, role, password, created_at)
			 SELECT ?, ?, 'admin', password, created_at FROM users WHERE role = 'owner'`
		);
		// The new row's ID can be larger than a JavaScript number holds.
		insert.setReadBigInts(true);
		insert.run(username, username);
	});
}
