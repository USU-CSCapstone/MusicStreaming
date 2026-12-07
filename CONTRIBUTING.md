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

### Checking downloads by hand

No automated browser can make these checks: Chromium, Firefox and CI's WebKit are not Safari or an
iPhone, and several things (a locked screen, an app left in the background) cannot be driven at
all. A person carries them out, and writes down what they see where it differs from what is
expected. You need:

- the server running and reachable over HTTPS, such as through a tunnel or a reverse proxy (the
  browser keeps downloads only on a secure address, or on `localhost`; the last group below wants
  the same server on a plain `http://` address too);
- a library with a few albums, one of them long (at least ten songs);
- two accounts on that server.

**Not yet run.** Nobody on the project has had an iPhone, so every check under *The installed app
on an iPhone* has never been run. Nobody has run the checks under *Safari on a Mac* in real Safari
either: the automated tests run in the WebKit that Playwright ships, which is not Safari's media
stack. *On a plain-HTTP address* has not been run either. Whoever first runs a group should say so
here.

#### Safari on a Mac

1. **The library opens with no network.** Sign in as the first account and wait until the Account
   page's Storage section lists the library as "On this device". Stop the server, or turn off the
   Mac's network, and reload the page. *Expect:* the app opens and you can browse albums and
   artists.
2. **Download is available.** With the server back, open an album. *Expect:* the Download button is
   not greyed out and shows no reason beneath it. If it is greyed out, write down the Safari and
   macOS versions and the reason it shows (for example "Downloads can’t be kept for this library on
   this device.").
3. **Download and play with no network.** Press Download on a short album, open the Account page and
   find the Downloads section. *Expect:* the album is listed with its songs and the space used, and
   the line above the list reads "N songs of N songs downloaded." once it is finished (until then it
   also says how many songs are left). Turn off the network and play the album. *Expect:* the first
   song plays; seeking in the progress bar works; the length shown is the song's real length; when
   it ends the next song starts on its own.
4. **A hard reload plays by streaming.** With the network on, hold Shift and press reload on the
   album's page, then play a downloaded song. *Expect:* it plays, from the server (the browser's
   Network panel shows requests for the audio). Reload normally, then stop the server and play it.
   *Expect:* it plays from the device.
5. **A download interrupted by a reload goes on where it was.** Press Download on the long album
   and, while the Downloads section shows a song part-way through, reload the page. *Expect:* the
   download goes on and finishes; that song does not start again from nothing (its progress does not
   drop back to zero).
6. **A password change keeps the downloads.** With the album downloaded, change the account's
   password from another device or browser. *Expect:* this browser is signed out within a short
   while. Sign in again with the new password. *Expect:* the downloaded album plays at once with the
   network off, and the Downloads section shows the album at once with the same "N songs of N songs
   downloaded." line, with nothing being downloaded again.
7. **Signing out leaves nothing readable.** Sign out. Open Safari's Web Inspector (Develop menu,
   Show Web Inspector) and look at the Storage tab. *Expect:* nothing of the library is listed for
   the site. Sign in as the second account. *Expect:* none of the first account's downloads show or
   play.
8. **The storage limits are said plainly.** Open the Account page's Downloads section and find
   "Limits of this browser". *Expect:* in a Safari tab it says "Songs download only while Jewelcase
   is open." and "Downloads may be deleted if Jewelcase is not opened for a week. Add it to the Home
   Screen or the Dock to keep them.", and, where the browser has not agreed to keep the site's
   storage, "The browser may delete downloads when the device runs low on space."
9. **The wording of a partly downloaded album.** Download one song of an album from its song menu.
   *Expect:* the album reads "Partly downloaded: 1 of N songs". The count includes songs still
   waiting to download, so it can read "1 of 12" before anything has arrived. Write down whether
   that reads wrongly to you.
