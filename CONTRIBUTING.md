# Contributing

How to set up Jewelcase for development, check your changes, and get them merged. Read
[Architecture](docs/architecture.md) first for how the pieces fit together.

## Development setup

You need Docker with Compose. Put the music to develop with in a `.env` file at the repository
root:

```sh
JEWELCASE_MUSIC=/path/to/music
```

Then:

```sh
docker compose up --watch   # start everything, then open http://localhost:5173
docker compose down         # stop it; add --volumes to also delete the database and build caches
```

As you save, the web app updates in the browser, and the server rebuilds and restarts. The first
start compiles the server, which takes a few minutes; later starts reuse the build. The API is
also on <http://localhost:8080>. The containers never write to your checkout.

### Without Docker

You need [rustup](https://rustup.rs), which installs the toolchain and the WebAssembly targets on
first use, ffmpeg, LLVM's clang (which compiles SQLite's C for the web app's catalog; on macOS
Homebrew's `llvm`, since Xcode's clang has no WebAssembly backend), Node with pnpm, and the
`wasm-bindgen` CLI at exactly the version the web app's WebAssembly core is built with, which
`pnpm dev`, `pnpm check`, `pnpm test` and `pnpm build` build first:

```sh
cargo install wasm-bindgen-cli --version 0.2.129 --locked
```

```sh
# The server, with its data in ./data
JEWELCASE_MUSIC=/path/to/music JEWELCASE_DATA_DIR=./data cargo run -p jewelcase-server

# The web app, in another terminal, against that server
cd web
pnpm install
pnpm dev
```

`pnpm dev` forwards the API to the server at `http://localhost:8080`; set `API_PROXY` to use
another address. The server must be running: without it the page loads, but every API request
fails with `502`.

### Trying the app offline

The service worker, the installable app and the offline shell exist only in a production build, so
`pnpm dev` cannot show them. Build the app and serve it one of two ways:

```sh
cd web
pnpm build

# Either: the preview server, which forwards the API and the realtime connection to the server
pnpm preview

# Or: the server serves the build itself, one origin as in production (as the end-to-end tests do)
JEWELCASE_WEB_DIR=$PWD/build JEWELCASE_MUSIC=/path/to/music JEWELCASE_DATA_DIR=../data \
  cargo run -p jewelcase-server
```

