# Queue Design

## Overview
How an account's queue is represented and edited: the model, the shuffle, the state and every operation on it. It builds on [`requirements/queue.md`](../requirements/queue.md) and the shared core ([`general.md` §3](general.md#3-shared-core)); where it conflicts with [`requirements/`](../requirements/), the requirements win. Storage, the API and the web client are described where they are built; [§7](#7-where-it-is-built-and-what-is-not-yet) says which.

**The one idea: a queue is a few spans over frozen lists, so its state, storage and network cost grow with edits, not tracks.** An untouched 500,000-track queue is one span. Every rule lives in `crates/core`, which the server uses natively and the web client through WebAssembly, so every device and the server compute the same queue ([`requirements/queue.md` §7](../requirements/queue.md#7-across-devices), [`requirements/general.md` §3.5](../requirements/general.md#35-offline-parity)). No queue is bounded in length ([`requirements/general.md` §3.3](../requirements/general.md#33-the-host-is-the-limiter)), so counts and offsets are `u64`.

---

## 1. Model

A queue is a few **spans** over **views** of **frozen lists**:

- **A frozen list** holds the track IDs a collection resolved to. It never changes, so a scan cannot reshape a running queue, devices on different catalog versions cannot disagree about it, and it restores exactly as left ([`requirements/queue.md` §6](../requirements/queue.md#6-sessions)).
- **A view** is a list read as-is, the context's one shuffle, or a copy of some spans.
- **A span** means "positions `a..b` of this view".

The Manual Queue, the context and History are each a short list of spans or runs. Each edit splits at most a couple. Track IDs cross the network in lists, once per device per list, never in queue data.

**An account has one active queue and any number of kept ones** ([`requirements/queue.md` §6](../requirements/queue.md#6-sessions)).

- **Every device plays the active queue, and only it is edited.**
- **Starting a new context parks the active queue.** It is kept if it was adjusted ([§5](#5-queue-state)), Manual Queue and all, and deleted otherwise. The new queue starts with an empty Manual Queue: nothing carries over but the repeat mode, which survives a change of context ([`requirements/queue.md` §5](../requirements/queue.md#5-repeat--endless-play)).
- **A kept queue is a stored state.** A restore makes it active again, exactly as left: position, shuffle, repeat, Manual Queue and History.
- **Kept queues expire after 30 days of inactivity**, or when the user deletes them.
- **Its lists belong to the account**, so a kept queue and the active one share any list they both use.

## 2. Lists and sorting

A **list** is `{libraryId, hash, length, recipe?}`. A source names its list by that hash in a field called `list`, everywhere.

- **The hash** is SHA-256 over the track IDs in order, as 8-byte little-endian integers, in lowercase hex.
  - Only the server's hash names a list; it never takes one from a device. A device computes one for a list it rebuilt from its own catalog, and uses it only until the server names the list ([§7](#7-where-it-is-built-and-what-is-not-yet)).
  - It names the list everywhere: in queues, on the wire, in storage and in device caches. It must resist collisions, since devices trust it as the list's name.
- **The recipe** is how the list was made. It is not what plays; the hash is. It is kept so a device can rebuild the list from its own catalog ([§7](#7-where-it-is-built-and-what-is-not-yet)), and so the interface can say what is playing.

  | Recipe | Fields |
  |---|---|
  | `album` | `albumId`, `filters`, `sort`/`order` |
  | `artist` | `artistId`, `scope`/`artistCredit`, `filters`, `sort`/`order` |
  | `library` | `filters`, `sort`/`order` |
  | `search` | `q`, `filters`, `within`, and `sort` and `order` together or not at all |
  | `playlist` | `playlistId`, `version`, `filters`, `sort`/`order` |
  | `tracks` | none: the IDs the device sent |

  `sort` and `order` are `listTracks`' own, and `filters` is the API's `BrowseFilter`, so a client names a recipe as it names the view it shows. Only the tag filter (`tagAll`, `tagAny`) is supported, validated as the list endpoints do; a search narrows by tags as the search endpoint does. A search without a sort is in its ranking; with one, it is its Songs tab sorted, its matches sorted as that list sorts them. With `within`, it is the matches the container holds, as the search narrowed to it finds them. The core keeps them as given, so recipes compare exactly.

  The `playlist` recipe names the caller's own playlist. Its `sort` and `order` come together (a `sort` without an `order`, or the reverse, is refused, `422`) or are both left out for the playlist's own order. Its `sort` is `listTracks`' sort of the same name (`name`, `artist`, `album`, `releaseDate`, `duration`) or `addedToPlaylist`, when the playlist took the track, which only a playlist has, and its `order` is the other recipes' `order`. The server resolves the playlist at its current version and records that `version` in the stored recipe; a device never sends one. Only the caller's own playlist resolves: another account's, and one that does not exist, are the same `404`.
  Every recipe resolves exactly the rows its view pages in to the end under the same filter, so what a client starts or queues is what its page shows. That leaves out the caller's hidden tracks, as every view does ([`requirements/conventions.md` §8](../requirements/conventions.md#8-hidden-tracks)), so two users starting one album may resolve different lists, each named by its own hash; the `tracks` recipe is the device's own list and keeps what it sent. A track hidden after its list was resolved stays in the list. A device leaves its rows out of the rows and counts it shows: the worker reads Hidden Songs for each library a source plays from, again on each `hello`, keeps up with each hide the page shows, and asks the core which rows hold one: where each attached list holds a hidden track is found once for that list (`positionsHolding`, a scan of it), since a list never changes, and each change to the queue maps only those positions to rows (`holding`), so it costs what they number, not what the queue does. The player skips such a track as it comes up, learning it from the track's `hidden` or the page's own marks. A playlist's items resolve in key order, one row for each time it holds a track and one in place for a missing track, kept if they carry the filter's tags, then sorted by the core's comparator over the keys its page sorts by.
- **A queue's sources** are `{key, libraryId, list?: hash, length, recipe?}`. `list` is missing on a device only for a source with no recipe, until the server's answer names it. For a recipe the device fills `list` with the hash of the list it built, until the server confirms it or names another. Item `<key>.<p>` is position `p` of that list. A track listed twice is two positions, so two items ([`requirements/queue.md` §8](../requirements/queue.md#8-resilience)).

**The sort is part of the recipe.** Each combination of collection, filters, sort and direction is its own list.

- **Re-sorting a page never changes a playing queue.** Starting from a re-sorted view starts a new queue ([`requirements/conventions.md` §4.1](../requirements/conventions.md#41-track-lists)).
- **Every sort is deterministic** ([`general.md` §3](general.md#3-shared-core)). It compares the core's sort keys, ties end on the track ID and then on the position in the unsorted list, and unknown values sort last.
  - **One comparator, the core's** (`sort_rows`, `crates/core/src/sort.rs`). The web sorts a list it holds by it, through `core-wasm`, and the server sorts a playlist's rows by it, so a sort on the page and the recipe's resolve give one order. Descending reverses the value and its tie-breaks down to the track ID, but not the final position, and unknown values stay last. The `addedToPlaylist` sort ties end on the track ID like every other field.
- **If the server and a device disagree on an order, the hashes differ** and the device downloads the list, so it never plays a wrong order.
- **Sorts a device cannot reproduce always travel as lists:** personal-data sorts (`playCount`, `lastPlayed`, `top`) and the server's search ranking. Freezing them keeps "top tracks" from reshuffling under a playing queue.

## 3. Starting without waiting

**No start is ever waited on, online or offline.** The clicked track plays at once, and Up Next and Next work from every row the device already holds ([`requirements/performance.md`](../requirements/performance.md)).

**The core needs only lengths.**

- A source joins a queue with its length, and its list attaches later.
- Every edit works from lengths and positions: add, remove, move, jump, next, previous, shuffle, unshuffle and rewind. Track IDs are needed only to show or play a row.
- A row whose list has not arrived reads as not yet known, and the device fills it from what it holds. No edit waits for a list.
- **The player waits on a row only while it can learn it.** A row the device cannot learn, offline or because its fetch failed, is unavailable and skipped in place ([`requirements/conventions.md` §6](../requirements/conventions.md#6-availability)), so playback never stalls.

**A device fills a row from the first of these it has:**

1. the list, once attached;
2. a page of rows from the server, which names each row's item;
3. the rows its own view loaded, by list position, for a source it started or added. These fill only rows read straight from the list, never through the shuffle, since the server's list may differ from the device's.

An item's track never changes while the item exists, so a filled row stays right whatever else happens to the queue.

**Whole lists always download in the background**, so the queue plays offline ([`requirements/offline.md` §6](../requirements/offline.md#6-what-works-offline)). A client that cannot hold lists uses pages of rows alone.

## 4. Views, spans and the shuffle

| View | Item at position `p` | Stored as |
|---|---|---|
| `list(key)` | `<key>.<p>` | the source |
| `shuffle` | `base[π(p)]` | `{seed, base: [Span]}`, at most one per queue |
| `copy(key)` | position `p` across its spans, under the new identity `<key>.<p>` | `{key, of: [Span]}` |

**Spans:**

- **A span** is `{view, start, len}`, and is never empty. A span list keeps running lengths, so an index lookup is a search, not a walk.
- **A span names its view by key**, a source's or a copy's, or names the shuffle. So nothing is renumbered when a view is dropped.
- **Counts, offsets and running lengths are `u64`.** In JSON they stay plain numbers, exact to 2⁵³; wasm-bindgen hands them to JS as `f64`.

**Only the shuffled context reads through the shuffle.** Everything else records shuffled rows as the list positions they play: History's plays, rows moved into the Manual Queue, and copies. So at most one shuffle exists, and unshuffle drops it.

**Copies:**

- **One edit makes at most one copy**, under one device-minted key. A copy per run would make the device guess how many runs the server will find, and another device's edit can change that before the server applies this one.
- **Copies are flattened when made.** A span that points at another copy is replaced by the spans it covers, so a copy only points at sources.
- **Sources stay separate from copies.** An optimistic source has no hash until the server confirms it, so a copy reaches its list through the source's key.

**π is a seeded swap-or-not permutation** (Hoang, Morris and Rogaway, 2012). It is computed on demand and never built.

- **Rounds:** R = 6⌈log₂ m⌉ + 6: about 30 for a typical album, about 120 at 500,000.
- **Each round** takes a pivot `Kᵢ` in `0..m`, and position `x` pairs with `x' = (Kᵢ − x) mod m`. A coin flip on `max(x, x')`, keyed by `(seed, i)`, decides whether the pair swaps.
- **Keys and coins** come from SplitMix64, about 15 lines in the core.
- **π⁻¹** runs the same rounds in reverse. Either direction is O(R), well under a microsecond, with no cycle walking.
- **Memory is O(1) at any m.** The shuffled order is never built: with no bound on a queue, one edit could allocate gigabytes.
- **`(seed, m, R)` fix the permutation.** R is part of the saved format, and golden vectors pin native and WebAssembly parity ([`general.md` §3](general.md#3-shared-core)). The seed is a `u32`, chosen by the device so a shuffle works offline.

## 5. Queue state

```text
QueueState {
  sources:  [ { key, libraryId, list: hash, length, recipe? } ]
  copies:   [ { key, of: [Span] } ]            // flattened
  manual:   [Span]                             // the Manual Queue, in play order
  order:    [Span], cursor                     // the context, passed part included; cursor counts the passed rows
  current:  ItemId?
  history:  [ { first: playNo, span: Span } ]  // play runs, oldest first, newest 1,000 kept
  nextPlay: u64
  shuffle:  { seed, base: [Span] }?            // Up Next reads through it while shuffled
  repeat:   off | all | one
  adjusted: bool                               // decides whether a start keeps or deletes it
}
```

- **`adjusted`** is set by any add, remove or move, in Up Next or History, and is never cleared. Every device and the server set it alike.
  - Playback controls (Next, Previous, rewind, jumps), shuffle, repeat and endless play's additions leave it alone, so playing three albums in a row leaves nothing behind ([`requirements/queue.md` §6](../requirements/queue.md#6-sessions)).
  - Queueing anything sets it, so a queue the user queued into is always kept.
- **`cursor` counts the rows of `order` that are passed**, and nothing more. Up Next's context part is `order` from `cursor` on. Current is the last passed row only while a context item plays that was reached in order: while a Manual item plays, or after an unshuffle that leaves passed additions between the passed base rows and the cursor, it is not. A reader never infers current from the cursor.
- **Items** are what is queued: the Manual Queue, the context and current. An item's ID never changes while it is queued: through moves, shuffle, unshuffle and Repeat All.
- **Invariant: every item is in Up Next (`manual`, and `order` past the cursor) at most once, and in `order` at most once.** Edits, anchors and jumps name Up Next items, so a second place there would make them ambiguous.
  - **One item can hold two places.** A context track that Previous put back in the Manual Queue keeps its passed place in `order`, so Repeat All still plays it. No field records this: the item's ID is in `manual` and in `order` before the cursor.
  - Moving it within the Manual Queue keeps the passed place. Moving it into the context, or removing it, drops that place too, so a removed track is gone from later laps. Dropping a passed place moves the cursor back one.
  - The core's tests check the invariant after every edit.
- **Clean-up is eager, and in the core.** A source or copy nothing refers to is dropped in the same edit that let it go, with no stubs and no renumbering. "Refers to" means `current`, or a span in `manual`, `order`, the shuffle's base, a copy, or a History run. Every device and the server drop identically, and an edit naming an item of a dropped source is ignored, like any item that is gone.
- **Plays** are History's records.
  - Play #n, "item X played", is recorded when X stops being current: Next, track end, or a jump. Current is never a play.
  - `nextPlay` only counts up. Previous, rewind and removal leave gaps, so a number is never reused.
  - A **run** is consecutive plays of consecutive positions of one view: an album played straight through is one run. Plays are recorded past the shuffle, so each shuffled play is a run of its own.
  - An item may be queued while a past play of it is in History. That is why Repeat All needs no copies.
- **History keeps its newest 1,000 runs** (`HISTORY_RUNS`, a core constant, so every device trims exactly as the server does). That is at most about 100 KB of JSON: 60+ hours of shuffled listening, far more of albums.
- **History edits name `{play, item}` and act only if both match.** A device's play numbers are guesses until confirmed: replaying pending edits after another device's edit can give the same Next a different number. On a mismatch, remove and re-queue are ignored, and rewind fails with `play_gone`, so the device reverts and says so.

## 6. Operations

n items in the queue; s spans in the list edited; B spans in the shuffle's base; r History runs; k items named.

| Operation | What happens | Time |
|---|---|---|
| **Start** | `order: [list[0..len)]` with an empty Manual Queue, keeping the repeat mode. The queue it replaces is parked ([§1](#1-model)) | O(1) |
| **Add a collection** | Splice one span in at the anchor | O(s) |
| **Remove k items** | Find them in one sweep (below), then one pass over the spans, splitting those holding them, in ascending row order | O((s + k) log k) |
| **Move k items** | Remove, then splice in at the anchor. Shuffled rows moved into the Manual Queue go in as list positions, one span per consecutive stretch, joined once. Adds up to 2k + 1 spans: k splits where the rows left, up to k spans for the rows moved, and one split at the anchor | O((s + k) log k), plus π per shuffled row moved |
| **Next / track ends** | The Manual Queue's front becomes current if it has one, and otherwise the cursor moves +1. Append a play (extend the last run or start one) and trim History | O(1) amortised |
| **Previous** | See below | O(1); O(s) to find X |
| **Jump forward over k** | Everything ahead of the target becomes plays: Manual Queue items leave it (a two-place track keeps its passed place), and the cursor moves past context items. One run per span passed, or per item in a shuffle. Only the last 1,000 runs are computed | O(spans passed), or O(min(k, 1,000)) shuffled |
| **Shuffle** | Freeze the unplayed spans as the base. Up Next becomes `shuffle[0..m)`. With nothing left to play, it marks the next lap instead (below) | O(s) |
| **Unshuffle** | See below | O(s + B), plus π for each edit made while shuffled |
| **Repeat All restart** | `cursor = 0` over the same spans. No copy | O(1) |
| **Read Up Next row i** | Prefix-sum search to the span, then the view: a list reads directly, a shuffle runs π then the base walk, a copy reads its spans. The row's source or copy is found by key, a scan of the few sources and copies | O(log s), plus O(log B) and π shuffled |
| **Read History row i** | Walk the runs from the newest, subtracting each run's length, then read the row. Measured at 1.5 µs with 1,000 runs | O(r) |
| **Find an item by ID** | Compare keys down the Manual Queue's spans, then the context's: a scan, since the few sources make an index not worth its upkeep. In a shuffle: the base position, then π⁻¹. An edit naming k items, and the passed places of the Manual Queue rows it takes, finds them all in one sweep: the items sorted by key and position, each span binary-searches them. Measured: 370,000 scattered rows of a context in 370,000 pieces move to the Manual Queue in 0.10 s and are removed from it in 0.26 s | O(s); O(s + B) shuffled; k items O((s + B + k) log k + k·π) |
| **Remove a play** | Find its run by play number, split it | O(r) |
| **Re-queue a play** | A copy of that position goes to the front of Up Next, and the play leaves History | O(r + s) |
| **Rewind (click play #k)** | See below | O((r + s) log s), plus π shuffled |

**Previous leaves Up Next exactly as it was, with the old current at its front.** Pop the last play, of item X.

1. **The old current goes to the front of Up Next.** Back into the context by moving the cursor back one, if it is the context item just passed and the Manual Queue is empty (an album's usual case). Otherwise to the front of the Manual Queue, a context track keeping its passed place ([§5](#5-queue-state)).
2. **Then X becomes current**, unless X is in Up Next, checked after the old current has moved (after a Repeat All restart, an unshuffle, or an earlier Previous). Then a copy of the play, under the edit's `key`, is current, and X stays queued.

Never pull X out of Up Next instead: that drops it from the context and from every later Repeat All lap. Stepping back over missing tracks is a series of `previous` edits.

**Rewind is exactly Previous, repeated until play #k is current, as one edit.** The queue stays the same, #k plays, then everything heard after it in the order heard, then Up Next as it was: hear 1, 2, 3 (queued manually), 4, 5, rewind to 1, and 1, 2, 3, 4, 5 play again ([`requirements/queue.md` §2](../requirements/queue.md#2-the-queue-panel)).

- The core applies it in two phases with the same result as Previous play by play, so rewinding past a long jump is one step. A History run is consecutive positions of one view, not of `order`, so it can mix Manual and context plays or cross a restart; the phases split runs into pieces where needed.
- **Phase 1,** only if the Manual Queue starts empty: move the cursor back over the longest stretch, the old current and then the newest plays, that matches `order` read backwards from the cursor.
- **Phase 2:** the rest go to the front of the Manual Queue in the order heard, in pieces. Each heard run is cut along the positions Up Next still holds after phase 1: the Manual Queue, the context past the cursor (a shuffle's rows by π⁻¹), and the item that was playing. Those parts, which would otherwise put an item in Up Next twice, go into the one copy under the edit's `key`, flattened. Any other part is a span of its view, a context part keeping its passed places.
- Within an album that is just the cursor moving back: no copy, no new spans. At most one copy is made, and no copy at all when no heard position is still held. The copy has one span for each held stretch of a heard run, so it can have more than r + 1 spans when edits have fragmented Up Next.
- **Cost:** the walk back and the cut work on runs and spans through ordered maps, so O((r + s) log s) (340–383 µs with 1,000 runs), plus π for the shuffle rows named.

**Unshuffle never just replaces Up Next.** That would leave items played while shuffled in both the passed part and Up Next, and lose base items the shuffle skipped.

1. **Find the pivot:** the current item if it is in the base, and otherwise the latest passed base item. π of its shuffled position gives its base position j, or −1 if there is none.
2. **Rebuild `order` as** the spans passed before the shuffle, then the base in natural order minus items removed or moved out while shuffled, then context additions.
3. **Place the cursor just after base position j.** Base items before it count as passed, as when starting mid-album. Items after it are Up Next again, whether or not they played while shuffled.
4. **Context additions:** one still in Up Next goes back just before the natural place of the base row that followed it, so an album dropped at the end of a shuffled context stays at the end. If that row was removed, the next surviving one counts; with none, it goes at the end of the context. Consecutive additions stay together. Rows still ahead of the first shuffle row, and an addition whose follower is already passed, stay at the front of Up Next. One already passed stays passed, just ahead of the cursor in the order passed, so Repeat All still plays it.
5. **Moves:** moves within the context revert. Moves into the Manual Queue stay, and so do context tracks Previous put there: they are left out of the rebuilt Up Next. Such a two-place track whose base position falls after the pivot keeps a passed place just before the cursor, so Repeat All still plays it.

**Shuffling the next lap.** With nothing left to play in the context, shuffle has nothing to randomise, so it marks the next lap instead, as an empty base: at a Repeat All restart the whole context becomes the shuffle's base. The mark is the empty shuffle itself, so it works even if Repeat All was turned on after shuffle. Unshuffling before the restart leaves the lap as it was, and rows added meanwhile join the lap.

With no edits while shuffled, the state returns exactly to its pre-shuffle spans.

**Bounded costs.** Scattered edits fragment spans, each edited row adding one or two, so the state grows with what devices send. A move of k items adds up to 2k + 1 spans. Nothing else amplifies small edits: shuffle keeps one base, Repeat All adds nothing, and Previous and rewind add at most one copy.

## 7. Where it is built, and what is not yet

The rules above are `crates/core/src/queue`. The rest is built in these places:

- **The server** holds each account's active queue in memory, applies every edit in the order edits arrive, and saves changed accounts every second ([`database.md` §6](database.md#6-personal-data), `crates/server/src/queue`). Edits name items, never positions, and carry no base version, so none is refused for being stale. A device-minted `editId` makes a retry safe: it is the edit's idempotency key when the request sends no `Idempotency-Key`, so the stored answer of an applied edit (kept 8 days, in the database, `database.md` §6) is sent again to a repeat, which is not applied, however many edits or restarts come between. A start or an edit above 16 MiB (about 760,000 track IDs) is refused as `validation_failed`. Bodies are read so that none costs much more than a few times its size: a start's `context` and an edit are kept as raw JSON until their shape is known, track IDs are read straight into integers, and the items a `remove`, `move` or `removePlays` names are read one by one and must have a UUID key. A recipe, an anchor, and any edit but those and `add`, is refused over 4 KiB before it is parsed, since serde reads a tagged enum whole first. Measured at 16 MiB, a body peaks at 4× its size or less (an edit's text is freed once read), except an `add` of the shortest track IDs at about 6×. A start takes the active queue's repeat mode; a restore keeps the kept queue's own. The server replaces an add's `list` and `length` with its own and never takes a hash from a device.
- **The API** is [`api/openapi.yaml`](../api/openapi.yaml): the snapshot (`GET /me/queue`, with an `ETag` of `"<run>.<queueId>.<version>"`), starts and edits, lists by hash, pages of rows, and kept queues (`/me/queues`: the list, each one's state, restore and delete). The snapshot's shape is a stable public contract: it carries the state and each list's `list` hash and `length`, never tracks. The hash is `list` everywhere on the wire. Restoring or deleting the active queue is `409 queue_active`, the opposite of `queue_changed`, which means the edit named a queue that is not active.
- **Player state and plays follow the queue.** The player state and a progress report name the item, `<key>.<position>`, which the server accepts only if the account's active queue holds it. The item ID is stable. A play's `context` and `origin` are the device's, as sent: the server cannot tell the Manual Queue from the context for a play reported after the queue changed. A device reports `manual` for an item playing from the Manual Queue, which is one not in the context.
- **The web client** is a worker around the core ([`web.md`](web.md#queue-worker)).
- **The device builds lists itself.** A start or add of a recipe resolves on the device with the server's SQL (`crates/catalog`), is hashed by the core and attaches at once, and the server's list is downloaded only when its hash differs ([`web.md`](web.md#catalog-worker)). The device does not set the source's `recipe`: the server's snapshot does. A search recipe resolves on the device only when the app counts itself offline, since its ranking is the server's and building the index just to compare a hash would cost more than downloading the list. A source that is a list with no recipe stays missing on a device until the server answers.
- **Starts, edits, restores and deletes of kept queues go through the app's one log** (`web/src/lib/sync/mutations/queue.ts`, `web.md`, [The sync framework](web.md#the-sync-framework)), as every write the app makes does. Each is a mutation of the one `queue` scope, so the page's sender sends them strictly in the order they were made, with the log's backoff, its gate on being offline or working offline, and its wakes, and keeps them until the server has them, set aside after 20 answered failures or 7 days; nothing is sent while the device cannot reach the server, and nothing is tried again on a timer of the queue's own. The queue worker applies a start, edit or restore with the core at once, as before, and hands the mutation to the page through `postMessage`; the page's sender tells it what became of each, with the server's answer: a start's list hash and length, an edit's version and source, a restore's queue and the run of its `ETag`. An edit names the queue it was made on, and the server applies it only while that queue is active (`queue_changed` otherwise), so a start never drops the edits made on the queue it replaces: they are earlier in the scope, the server gets them first, and the start then parks that queue, kept if they adjusted it, exactly as online. Several starts made offline replay the same way. `superseded` is left for an edit the server refused because another queue had become active by the time it arrived, as when another device started one. An edit made on a queue whose start or restore is refused goes with it, and the one refusal said is the start's or restore's. A restore installs the kept queue's state the device holds at once, online or offline, as a start shows its queue at once, and the edits made on it go after it in the scope, so they reach the restored queue once the server has it; a restore the server refuses (the queue was deleted or expired meanwhile) is taken back with them and the server's queue fetched. The worker fetches the queue only once every mutation it gave the log is settled, and every start, edit and restore the log held as the app opened has left it, so the snapshot holds them, and asks again after a failed fetch only once the server is heard from (`hello`, or an answer). Deleting a kept queue is a mutation the worker logs; it leaves the list at once, and shows again if the server refuses it.
- **Kept queues are kept on the device** (`web.md`, *Kept queues*), so the queue's switcher lists them and a restore works with no connection ([`requirements/offline.md` §6](../requirements/offline.md#6-what-works-offline)). The device holds every kept queue's entry and state, and the lists they reference, in the user's database. Online it reads the server's list on `hello` and `queuesChanged`, which answers `304` to the tag of an unchanged list, and takes it as its own, fetching the state of each queue it lacks one for, one at a time, from `GET /me/queues/{queueId}`, which answers a kept queue as a restore would make it active, with its `position`, without restoring it. A queue the server no longer lists, as one inactive for 30 days, goes, and so, when the app opens, does one the device holds that was inactive for 30 days. A start or restore made on the device keeps the queue it replaces there at once by the server's rule, if it was adjusted, with the edits made on it and where playback was, so the switcher shows it while offline; the server's entry replaces it once listed, and its state is fetched again then, since the server's holds the edits as it applied them.
- **The queue survives closing the app offline.** The worker keeps one record for the account in the `queue` store of the user's database: the queue the server last confirmed, as its id, version, run, context and the state as the core writes it. It is written whenever that changes, never while a start made on the device is unanswered, so it holds nothing the server has not confirmed; lists are in the database's `lists` store under their hashes. A worker's first act, before it hears anything, is to show that record with the log's unsent starts and edits on top, in the order they were made, whichever tab made them: a start replaces the queue shown unless it is that queue, and an edit goes on the queue it was made on if that is the one shown; what a restore makes active is the server's, so the edits made on it show once it is fetched. A queue edited or started offline therefore reopens offline as it was left. These are shown, not taken over: a closed tab's mutations are sent by whichever page's sender adopts them (no queue lock remains). The queue is not fetched while any of them is still in the log, which the worker reads again whenever it would fetch (on `hello`, `queueEdit`, `queueReplaced` and each answer), so a queue started offline and reopened is never replaced by the one it replaced, and once the server has them the fetched queue holds them. A page's sender adopts a closed tab's mutations before it begins sending anything of its own after a wake, so a scope's mutations reach the server in order across tabs, and a request a wake overtook while it was failing is tried again at once rather than after its pause. Signing out or the server ending the session wipes the database, record and log with it, and a worker stops writing when told; the unsent count the logout prompt gives is the log's.

Not built yet:

- **Endless play.** Nothing adds tracks yet. When the server does, it mints UUID keys as a device does, and avoids re-selecting a played track by reading History's tracks from the lists it holds.
- **An index for finding an item** and a **resolve cache** wait until a measurement says they are needed. Finding is a scan of the spans, which stay few.

---

## 8. Decisions

| Decision | Why |
|---|---|
| **Span lists over views of frozen lists** | State, storage and network grow with edits, not tracks |
| **Lists are named by a server-only SHA-256, one per account** | Devices can trust a hash as a name, and no device can claim a list it did not send |
| **The sort is part of the recipe, and ends on the track ID** | A playing queue never reshuffles, and every device reproduces an order |
| **Swap-or-not shuffle, one at a time, read only by the context** | O(1) memory at any size; everything else records list positions |
| **Unshuffle rebuilds `order` and places the cursor after the pivot** | Turning shuffle off mid-album continues rather than jumping |
| **History is numbered runs, numbers never reused, and edits match `{play, item}`** | A stale edit changes nothing |
| **Rewind is Previous repeated, in one edit** | Going back never loses what was upcoming |
| **The core needs only lengths, and a row waits only while it can be learned** | Every start plays at once, and playback never stalls |
| **Clean-up is eager, with no stubs and no renumbering** | Every device and the server drop identically |
| **No reserved keys: every key is a device's, unique across sources and copies** | Spans find views by key |
| **No queue bound** | The host is the limiter ([`requirements/general.md` §3.3](../requirements/general.md#33-the-host-is-the-limiter)) |
| **Kept queues from the start, and nothing carries over** | A restore returns a queue exactly as left |