10. **A narrow screen.** Make the window phone-narrow (or use Safari's Responsive Design Mode) and
    open an album whose Download is unavailable. The easiest way to get one: sign in in a browser
    that has never held this library (a new profile, or after signing out and clearing the site's
    data) and open an album at once, before the Account page's Storage section lists the library as
    "On this device"; Download is then greyed out with "Not available until this library is on this
    device." beneath it. A larger library gives you longer. *Expect:* the reason is shown in full and
    the buttons in the album's header are all still on the screen.
11. **A stream that breaks off part-way.** Remove every download on the Account page first: a
    device holding a download takes a server away for about ten seconds as gone and passes the song
    over (step 9 of the iPhone group). Then play a long song (five minutes or more, so it is not all
    buffered). A minute in, stop the server for ten seconds, then start it again. *Expect:* the song
    stops once what it had buffered runs out and goes on from the same place within a few seconds
    of the server coming back, without being skipped. Write down what happens instead if it stays
    loading for good or jumps to the next song: no automated test reaches this in any browser.

#### The installed app on an iPhone

Not yet run by anyone. Use iOS 18 or later, open the server's address in Safari, and use Share,
then Add to Home Screen. Open the app from the Home Screen icon for every step below. Sign in as
the first account and wait until the Account page's Storage section lists the library as "On this
device" before you start.

1. **Download is available.** Open an album. *Expect:* the Download button is not greyed out and
   shows no reason beneath it. If it is greyed out, write down the iPhone model, the iOS version and
   the reason shown (for example "Downloads can’t be kept for this library on this device."): this
   is the check that the app's storage opened.
2. **The app opens with no network.** Turn on Airplane Mode, close the app and open it again from
   the Home Screen icon. *Expect:* it opens and you can browse albums and artists. Turn Airplane
   Mode off.
3. **Download and play with no network.** Download a short album and watch the Account page's
   Downloads section until the line above the list reads "N songs of N songs downloaded." (keep the
   app open and the screen on). Turn on Airplane Mode, open the app again, and play the album.
   *Expect:* it plays, seeking works, the length shown is right, and the next song starts on its
   own.
4. **Screen locked.** Play a downloaded song and lock the screen before it ends. *Expect:* it keeps
   playing, and the next song starts while the screen is still locked. Wake the screen. *Expect:*
   the lock screen shows the album cover, and Pause, Play, Next and Previous work.
5. **Back from the background.** Play a downloaded song, leave the app for a few minutes (use
   another app), and come back. *Expect:* the song resumes where it was (or you can press Play and
   it does), and seeking in the progress bar works.
6. **A download interrupted by a reload goes on where it was.** Press Download on the long album
   and, while a song is part-way through, close the app and open it again. *Expect:* the download
   goes on rather than starting that song again.
7. **A password change keeps the downloads.** Change the password from another device. *Expect:* the
   phone is signed out within a short while. Sign in again. *Expect:* the downloaded album plays at
   once with Airplane Mode on, and the Downloads section shows the album at once with the line "N
   songs of N songs downloaded."
8. **Signing out leaves nothing readable.** Sign out, then sign in as the second account. *Expect:*
   none of the first account's downloads show or play. (Safari's Web Inspector can be connected from
   a Mac to look at the app's storage: nothing of the library should be listed after sign-out.)
9. **The server out of reach on mobile data.** Download two songs of an album. Leave the home
   network so the phone has mobile data but cannot reach the server, and play the album from its
   first song. *Expect:* after a wait on the first song that is not downloaded, the two downloaded
   songs play in order and the others read "Not on this device". The wait is a few seconds where the
   server's address refuses the connection, and possibly a few minutes on mobile data where nothing
   answers at all, since only the browser's own connection timeout bounds it. This is how it is
   built, not a fault; write down how long the first wait was. Back where the server answers, play
   again. *Expect:* the other songs play.
   Then try a short outage. Back on the home network, with the two songs still downloaded, queue a
   few songs that are not downloaded and play one. Stop the server for ten seconds or so, while
   a song that is not downloaded is due to play, then start it again. *Expect, and write down:* the
   songs that are not downloaded are passed over in that time, perhaps all the way to the end of
   the queue, because a phone holding any download takes a server that is away for a few seconds
   as gone. A device with nothing downloaded would wait instead, and play on once the server is back.
10. **The storage limits are said plainly.** Open the Account page's Downloads section and find
    "Limits of this browser". *Expect:* it says "Songs download only while Jewelcase is open." and,
    where the browser has not agreed to keep the site's storage, "The browser may delete downloads
    when the device runs low on space." (The week-without-a-visit sentence shows only in a Safari
    tab, not in the installed app.) Then leave the app unopened for two weeks and open it. Write
    down whether the downloads are still there.