Open the app and sign in. On a fresh data folder the first download waits about 30 s while the
server builds the library's catalog; in DevTools' Network panel, `.../catalog` answers `200` once
it is on the device. Then go offline by **stopping the server**, or turn on **Work offline** on the account
page. DevTools' Offline option may not reach the catalog and queue workers, which is why the
server is stopped instead. The indicator in the player bar reads `Offline` about three seconds
after the server stops answering. Nothing plays offline, so to see work survive a closed app,
start a track playing first, then stop the server, like another track and let the playing one go
on a few seconds from what it has buffered. Close the tab, start the server again on the same
address and data folder, and open the app: the like and the play reach the server once it is
online. Every write goes through the one sync log, so a playlist you create or edit and a queue
you start while offline reach the server the same way
([`design/web.md`](design/web.md#the-sync-framework)); `web/e2e/offline-parity.e2e.ts` walks all
of it. Start the server again, on the same address and data folder, to come back online if you
have not closed the tab.

The downloads interface is hidden until it is done. To see what exists of it, set the flag in the
browser's console on the app's origin, and reload: `localStorage['jewelcase.downloads'] = '1'`.
Anything but empty, `0` or `false` turns it on, and removing the key turns it off.

### Plugins

Some Rust tests run the example plugins, so build them before `cargo test`:

```sh
plugins/lrclib-lyrics/build.sh && plugins/listenbrainz/build.sh
```

To try one, install its `plugins/<id>/target/<id>.wasm` on the **Plugins** page in the web app.
Writing your own is covered in the [plugin guide](plugins/README.md).

## Checks

Run these before opening a pull request. They run on your machine, so you need the tools
from [Without Docker](#without-docker). CI runs them again on every pull request.

| Where | Command |
|---|---|
| Repository root | `cargo fmt --check` |
| | `cargo clippy --workspace --all-targets -- -D warnings` |
| | `cargo clippy --workspace --lib --bins -- -D clippy::unwrap_used` |
| | `cargo test` |
| Each `plugins/<id>/` and `web/e2e/test-plugin/` | `cargo fmt --check` |
| | `cargo clippy --all-targets -- -D warnings` |
| | `cargo clippy --target wasm32-wasip2 -- -D warnings` |
| | `cargo test` (`plugins/<id>/` only; the test plugin has no tests) |
| `web/` | `pnpm lint` and `pnpm format:check` |
| | `pnpm check` |
| | `pnpm gen:api`, which must leave `src/lib/api/schema.d.ts` unchanged |
| | `pnpm test` |
| `api/` | `npx @redocly/cli@2.65.1 lint openapi.yaml` |

`pnpm test` runs Vitest in two projects, then the end-to-end tests. The `server` project runs in
Node and the `client` project in headless Chromium, which `playwright install` fetches; the client
project also runs the catalog worker's tests against the browser's real private file system
(OPFS). Both build the web app's WebAssembly modules first (`pnpm wasm`). The end-to-end tests
build the server and run a real one for each Playwright worker on generated music, so they need
ffmpeg, Node, and the Rust toolchain with the `wasm32-wasip2` target, which builds the server and
the test plugin in `web/e2e/test-plugin/`. The first run is slow because of those builds.

The downloads' end-to-end tests (`web/e2e/downloads.e2e.ts`) also run in Firefox, and in WebKit
in CI and on machines where Playwright's WebKit starts. On a host missing its libraries the WebKit
project is left out; the run's first line says whether WebKit started and which projects run.
`pnpm exec playwright install firefox webkit` fetches the browsers, and
`pnpm exec playwright test e2e/downloads.e2e.ts --project=firefox` runs one engine. Firefox plays
nothing without a sound server, so a host with none (CI starts PulseAudio) fails the playback tests.

Those tests count and hold the browser's requests in the harness, not through Playwright's routes,
which WebKit does not apply to a worker's requests: a device that is `watched` (`test.use({ watched:
true })`) talks to a pass-through in `web/e2e/server.ts` standing in front of the server, which notes
each request (`server.requests`, `server.seen`) and can hold one (`server.hold`). The harness's own
requests go to `server.direct`, which is not counted.

### Catalog parity and golden files

`crates/catalog` holds the SQL the server and the browser share, and a test in the server crate
(`cargo test -p jewelcase-server parity`) checks that both give identical JSON for every list,
get, search and recipe. It also compares the answers with the golden files in
`crates/catalog/parity/`, which the web app's tests replay against the WebAssembly build. After a
change that alters an answer or the device schema, regenerate them and review the diff:

```sh
UPDATE_PARITY=1 cargo test -p jewelcase-server parity
```

### Catalog scale benchmark

An opt-in Playwright run measures a 500,000-track library on the device: downloading and importing
the snapshot as the sync does, cold start (compile, pool, open, first query), page queries and
totals, the offline search index's build and memory, recipe reads, catching up 1%, 5%, 10% and
25% of the library from feed pages, the downloads' sweeps and reconciles, the device's own writes
with a pinned 10,000-track playlist (likes, hides and playlist edits, beside the same edits with
nothing pinned), the start repair, sealing and reading back lyrics and waveforms, working out the
wanted artwork, and an unpin freeing 50,000 files, with how long each slice of the catch-up, of
the index build and of the downloads' work holds the worker. It is not part of `pnpm test` and
takes about 9 minutes unthrottled and 15 throttled. It reads files that an ignored test in the
server crate writes into `target/catalog-scale` (about half an hour): the snapshot as the server
builds it (`device.db.gz`, its ETag in `sha256`, `device.db` inflated), the library's ID
(`library`), and gzipped feed pages (`changes/`):

```sh
cargo test --release -p jewelcase-server write_device_scale_files -- --ignored --nocapture
cd web && pnpm wasm && pnpm exec playwright test catalog-scale
```

`SCALE_PHASES` runs only the phases it names (`import`, `query`, `index`, `recipe`, `catchUp`,
`downloads`, `repair`, `unpin`, `extras`, `art`, `status`), such as `SCALE_PHASES=import,downloads`; every
phase after `import` reads the file it imports, and `status`, the last, leaves it reshaped to
ordinary albums and artists. `-g "a quarter"` runs only the throttled browser.

The same files feed a native benchmark of the shared queries' costs: tag-filtered pages, counted
totals, leading pages and recipes from a large tag. It needs only the files above:

```sh
cargo test --release -p jewelcase-catalog --lib page::bench -- --ignored --nocapture
```


Code outside tests may not use `unwrap()`. Use `expect("why it can't fail")` only where failure
is impossible, and handle anything that depends on input, files, configuration, or the
environment. `unsafe` is not allowed anywhere.

## Making a change

Jewelcase is designed before it's built:

1. **Requirements** in [`requirements/`](requirements/) say what Jewelcase must do. If your
   change alters behavior, update them first. Nothing may break the
   [core principles](requirements/general.md#3-core-principles).
2. **Design notes** in [`design/`](design/) say how. Big decisions, such as a new dependency
   that shapes the stack, get an [ADR](adr/README.md).
3. **The API spec**, [`api/openapi.yaml`](api/openapi.yaml), changes before the server does.
   Then run `pnpm gen:api` in `web/` and commit the generated types.
4. **Then the code**, with tests, including a check that every new endpoint keeps libraries and
   accounts apart.

[`PLAN.md`](PLAN.md) lists what's being built next and the questions still open.

## Pull requests

- Rebase on `main` before submitting.
- One pull request per atomic change. Stack smaller pull requests for larger work.
- Keep it a draft until it's ready for review.
- In the description, say what changed and why, link the issues, and say how to test it.

## Code review

- Start with an AI review.
- Ask questions until you understand the change.
- Request changes if you want to review again.
- Approve with a comment if you *want* something changed, or with a task if you *need* it
  changed.

## Issues

- Open an issue for what you're working on, as you start.
- Track progress on the Kanban board.

## Team process

**Daily update in Slack:** what you finished or merged, what you're working on, and what you
need from others.

**Sprint planning, on Mondays:** what you *will* get done, what you *want* to get done, and what
you *didn't* get done last sprint.