11. **The wording of a partly downloaded album.** As in step 9 of the Safari group: write down
    whether "Partly downloaded: 1 of 12 songs" reads wrongly when nothing has arrived yet.
12. **A narrow screen.** Open an album whose Download is unavailable, got as in step 10 of the
    Safari group (a fresh sign-in, an album opened before the library is "On this device"). *Expect:*
    the reason is shown in full and the buttons in the header stay on the screen, in portrait and
    in landscape.
13. **A stream that breaks off part-way.** As in step 11 of the Safari group, with every download
    removed from the phone first: stop the server for ten seconds a minute into a long song.
    *Expect:* it goes on from the same place once the server is back.
14. **A line of a lyric, found with no network.** Download an album whose songs have lyrics, and
    leave out another album whose songs have lyrics too. Turn on Airplane Mode, open the app, and
    search a line of a downloaded song's lyrics. *Expect:* the song shows with that line and the
    lines around it within a few seconds, with no further typing, and playing it plays the
    downloaded copy; the Lyrics section says that some lyrics were not searched on this device.
    Write down how long the first search took.

#### On a plain-HTTP address

Needs no Safari or iPhone: any browser, from another machine than the server's. Open the server by
its plain `http://` address on the home network (not `localhost`, and not HTTPS), as many installs
are run. Sign in.

1. **Download says why it is unavailable.** Open an album, a playlist and an artist. *Expect:* on
   each page the Download button in the header is greyed out, with "Downloads can’t be kept for
   this library on this device." beneath it, because a browser gives a plain-HTTP page no Web Locks.
2. **The rest works while the server answers.** Browse, search, play a song and add one to the
   queue. *Expect:* all of it works as on an HTTPS address, read from the server. What a plain-HTTP
   address cannot give is anything offline: nothing is kept on the device, so the app does not open
   with the server stopped, and a change made and not yet sent when the page closes is lost.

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
the index build and of the downloads' work holds the worker. It is not part of `pnpm test`. It runs
in Chromium, in Chromium held to a quarter of one CPU as a phone's stand-in (Linux with systemd
only) and in WebKit, and takes about 9 minutes unthrottled and 15 throttled. It reads files that an ignored test in the
server crate writes into `target/catalog-scale` (about half an hour): the snapshot as the server
builds it (`device.db.gz`, its ETag in `sha256`, `device.db` inflated), the library's ID
(`library`), and gzipped feed pages (`changes/`):

```sh
cargo test --release -p jewelcase-server write_device_scale_files -- --ignored --nocapture
cd web && pnpm wasm && pnpm exec playwright test catalog-scale
```

`SCALE_PHASES` runs only the phases it names (`import`, `query`, `index`, `coverage`, `recipe`,
`catchUp`, `downloads`, `repair`, `unpin`, `extras`, `lyricSlice`, `lyricSearch`, `art`, `status`,
`lyrics`), such as `SCALE_PHASES=import,downloads`; every phase after `import` reads the file it
imports, but for `lyricSlice` and `lyrics`, the last, which make their own, and `status` leaves the
file reshaped to ordinary albums and artists. `-g "a quarter"` runs only the throttled browser.

The same files feed two native benchmarks of the shared queries' costs. One covers tag-filtered
pages, counted totals, leading pages and recipes from a large tag; the other the downloads'
statements (a reconcile, the next file, a sweep slice, the start repair's reads, the extras and art
queries and the status and usage reads, each with its median and slowest time). They need only the
files above and print their times without failing on a slow one:

```sh
cargo test --release -p jewelcase-catalog --lib page::bench -- --ignored --nocapture
cargo test --release -p jewelcase-catalog --lib downloads::bench -- --ignored --nocapture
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
