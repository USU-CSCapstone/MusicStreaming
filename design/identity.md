# Track Identity Design

## Overview
How a file is bound to a track, how the same recording is recognised across encodes, and when one track takes over from another. This file turns the identity rules of [`requirements/scanning.md`](../requirements/scanning.md) ([§6](../requirements/scanning.md#6-track-identity), [§6.1](../requirements/scanning.md#61-takeover), [§7](../requirements/scanning.md#7-change-handling), [§8](../requirements/scanning.md#8-missing-files), [§9](../requirements/scanning.md#9-duplicates)) and [`requirements/tracks.md` §6](../requirements/tracks.md#6-classification--identifiers) into recipes, tables, rules and thresholds. It builds on [`scanning.md`](scanning.md) and [`database.md`](database.md); where it conflicts with [`requirements/`](../requirements/), the requirements win.

**Status: [§1](#1-local-identity-scanner), local identity, is built**, but for what it says of takeover: a file moved, renamed or retagged keeps its track, and [`scanning.md` §6](scanning.md#6-track-identity) and [§8](scanning.md#8-reconciliation-and-missing-files) say where it sits in the scan. The rest is the design the identity stack is building. Parts are marked as built here as they are.

The one thing this design exists to get right: **a join of two tracks needs audio evidence, and a wrong automatic join is worse than a missed one.** Everything else (tags, identifiers, paths) only chooses what to look at.

Matching a library to external services, and merging results across plugins, is deferred to its own design. This document covers local identity only.

---

## Vocabulary

- **Track**: one file, one row, one random ID. Unchanged: no ID changes format; what changes is how a file is bound to a row.
- **Audio key**: 16 bytes derived from a file's audio bytes alone. Equal keys mean the same encoded audio, whatever the tags, name or place.
- **Fingerprint**: a Chromaprint of the decoded audio. Matching fingerprints mean the same recording, whatever the encoding. The word is used for nothing else.
- **Identifier**: `(entity kind, scheme, value)` on a track, here always from the file's tags (`isrc`, `musicbrainz.recording`). Chooses which tracks to compare; never joins them.
- **Match key**: the core's fold of a title and its artists. Chooses which tracks to compare, as an identifier does.
- **Takeover**: a present track absorbing a missing track that is the same recording, so playlists, likes and history follow ([`requirements/scanning.md` §6.1](../requirements/scanning.md#61-takeover)).

## The Layers

| Layer | Computed by | When | Stored | Used for |
|---|---|---|---|---|
| Track ID | store | first sight | exists | everything a user owns points here |
| Audio key | scanner, stage 3 | every read | `tracks.audio_key`, `audio_key_version`; server only | moves and retags; exact duplicates; exact takeover |
| Tagged identifiers (`isrc`, `musicbrainz.recording`) | scanner | every read, and a backfill | `identifiers` rows, source `''` | candidate blocks; a second signal for takeover |
| Match keys (full credit, first artist) | core function | every read, and a backfill | `tracks.match_key`, `match_key_first`, `match_key_version` | candidate blocks; a second signal for takeover |
| Fingerprint | analysis sink | per decode | `track_fingerprints`; server only | likely duplicates; confident takeover |
| "These are the same" | link rules in the core | when asked | nothing | duplicate candidates, takeover pairs |

---

## 1. Local Identity (Scanner)

**Built**: the audio key and its version, stored on the track; analysis kept across a retag; binding by key at stage 4; displacement; the refused ID; what the scan remembers; and a track an exact copy has absorbed left out of the candidates (§2).

**Audio key, recipe 1.** A `[u8; 16]`, about 300 lines of safe Rust with no dependency on lofty (which keeps its audio offsets private), so the region locators are the project's own:

- FLAC with a non-zero STREAMINFO MD5: the first 16 bytes of SHA-256 over its own recipe tag, that MD5 and the audio region's length. No audio is read: the header and the metadata block headers give both. The length is there so a file cut short, or scanned while it was still arriving, does not share a key with the whole one.
- Otherwise (including a zero MD5): the first 16 bytes of SHA-256 over the recipe tag, the audio region's length, and a 64 KiB sample from the region's middle (the whole region when shorter).
- The audio region per container:

| Container | Region |
|---|---|
| MPEG, ADTS | from the first frame sync within a bounded window after any ID3v2 tags, to the start of ID3v1, APE, Lyrics3 or an appended ID3v2 tag at the tail |
| FLAC | the frames after the metadata blocks |
| MP4 | the `mdat` payload; a fragmented file (one with `moof`, `sidx` or more than one `mdat`) has no key |
| WAV, AIFF | the `data` chunk, `SSND` |
| Ogg | from the first page after the header packets end (3 for Vorbis, 2 for Opus) to the end of the file |

- Ogg: the length counts whole pages; the sample is page payloads only, from the first page at or after the sample offset whose CRC checks, taken within 96 KiB of the offset (that first page is read whole to check its CRC, even where it ends past them), so renumbered pages change nothing (retagging rewrites page headers). The header walk reads page headers only, of at most 4,096 pages: a comment header of 16 to 32 MB at the 4 to 8 KiB pages taggers write, so a cover of several MB keeps the key. For Opus the hash also takes the identification header packet (`OpusHead`): it holds the output gain a decoder applies, so a gain rewrite changes what is heard and must change the key.
- All arithmetic on sizes read from a file is checked. A file whose region cannot be located has no key (`None`): it is bound by path as today and never matched by content.
- A read costs at most 32 KiB of header reads (chunk, atom, block, ID3v2 and tail tag headers, STREAMINFO, `OpusHead`), which stop there: a walk that would read more gives no key. Beyond those, a file other than Ogg reads the 64 KiB sample and, for MPEG and ADTS, a 32 KiB window in which the first frame is looked for: 128 KiB in all. An Ogg file reads the headers of at most 4,096 pages (282 bytes each, about 1.1 MB) and a sample span of the 64 KiB sample, a 32 KiB window and one more page of at most 65,307 bytes: about 1.3 MB in all.

**Candidates and "gone".** For a file's key the store returns every track of the same library holding that key (`Store::with_key`), each with its root, path, size, mtime, missing mark and tie-break tags. The scanner, which owns file access, calls a candidate **gone** when:

- it is marked missing; or
- its root answers and its path is absent; or
- its root answers, the file at its path differs from the row in size or mtime, and that file's audio key is no longer the candidate's (the path now holds other audio, which is what makes a rename chain or swap resolve).

A candidate under a root that does not answer is never gone: an unmounted share is not a mass move ([§8 of the scanning design](scanning.md#8-reconciliation-and-missing-files)). A candidate this scan has already bound elsewhere is not a candidate. Nor is a track that an exact copy has absorbed (§2): its survivor holds the same audio and the users' places, so a file with that audio is the survivor's, or a new copy.

**Binding order at stage 4**, for a file that was read:

1. The row at this path holds this key: the same track (retagged or touched).
2. Otherwise a gone candidate exists: the file is that track, **moved**. With several, the one whose tags match (album, disc, track number, title) wins, then the one sharing the longest trailing path with the file (its name, then its parent folders), then the lowest ID.
3. Otherwise the row at this path holds another key or none: the same track with its audio replaced ([`requirements/scanning.md` §7](../requirements/scanning.md#7-change-handling)).
4. Otherwise a new track. A copy of a present file is a new track ([`requirements/scanning.md` §9](../requirements/scanning.md#9-duplicates)).

"The row at this path" excludes a row this scan has already moved away. The key goes before the path so that a rename chain cannot swap two tracks; the path tie-breaks are free and already in hand, where inodes are not stable across mergerfs, CIFS or a disk copy.

**Displacement.** A move onto a path another present row holds (a rename chain or swap) is applied by the store: before it writes a present row at a root and path, any other present row there goes missing where it stood, with its feed entry. The scanner never names the displaced row. Its own file binds it again by key when the walk reaches it; until then (at most a few batches) devices see it missing.

**What the scan remembers.** The track IDs it has moved, each with the path it moved to. It serves "each track is taken once". A row for one of them at any other path, in stage 2's per-folder read or either reconcile path, is stale, read before the move was flushed or before it was made: no file there binds it and nothing marks it missing, so a file renamed inside a folder larger than a batch, or moved to a folder walked before its old one, is not marked missing by its old name. A row at the path it moved to is not stale, so a later scope of the same scan that walks that folder again finds the file unchanged. It grows with the scan's moves, not with the library. The map is in memory: a scan stopped and resumed reads the store afresh, which holds every flushed move.

**The file index.** `tracks_file` stays the full `(root_id, path)` index, no longer unique, so `indexed_in` remains one ordered pass. A partial unique index over present rows (`tracks_present_file`) keeps the invariant that one present track holds a path. `indexed_in` returns, per file name, the present row, else the row most recently gone missing. A missing row returns by path, size and mtime only when no present row holds that path.

**An ID that is gone stays gone.** The upsert refuses a record naming a track ID that no longer exists (a scan batch that held a track while it was purged); the scan reads that file again as new on its next pass.

**Key version.** `tracks.audio_key_version` records the recipe. Stage 2 opens an unchanged file whose version is older and computes the key alone, as it rereads tags for a new tag type. That is also how every existing track gets its key.

**Analysis follows the audio.** Today any change of a file's size or mtime clears its analysis, so retagging a library would decode it again, hours to days on a Pi. With the key, a changed file keeps its loudness, peak, waveform, fingerprint and analyzer version when all three hold:

1. the stored key is not null and equals the new one;
2. the stored analysis measured something, which is to say the row holds an audio hash (a failed result stores none);
3. the same read changed a value that comes from the file's own tags: title, album, numbers, date, flags, labels, ISRC, identifiers, the file's own sort keys (title, artist, album artist, album; `TAG_COLUMNS`, which leaves out images, sidecars, paths, stamps and the codec's own figures, and so names `album_title` and not `album_id`, and neither `lyrics_kind`, which a sidecar can change, nor `tags_generation`).

The last clause is what makes the change a retag. A file whose bytes changed with its key and its tags the same was changed somewhere the key does not look, such as a download laid down at full size and filled in afterwards, and is analysed again, as is a `touch`. A null key on either side, or a failed result, falls back to today's rule, so a broken file replaced by a good copy is analysed again. Testing the hash, not the loudness, keeps the downloads' audio revision still: its rule keeps `audio_rev` only where a hash is stored, and a track analysed before that has a loudness and no hash, so it is analysed once more at its next change and holds a hash from then on.

**Known limits.** Two different files with equal size and mtime that swap paths are read as each other's replacement; a file moved and remuxed in one scan interval misses the key and is caught by takeover ([§10](#10-accepted-risks)). The rest:

- **Read order decides a replaced file beside its old audio.** When T's path holds new audio no track holds and T's old audio sits under another name, in one scan, the file read first takes T: the file at T's path keeps it as replaced audio ([`requirements/scanning.md` §7](../requirements/scanning.md#7-change-handling)) and the copy is new, or the copy takes it as moved ([§6](../requirements/scanning.md#6-track-identity)) and the file at T's path is new. Which is read first is walk order, by name within a folder.
- **A keyless file is not returned behind a move.** At a path whose present row this scan moved away, where an older missing row also sits, a file with no key is added, not returned.
- **A folder renamed by case alone, scanned without its parent, loses its tracks on a filesystem that ignores case.** With a scope of the new folder alone, nothing has marked the old folder's tracks missing, and a stat still finds each file under the old case, so the files are added as new tracks.

---

## 2. Fingerprints, Duplicates, Takeover

**Fingerprint.** A third sink on the analysis block stream ([`scanning.md` §12](scanning.md#12-analysis)): the existing mono downmix, clamped and converted to `i16`, fed to `rusty-chromaprint` with its default configuration at the file's native rate, the first 120 s (`FINGERPRINT_SECONDS`). Stored raw, little-endian `u32`s, in `track_fingerprints (track_id, library_id, analyzer_version, fingerprint)`: 3,792 bytes a track, about 1.9 GB at 500,000. `ANALYZER_VERSION` rises, so existing libraries fill in the background. A missing track keeps its fingerprint. A file that changed keeps its fingerprint, loudness and waveform when its audio key did not (a retag), and loses them until analysed again when it did ([§1](#1-local-identity-scanner)). The stored fingerprints serve comparison of tracks within one library; they are not `fpcalc`'s bit for bit and could not be sent to AcoustID as they are. **Built:** the sink, and the table `store_analysis` writes and the upsert keeps or drops with the analysis ([`database.md` §8](database.md#8-scanning-state)); nothing reads it yet.

**Same recording** (`same_recording`), true only when all hold:

- both fingerprints come from one analyzer version (lossy fingerprints compare only within one);
- both hold at least 60 values (about 10 s) and neither is flat (fewer than half its values distinct, which is what silence and near-silence give);
- the durations are within 7 s (`DURATION_TOLERANCE_MS`);
- the matched segments scoring under 4.0 (of 32 bits) cover at least 0.8 of the shorter fingerprint.

It accepts every re-encode, gain change and 2 s offset, and rejects unrelated pairs, a remix on the same beat, reprises, covers and silence ([§8](#8-measurements)). It does not match a speed or pitch change, and it treats an alternate mix as a different recording. **Built:** `same_recording` in the scanner, on two `Fingerprinted` values (fingerprint, analyzer version, duration), with the thresholds as `MATCH_SCORE_MAX`, `MATCH_COVERAGE_MIN` and `FINGERPRINT_MIN_VALUES`; coverage counts the union of the qualifying segments' items in the shorter fingerprint, and a match `rusty-chromaprint` refuses is no match. Nothing calls it yet.

**Duplicates** ([`requirements/scanning.md` §9](../requirements/scanning.md#9-duplicates), [`scanning.md` §14](scanning.md#14-duplicates)). A store function recomputes one library's report; a job runs it in the background. Kinds:

| Kind | Rule |
|---|---|
| `sameAudio` | present tracks sharing an audio key |
| `sameRecording` | present tracks in one candidate block (a shared identifier, or a shared match key) whose fingerprints are the same recording; reported as likely |
| `sameTags` | same title, artists, album, disc and track number |
| `albumTwice` | one album identity in two folders that are not its discs |

- A block of more than 32 tracks (`BLOCK_MAX`) is skipped: a value that common identifies nothing.
- A track appears once per kind; a pair already `sameAudio` is not also `sameRecording`.
- The report is written under a new run number in chunks of at most 500 rows, then `libraries.duplicates_run` is pointed at it and the old run is deleted in chunks, so readers always see a whole report and no write holds the database longer than a scan batch.
- A library is **dirty** when `libraries.identity_changed_at` is later than its last recompute. The writers that change what the report reads set it once per transaction: a scan batch that changed a track (an empty or unchanged batch sets nothing), a stored analysis that changed the track's fingerprint (stored, replaced or removed; the same one again sets nothing), the backfill, an absorb.
- The job recomputes a dirty library when no scan of it is running and either its analysis queue is empty or an hour has passed since the last recompute.

**Built:** `db::duplicates::recompute(db, library, stop)`, the four kinds as [`scanning.md` §14](scanning.md#14-duplicates) gives them, with `BLOCK_MAX = 32`; `sameRecording` groups are the connected components of fingerprint matches between classes of one audio, so a track is in one at most; `albumTwice` counts an album in two places when two of them hold one disc, a folder named as a disc (`CD1`, `Disc 2`) counting as the folder above it. The report records the `identity_changed_at` its first read saw (`libraries.duplicates_as_of`), and `db::duplicates::status` says whether a library is dirty by comparing that stamp, never a clock. `db::duplicates::groups` pages one run, which `adminListDuplicates` serves to admins ([`scanning.md` §14](scanning.md#14-duplicates)). `db::duplicates::due(conn, library, now)` says when the job runs it, and the job is built (§5).

**Takeover pairs.** A missing track M and a present track N of one library are a pair when M is **settled missing** and one evidence holds:

| Evidence | Rule | In `automatic` mode |
|---|---|---|
| `sameAudio` | equal audio keys | a replacement is joined; a kept copy is joined once M has been missing 30 days |
| `sameRecording` | fingerprints are the same recording, and they share an identifier or a match key | a replacement is joined; a kept copy always waits for an admin |
| `sameTags` | equal title, artists, album, disc and track number, durations within 7 s, and neither stronger evidence available | always waits for an admin |

`sameTags` exists for tracks that went missing before audio keys did; tags alone never join automatically.

- **Settled missing:** every active root of the library (`removed_at IS NULL`) has completed a whole scan that started after M went missing (`library_roots.walked_at`, the test the 30-day purge already uses; [`database.md` §9](database.md#9-retention)). A track a running scan has just marked missing is never paired, so a folder rename in a library full of MP3/FLAC twins still resolves as moves. A scan of the folders that changed is not enough: a file moved elsewhere could be joined to a twin before its new folder is read.
- **The confirming scan.** The watcher's scans cover folders, and only a whole scan settles, which left to the schedule can be a day away. So the takeover job asks for one: when a track has gone missing since its last request, is not settled, and has a present track sharing its audio key, an identifier or a match key, and the library's scans have been quiet for five minutes (`SETTLE_QUIET_MS`), it requests a whole-library scan as the schedule does (`libraries.takeover_scan_at` stops a loop). One request per batch of newly missing tracks: a scan that is suspended or leaves them unsettled is not asked for again, and the schedule remains the fallback. An unchanged library costs that scan a listing and a stat per file.
- **One to one:** for `sameAudio` and `sameRecording`, M has no other candidate N at that evidence level, nor N another M; otherwise nothing is recorded. For `sameTags`, which only ever proposes, every candidate is recorded as pending and accepting one removes the others.
- **Replacement or kept copy.** N is a **replacement** when it was added at or after the start of the scan that marked M missing (the latest scan of the library that started at or before M's `missing_since`; when no such scan row remains, `added_at >= missing_since`). N is also a replacement when it holds M's audio key and was added within 7 days before M went missing (`RECENT_COPY_DAYS`): copying files to a new place and deleting the originals a little later is a reorganisation, and the watcher reads the copies within seconds of their arrival. Otherwise N is a **kept copy**: it was already in the library.
- **Modes:** `libraries.takeover` is `automatic` (the default) or `confirm` ([`requirements/scanning.md` §6.1](../requirements/scanning.md#61-takeover)). In `confirm` every pair waits. In `automatic`, a replacement joins as soon as M is settled missing. A kept copy with the same audio joins only once M has been missing 30 days by the purge's own test (`missing_since < min(now, walked_at) - 30 days`, for every active root); until then the pair is pending and an admin may accept it sooner. A kept copy matched by fingerprint never joins without an admin: deleting one of two near-twins already in the library (a studio and a live take, a clean and an explicit version) is where a fingerprint is most likely to be wrong and nobody is watching. So a sub-folder mount that is away, or a folder moved out and back, comes back by path with nothing lost ([`requirements/scanning.md` §8](../requirements/scanning.md#8-missing-files)), unless it stays away as long as an unreferenced track would take to be purged.
- **`track_takeovers (id, library_id, missing_track_id, present_track_id, evidence, status, found_at, decided_at)`** holds every pair: `pending`, `rejected` or `done`. A rejected pair is never proposed again: its row lives while both tracks exist. A `done` row lives as long as its surviving track: it is what an undo starts from while the absorbed track's row lasts, and the redirect below after. An admin can accept every pending pair of one evidence at once; a missing track with more than one candidate is left to be chosen by hand.
- `db::takeovers::{find_pairs, decide, list, set_mode, resolve}` and `db::absorb::{absorb, is_replacement, undo}` are the store's entry points.

**Absorb.** N survives, because live state (players, queues, downloads) points at it, and a late write naming a missing track is rarer than one naming a live one. In one transaction, per user, through the write path a user's own edit takes (`jewelcase_catalog::mutate::Writer` and the server's recording of its effects):

| What M had | What happens | Built |
|---|---|---|
| Playlist items | re-pointed to N in place; playlist counts, durations, artwork keys and versions follow; account-feed entries written | yes |
| A like (Liked Songs) | moves to N, unless that user hid N or already likes N | yes |
| A hide | moves to N only when N is a replacement (above); otherwise dropped, so the copy a user kept is not hidden by the copy they removed | yes |
| Plays | re-pointed to N (`plays_by_track` index), in chunks after the join's own transaction; snapshots untouched | yes |
| `mark_events` | left as they are; what N gains is recorded as new marks, as a user's own like or hide would be | yes |
| Identifier rows, fingerprint and catalog rows of M | stay with M, whose row stays; N has its own | yes |
| Queue lists, `recent_searches.selected_id` | keep the dead ID, as for a purged track | yes (nothing touches them) |
| `done` takeovers that led to M, and those tracks' `replaced_by` | re-pointed to N, so a redirect is always one hop | not yet (with `track_takeovers`) |

N takes the earlier `added_at`. **M's row stays**: still missing, naming N in `tracks.replaced_by`, with `replaced_exact` set when both hold one audio key (it means something only while `replaced_by` is set), and an update in the library feed, not a removal. It is an ordinary missing track from then on, rather than a hidden tombstone, so no listing needs a third state: shown unavailable wherever a missing track is, never paired again while it names a survivor, and removed by the usual purge of a missing track no playlist holds, though never sooner than 7 days after its join (`UNDO_DAYS`), since a kept copy joins a track that has already been missing 30. If its file returns it is present again as itself and names no survivor: by its own path always, and by a move too unless the join was exact, since an exactly replaced track is left out of the scanner's candidates so that a move of the survivor's file is never taken for it (a trigger clears both columns whenever `missing_since` is cleared). What moved stays moved unless the join is undone.

**Built:** `db::absorb::{absorb, is_replacement}` and `RECENT_COPY_DAYS = 7`, with `tracks.replaced_by`, `replaced_exact`, the trigger and `plays_by_track` (`0023_absorb.sql`), and `Store::with_key` leaving out an exactly replaced track. `absorb(db, library, missing, present)` is refused, writing nothing, unless `missing` is a missing track of the library and `present` a present one. In one write transaction it reads whether N is a replacement before N takes the earlier `added_at`, then, for each user with an item or a hide of M, in ID order, runs `Writer::repoint(M, N, Places::All { replacement })` with the server's recording of its effects (`db::effects::record_absorbed`): every account-feed row a user's own edit would write, so devices converge, and a mark for each like or hide N gains, but none for what M lost, whose marks stay. Then both tracks' library-feed upserts, and `identity_changed_at` as a scan batch moves it (`MAX(identity_changed_at + 1, now)`). The plays follow in chunks of their own (below). It returns what each user's re-point did and how many plays moved. `is_replacement` reads the latest `scans.started_at` at or before `missing_since` (one range of `scans_by_created`, bounded by the scans the 30-day retention keeps). Nothing calls `absorb` yet: takeover does. The join announces nothing on the realtime socket: devices learn of it from the feeds, whose heads move as for any write. The record and undo are built (below); the columns on devices are not yet.

**The record and undo.** The absorb writes what it did into `absorbed_moves (track_id, kind, a, b, at)`, keyed by M. Kinds:

| Kind | `a`, `b`, `at` | Built |
|---|---|---|
| `item` | playlist, item key, its `added_at` | yes |
| `like_dropped` | playlist, item key, its `added_at` | yes |
| `hide_moved`, `hide_dropped` | user, 0, its `hidden_at` | yes |
| `play` | user, play ID | yes |
| `redirect` | an earlier absorbed track | not yet (with `track_takeovers`) |
| `added_at` | 0, 0, N's own | yes |
| `plays_to`, `plays_back` | the survivor, 0: plays still to move to it, or back from it | yes |

A row per play is what lets a chain of joins be undone in any order. The record goes when M's row does, and a second absorb of M replaces it. While it exists an admin can undo the join: every recorded item that still exists and still points at the survivor goes back to M, dropped likes and hides are given back with their times, a moved hide leaves the survivor when it still carries the recorded time, plays return, N's `added_at` is restored, and the pair is left `rejected`, so it is never proposed again. What a user changed since is left alone: a removed item is not re-created, and a like or hide a user gave the survivor themselves stays. Undo goes through the same per-user write path as the join, so devices follow it as they follow any edit. Once M's row is purged the join is permanent.

**Built:** the record and `db::absorb::undo` (`0024_absorbed_moves.sql`), but for `redirect` rows and the pair's status, which come with `track_takeovers`. `absorbed_moves` is keyed `(track_id, kind, a, b)`, `WITHOUT ROWID`, and goes with M's row (`ON DELETE CASCADE`); its rows are M's library's through M. `absorb` deletes any earlier record of M and N's own record, then writes, in the join's transaction, a row for each item each user's re-point moved (a like that moved among them) and each like it dropped, each with the item's `added_at`, each hide it moved or dropped with its `hidden_at`, N's own `added_at`, and, when M has plays, a `plays_to` row naming N. N's record goes because a track that came back and now absorbs its old survivor takes back what its own join moved. The record names no survivor, since a redirect can change it, so for now N's whole record goes, whichever join it was of; the takeover rows (`track_takeovers`) narrow that to the record of N's join into M. `undo(db, library, absorbed, survivor)` is refused, writing nothing, unless `absorbed` is a track of the library with the record of a join (its `added_at` row, which every join writes and an undo deletes at once) and `survivor` another track of it; `absorbed` may be missing still or present again. In one write transaction, for each user the record names, in ID order:

| Recorded | What an undo does | What it leaves |
|---|---|---|
| `item` | `Writer::repoint(survivor, absorbed, Places::Only)` with the items that still hold `survivor` under their key and `added_at`, so each playlist's totals, artwork and version follow, with its account-feed rows | an item removed, or given another key by an edit (a move can), and items added since |
| `item` in Liked Songs (a moved like) | goes back as any item, by the like rule: dropped instead if the user likes or hid `absorbed` since | a like the user gave `survivor` themselves, which is no recorded item |
| `like_dropped` | an item of `absorbed` at its key with its `added_at`, or just after an item that took the key since, where its time puts it; Liked Songs moves on as for a like | nothing given when the user likes or hid `absorbed` since, their Liked Songs is gone, or no key is left after the taker |
| `hide_moved` | leaves `survivor` when that hide still carries the recorded `hidden_at`, and goes to `absorbed` with it | `survivor`'s hide at another time, which the user gave it since; nothing when the user likes or hid `absorbed` since |
| `hide_dropped` | given back to `absorbed` with its `hidden_at` | `survivor`'s own hide; nothing when the user likes or hid `absorbed` since |
| either hide, of a deleted account | nothing: the account's deletion empties its hides and plays from every record, and an undo passes over a hide whose user is gone or being deleted | |
| `play` | back to `absorbed` while it still names `survivor`, one update by its key each, in chunks after the undo's own transaction (below) | plays made since |
| `added_at` | `survivor` has its own back while it still carries `absorbed`'s | a time something since gave it |

Then the record is deleted but for its `play` rows, a `plays_back` row naming `survivor` is written when there are any, `absorbed` names no survivor, both tracks are upserts in the library feed, and `identity_changed_at` moves on as the join moved it (`MAX(identity_changed_at + 1, now)`). Every like and hide an undo changes is a mark, as the user's own would be (`db::effects::record`): what `survivor` loses withdraws the mark the join wrote for it, which a plugin would otherwise keep, and what `absorbed` has back is marked after it, so a plugin that keeps one state for the recording the two share ends where the user is. The join holds back only `absorbed`'s losses, whose marks stay as they were; the outbox is appended to either way, never rewritten. It returns, for each user, what the re-point back did, where each dropped like went, and the hide given back, with how many plays went back.

**Plays move in chunks.** A track's plays may number thousands, each on a page of its own, so they move after the join's or the undo's own transaction, in transactions of at most 500 (`PLAYS_CHUNK`), each holding the writer less than a scan batch; meanwhile some plays still count under the track they are leaving. `db::absorb::move_plays(db, library, limit)` moves up to `limit` and says whether any are left, from durable state alone: a `plays_to` row moves M's plays to the survivor it names, writing a `play` row for each in the same chunk, while M still names that survivor in `replaced_by`, so once M's file returns, or its row goes, the plays not yet moved stay with it and those moved stay moved, written down; a `plays_back` row moves the recorded plays back from the survivor it names while they still name it, deleting each `play` row as it goes. Each row goes once nothing is left for it. `absorb` and `undo` first finish what earlier ones left in the library, then call it on their own track until done, so after either returns its plays are where they belong. While any plays of a library are moving, a join or an undo there is refused, so a play is never moved twice or lost between two of them, and a second undo of a track whose plays are still going back finds no `added_at` row and is refused. A move a stop or a crash leaves unfinished is finished on a later call: the takeover job must call `move_plays` on each pass, as a caller of `absorb` (`absorbed_moves_pending`, a partial index over the `plays_to` and `plays_back` rows alone, makes a library with nothing to move one read of an empty range). Nothing crosses libraries: each row is read with its track's library, and each play moved by its library as well as its key.

**Measured:** absorbing a track with 10,000 plays spread through a table of 500,000 took 22 writes, the join's own and 21 chunks, 120 ms in all, the longest 9.5 ms (p50 3.4 ms), and its undo 22 writes, 112 ms, the longest 8.8 ms, where the same library's scan batches took 13 ms at the median and 27 ms at most (laptop, release build, 20,000-track library, `absorb_bench`). In one transaction, before the plays moved in chunks, the join held the writer 185–195 ms.

**Late writes follow.** A device that was offline may send a write naming M after the join. Every write that names a track resolves it before it acts when the track is unknown, or is missing and names a survivor: through `tracks.replaced_by` while M's row lasts and through `track_takeovers` (`done`, same library) after. So it lands on N: the play report; like, unlike, hide and unhide; the `track` arm of `playables::expand` (playlist add, playlist create with items, the playlist duplicates check); a recent search's selection. What the server announces afterwards names N. A queue start or add is the one exception: a device files its own list under the hash the server answers, so the server must store the list as sent. There the absorbed ID counts as a known track, whether its row lasts or not, and the entry is left naming it, like one in a list already stored. A play begun on M before the join still ends. Realtime player commands carry no track ID, and plugins have no call that writes a play or a mark.

**Devices follow.** `replaced_by` and `replaced_exact` travel to devices with the rest of the track. A download reached through a playlist, album, artist or library pin already follows a join, since the pin reaches the survivor at the sync that delivers it. Two things do not, and the device's download reconcile gains them: a `track` pin on an absorbed track moves to its survivor (and back, if the join is undone); and when the join was exact, the survivor takes the file the device already holds, copied on the device to the survivor's place (a file's place is a shard of its track's ID, so it is a copy and a removal), so a library reorganised by copying is not downloaded again. A device that is offline never sees the join and keeps playing what it holds. One that first syncs after M's row is purged finds the pin gone, as for any purged track.

---

## 3. Identifiers and Match Keys

**Storage.** `identifiers (library_id, entity_kind, entity_id, scheme, value, source)`, `WITHOUT ROWID`, primary key in that order, with an index on `(library_id, entity_kind, scheme, value)`. The scanner's tags are the only source so far, written at scan time and by the backfill, and `source` is `''`. The key has room for other sources, so a later design can add what plugins assert without rebuilding the table; any column it needs for that it adds then. Every row is a track's: `entity_kind` is in the key for albums and artists, which bring their own kinds and delete triggers. A track's rows go with it (trigger) and with their library (cascade). The scanner writes a track's `isrc` and `musicbrainz.recording` from its tags in the same upsert, in canonical form, and only recording-level identifiers: a release-level one on a track would chain a recording's albums. `tracks.isrc` stays as the tag column the API and plugins already read.

**Backfill.** Tracks indexed before this work get their identifier rows and match keys from a chunked background pass over rows whose `match_key_version` is below the current one, computed from stored columns without opening a file. The same pass serves a later change of the match-key recipe. **Built:** `db::identifiers::backfill(db, library, limit, stop) -> Result<usize, DbError>` refreshes up to `limit` such tracks, a missing one included, through `refresh_track`, and returns how many (0 means done). Each chunk of at most 500 is one transaction, `stop` is asked between chunks, and a refreshed track leaves the queue, so a stopped pass resumes where it was. The queue is one seek of `tracks_unkeyed`, ordered by `(match_key_version, id)` so the index returns it in order with no sort. A chunk that changed a track's rows or keys stamps `identity_changed_at` once (`MAX(old + 1, now)`, so it always rises); one that only moved versions does not. It writes no feed entry. A pass with nothing left is one read and no write transaction.

**What they are for.** Choosing which tracks to compare (the duplicate report's candidate blocks) and a second signal beside a fingerprint match (takeover). No identifier and no match key joins two tracks by itself, because none is one-to-one with a recording: duplicates and takeover both require audio evidence as well.

**Canonical form.** `isrc` is uppercase with hyphens and spaces removed, and must then be two letters, three letters or digits, and seven digits. `musicbrainz.recording` is a lowercase UUID. A malformed tag value makes no row, so a junk value (a barcode in the ISRC tag) cannot block or pair tracks. One core function (`canonical_identifier`) holds the rule, so a later writer of these schemes meets the scanner on one spelling.

**Core functions** (`crates/core/src/identity.rs`, pure, shared with clients):

- **Built:** `canonical_identifier`, `match_keys(title, artists) -> MatchKeys { full, first_artist }`, `MatchKeys::shares`, `durations_agree`, `MATCH_KEY_VERSION = 1` and `DURATION_TOLERANCE_MS = 7_000`. It builds on `crates/core/src/fold.rs` (`fold_accents`, `strip_article`, `collapse_spaces`).
- `match_keys(title, artists)` folds in these steps, in order:

| Step | Rule | Example |
|---|---|---|
| Accents and case | `fold_accents`: lowercase, diacritics dropped; marks that spell a letter of another script kept | `Café` gives `cafe` |
| `feat.` clause | Title and each artist. `feat.`, `ft.` or `featuring` as a whole word, in a bracket or bare after the name. A bare clause runs to the next bracket or the end. A name that opens with the word is kept. In an artist a bare clause needs the dot (`feat.`, `ft.`) or is `featuring`; a bracketed one follows the title rule | `Song (feat. B)`, `Song feat. B` give `song`; artist `A feat. B` gives `a`; `Feather`, `Little Feat & B` and artist `A ft B` are kept |
| Named noise | Title only. `remaster…` (with a year, `digitally` or `version`), `album version`, `explicit`, `bonus track`, `deluxe…` (`edition`, `version`), as a whole `( … )` or `[ … ]` group or a whole ` - …` suffix | `- 2009 Remaster`, `(Remastered 2011)`, `[Explicit]` dropped |
| Everything else kept | Any other bracket or suffix, and a noise word beside other words | `(Live)`, `(Taylor's Version)`, `Pt. 2`, `(Live, Remastered 2011)` kept |
| Leading article | `the`, `a`, `an`, from the title and from each artist, unless it is all of it | `The Beatles` gives `beatles` |
| Letters and digits | Anything else goes, except a combining mark right after a kept character, so Indic and Japanese text stays whole. No transliteration | `AC/DC` gives `acdc`; `नमस्ते` is unchanged |

- The keys: `full` is the folded title, a space, then every folded artist, sorted and without repeats, each separated by a space (artist order in the tags does not matter). `first_artist` is the title and the first artist as the tags list them. A folded part holds no space, so the space cannot be made by the folding and `ab` by `c` never equals `a` by `bc`. An empty folded title, or no artist left after folding, gives `None` for both keys. Duration is never in a key.
- `MatchKeys::shares(&other) -> bool`: `full` equal on both sides, or `first_artist` equal on both. A `None` shares nothing, so two keyless tracks do not share.
- `durations_agree(a, b, tolerance_ms) -> bool`: true when either is unknown, else the difference is at most the tolerance. Duration is compared numerically, never baked into a key, which would split near-equal durations.
- `canonical_identifier(scheme, value) -> Option<Cow<str>>`: the canonical form above; the value unchanged for any other scheme; none for a malformed `isrc` or `musicbrainz.recording`. Surrounding whitespace is trimmed for those two schemes, and the value is borrowed when already canonical.

**External matching is deferred.** How plugins attach a service's IDs to tracks, how a plugin matches a library to a service, and how results from several sources merge belong to a separate design. It builds on the stable track IDs, the `identifiers` table and the match keys here.

---

## 4. Admin Surface

- `Scan` gains `moved`, shown in the Libraries page's scan summary.
- `GET /admin/libraries/{libraryId}/duplicates`: groups by kind, paged; each member a track summary with its path relative to its root.
- `GET /admin/libraries/{libraryId}/takeovers`: the mode, pending pairs and recent joins. `PUT …/takeovers/mode`. `POST …/takeovers/{takeoverId}` with `accept`, `reject` or `undo`. `POST …/takeovers/accept` with an evidence kind accepts every unambiguous pending pair of it, at most 500 a call.
- All under the existing `/admin` gate: a non-admin gets `403` from the gate before a handler runs, an unknown library `404`. Paths and fingerprints never reach a non-admin ([`requirements/general.md` §3.7](../requirements/general.md#37-payloads-carry-only-what-the-client-needs)). Every query carries `library_id` ([`requirements/general.md` §3.6](../requirements/general.md#36-libraries-are-the-isolation-boundary)).

## 5. Jobs

Three background jobs join the list the server builds in `crates/server/src/scanning.rs` (`Job::new(library, idle, pass)`): the backfill, duplicates, takeover. Each:

- holds its own single-flight guard, since the pool may run one job's pass on several threads;
- does one bounded chunk per pass and honours `stop`, since a pool thread is a decode slot;
- yields by checking inside the pass (duplicates and takeover do nothing while a scan of the library runs);
- starts no work of another kind, with one exception: the takeover job may request the confirming scan (§2);
- waits 5 s when idle, a constant like the placeholder job's: an idle pass is one indexed read, so the end-to-end server needs no special setting.

**Built: the backfill job.** `crates/server/src/scanning/backfill.rs`; `Scanning::start` pushes one `Backfill::new(db).job(library)` per library beside the analyzer's and placeholders' (so three jobs a library). Its guard is an `AtomicBool` taken with a swap at the start of a pass and released by a drop guard, even on a panic; a pass that finds it taken returns an empty report, which is idle. A pass is one `PASS_LIMIT` of 500 tracks, one chunk of `backfill`, asking `stop` before it; it reports the tracks refreshed as `done`, so a pass that did work runs again at once (the pool makes its job due at once, even when a sibling pass that lost the guard reported idle meanwhile) and the job ends its queue with one idle read. It waits 5 s (`IDLE`) when idle. It does not yield to a scan of the library: it writes only `match_key*` and `identifiers` rows of tracks below the current version, in short transactions behind the writer's FIFO, and a scan batch refreshes the tracks it writes itself. A database error is logged and backs the job off, never panics the pool, and the tracks are tried again after the wait. The takeover job is not yet built.

**Built: the duplicates job.** `crates/server/src/scanning/duplicates.rs`; `Scanning::start` pushes one `Duplicates::new(db).job(library)` per library (four jobs a library). The guard is the backfill's, and here it is what keeps two recomputes of one library from colliding on their run number ([`scanning.md` §14](scanning.md#14-duplicates)). A pass asks `db::duplicates::due(conn, library, now)`, which is false for a clean library, then for one with a scan queued or running (`scans_unfinished`), and for a dirty one with a non-empty analysis queue (`tracks_unanalyzed`, one seek) is true only when an hour has passed since `duplicates_computed_at` (`BUSY_INTERVAL_MS`); a library with no report yet counts as an hour past. Each question is one indexed read asked only when the one before says yes, so an idle pass is one read of the library's row. A due pass runs `recompute` with the pool's stop, and reports `done` when it swapped a report in, so a library that changed again meanwhile is checked at once; a recompute that was stopped, and a database error, back the job off for 5 s (`IDLE`), like an idle pass. It runs at the pool's one priority, the lowest the pool offers (its threads lower their own), and never delays a scan: it does nothing while one of the library is unfinished and writes at most 500 rows a transaction behind the writer's FIFO.

---

## 6. Precedents

| Sub-problem | Chosen | Proven by | Rejected, and why |
|---|---|---|---|
| Identity across moves and retags | Keep the row ID; bind a file to its row by a **tag-independent audio key** computed at stage 3 (FLAC's own STREAMINFO MD5, else a hash of the audio region's length and a sample from its middle) | Audio::Scan `audio_md5` (the Lyrion/LMS scanner library), Roon ("file signatures computed on audio content"), Navidrome's missing-track pairing with its one-to-one rule | Tag-derived IDs (Navidrome's own docs: "retagging and moving files cannot be done in the same scan"); inodes (unstable on mergerfs, CIFS, after a disk copy); whole-file hashing at scan time (cold-scan budget); `symphonia` packet hashing (MPL, large, parses in-process what the project decodes out of process) |
| Same recording across encodes | **Chromaprint** fingerprint from the existing analysis decode, via `rusty-chromaprint`, compared only inside candidate blocks | AcoustID server, czkawka, beets `chroma` | libchromaprint (LGPL, native linking), `ffmpeg -f chromaprint` (absent from most builds), Olaf and Panako (AGPL), neural fingerprints (GPU), pairwise comparison of everything (about 41 days at 500,000 tracks) |
| Identifiers from tags | **`(entity kind, scheme, value)` rows**, written by the scanner from a file's tags, compared by equality only | Harmony, Wikidata external IDs, Picard | A core that understands each scheme |
| Which tracks to compare when no identifier is shared | A **normalised title-and-artist key computed by the core**, used only to choose candidates, with a numeric duration check | ListenBrainz's production mapper (equality on a folded key; its fuzzy stage is disabled) | Scored fuzzy matching in the core; comparing every pair |

Path or tag identity fails the requirement outright, and no identifier or tag joins two tracks by itself: every join needs audio evidence.

## 7. Edge Cases

| Case | How the design handles it |
|---|---|
| A content key is shared by copies and can never be unique | A key binds only to a track whose file is gone (§1) |
| A move read before its old path is reconciled looks like a copy | The candidate's old path is checked when the key matches, behind the root-answers check |
| A vanished path under a root that stopped answering is not a move | A candidate under an unanswering root is never gone |
| Path-before-content binding swaps tracks in a rename chain | Key first; "gone" includes a path that now holds other audio; scenarios for both chain orders and a swap |
| Reconcile marks a just-moved track missing from its stale folder rows | The scan's set of moved tracks, consulted by both reconcile paths |
| Ogg page headers change on retag (page numbers, CRCs) | Payload bytes only; the key held across measured retags |
| FLAC MD5 may be zero | Falls back to sampling |
| lofty keeps its audio offsets private | The scanner's own region locators |
| Sizes read from a file can overflow | Checked arithmetic; named malformed cases; no key rather than a guess |
| Key lookups must stay inside one library | Every query carries `library_id`; isolation tests are named |
| Existing tracks have no key, no identifier rows, no match keys | The key-version reread, and the backfill |
| Tracks that went missing before keys existed | `sameTags` evidence, which always waits for an admin |
| A takeover joins two rows clients have seen | The present row survives; late writes naming the absorbed ID follow it |
| A takeover racing a scan absorbs a track about to be found moved | Only settled-missing tracks pair; a twin-library rename scenario |
| Fingerprints and decode-derived values compare only within one analyzer version | `same_recording` requires one version |
| Fingerprint false positives (instrumental, karaoke, edits, silence) | Coverage, duration and flat-fingerprint checks; the report says "likely"; a kept copy and the duplicate pairing need a second signal |
| Fingerprints are large | Their own table, server only, documented (1.9 GB at 500,000) |
| `rusty-chromaprint` has no LICENSE file, last release 2024 | Accepted risk ([§10](#10-accepted-risks)); it builds clean with no `unsafe` of its own |
| No identifier is one-to-one with a recording | No identifier joins tracks by itself; audio evidence is required too |
| Version words stripped from the key merge live, acoustic and re-recorded takes | Only named noise is dropped |
| Duration baked into a key splits near-equal durations | Compared numerically |
| Release-level identifiers on tracks chain a recording's albums | The scanner asserts only recording-level identifiers on tracks |
| Identifier rows on devices | Not synced: nothing on a device reads them, and external content does not work offline ([`requirements/plugins.md` §10](../requirements/plugins.md#10-external-content-sources)) |
| A retag changes a file's size and time, which sends it back through a full decode | Analysis is kept when the audio key is unchanged and a tag value changed (§1) |
| Automatic merging against [`requirements/scanning.md` §9](../requirements/scanning.md#9-duplicates) | Duplicates are only reported; a takeover is [§6.1](../requirements/scanning.md#61-takeover)'s own rule |
| Two gone copies with the same audio and the same tags are told apart by nothing | The candidate sharing the longest trailing path with the file wins, then the lowest ID |
| A folder that is away comes back, and a copy had taken its place | A kept copy waits 30 days and a fingerprint-matched one waits for an admin; the returning file is itself, by path |
| Copy a folder, then delete the original | An exact copy added within 7 days before the original went missing is a replacement |
| A late write from an offline device names an absorbed track | It resolves to the survivor (§2); a queue list is stored as sent |

## 8. Measurements

Measured on a development machine, not on low-power hardware; a benchmark on a Pi or a spinning disk decides.

| What | Result |
|---|---|
| Audio key stability | 105 retag edits across every supported format by four taggers (lofty, mutagen, ffmpeg, metaflac) changed no key |
| Audio key robustness | 3,690 malformed files; no panic after one overflow fix |
| Audio key cost | +0.1 to 0.46 ms cold per non-FLAC file (+6 to 51 % of stage 3's read); a FLAC with an MD5 reads no audio |
| Fingerprint cost | 3,792 B a track, and about 0.03 s for a 4-minute track through the analysis sink (0.025 s at 44.1 kHz, 0.032 s at 96 kHz; `analysis_bench` goes from 0.30 s to 0.33 s), on top of the decode; not measured on a Pi |
| Fingerprint accuracy | 74 recordings, 11 variants each: worst same-recording coverage 0.91, best different recording (a remix on the same beat) 0.59, unrelated 0.07 |
| Fingerprint comparison | about 25,000 comparisons a second |
| Fingerprint storage | 1.9 GB at 500,000 tracks |

The accuracy run needed the flat-fingerprint guard, the 4.0 score bound and the 7 s duration rule. Tests generate their own audio: a seeded music-like signal synthesised in Rust, whose encodes cover 1.00, a half-replaced one at most 0.55 and a different seed 0.00.

## 9. Left Out

- Everything about external services and plugins: the plugin contract for identifiers, a reference plugin, merging results across sources. Deferred to its own design.
- Identifiers and match keys on devices; identifiers in the public API.
- Scanner-asserted album and artist identifiers (the scanner reads neither a release-group nor an artist ID from tags today).
- A fingerprint hash index for pairs that share no identifier and no key.
- Device and inode as identity or as a tie-break: the audio key already catches every plain move, and inodes change across mergerfs, CIFS and a disk copy. The one case they would add is a moved file whose audio region cannot be located.
- Clients following an absorbed track in a queue already stored: a follow-up. Following it in a download is in this design.
- Cue sheets, podcasts, audiobooks.

## 10. Accepted Risks

The bias is that a missed match is acceptable and a wrong automatic join is not. Anything that joins rows automatically requires exact audio, or a fingerprint match plus a second signal on a file that arrived as the old one left, a one-to-one pairing, and a track a completed scan has confirmed missing. Tags alone only ever propose. Every join is recorded and can be undone while the absorbed track's row lasts. Against that:

- A file moved and remuxed (or re-paginated, or gain-rewritten) in one scan interval misses the audio key; takeover finds it after analysis and a later scan.
- Two different files with equal size and mtime that swap paths are read as each other's replaced audio.
- The audio key samples 64 KiB of the middle: two different files equal there and in region length would collide. A collision only matters when one of them is also gone.
- A FLAC recompressed at another level has another key, since the region's length is part of it: in place it is read as replaced audio and analysed again; moved in the same scan interval it is left to takeover.
- A file whose audio changes in place, with its region's length and its sampled middle unchanged, in the same scan interval as a change to its tags, keeps its old loudness, waveform and fingerprint until the analyzer version next rises, and its `audio_rev` is not raised, so a device keeps the copy it downloaded. Without the tag change it is analysed again.
- A retag that changes no value in `TAG_COLUMNS` (only a cover, only genres, only an artist whose sort key does not move, ReplayGain tags) still costs a decode, as every retag does today.
- Pairs with no shared identifier and no shared match key are not compared, so a badly tagged cross-encode duplicate can go unreported.
- A speed or pitch change (a PAL speed-up, a vinyl rip) never fingerprint-matches, and an alternate mix of one recording is treated as a different recording.
- A clean and an explicit version, or a mono and a stereo one, are expected to fingerprint alike (untested); as replacements they join automatically when they share a key, and can be undone.
- Fingerprints compare only within one analyzer version; an FFmpeg upgrade is not detected by itself.
- `rusty-chromaprint` declares MIT in `Cargo.toml` but ships no LICENSE file, and its last release was in 2024.
- Fingerprints cost 3.8 KB a track and about 0.03 s for a 4-minute track on the development machine (§8); their cost on a Pi is unmeasured.
- A displaced track (a rename chain or swap) shows as missing for the few batches until its own file is reached.
- An exact kept copy takes over a track that has been missing 30 days. A folder that stays away longer, in a library holding a second copy of its recordings, comes back as itself but with its playlist places on the copies, until an admin undoes those joins. The same folder already loses its unreferenced tracks to the 30-day purge.
- A folder copied inside the library whose original then goes away within 7 days, without being deleted on purpose, is joined to its copy at once; it comes back as itself and an admin can undo the joins.
- An absorbed track shows as unavailable in its album until it is purged, as any deleted file does today. Hiding it would put a third state into every listing on the server and on devices.
- Undo lasts as long as the absorbed track's row: about 30 days from when its file went missing, and never under 7 from the join. After that a wrong join is permanent.
- A queue list keeps an absorbed track's dead ID, as it does for a purged track, whether stored before the join or started late by an offline device; every other later write is followed.
- The confirming scan walks an unchanged library once for each batch of newly missing tracks that have a counterpart, and is listed as a scheduled scan, also in a library with no schedule.
- Adding the two columns that carry `replaced_by` and `replaced_exact` raises the device catalog's schema version, so every device deletes its catalog copy and syncs again once, at the upgrade; downloads are kept.
- A re-encode that takes over is fetched like any new track, and the old file goes after its usual grace, which is not tied to the new one arriving: a device that goes offline in between cannot play that song until it is back online.
- A device that first syncs after an absorbed track is purged finds a pin on that track gone, and a moved pin does not carry the absorbed track's lyrics or waveform, which are fetched for the survivor.

## 11. Open Decisions

- **Thresholds on real libraries.** The `same_recording` constants (0.8 coverage, 4.0 score, 7 s) hold on the measured set. A same-recording pair in a real library scoring under 0.8, or a different pair over it, means moving them; takeover already needs a second signal.
- **Cost on low-power hardware.** The audio key's read and the fingerprint's CPU are measured on a development machine only. If a Pi or spinning-disk benchmark shows the key's read dominating, the sample shrinks to 16 to 32 KiB (a recipe constant under `audio_key_version`); if the fingerprint does, it covers 60 s (an exact prefix of the 120 s one) or takes a decimated stream.
- **Untested taggers.** iTunes, kid3 and LAME with leading junk are not among the measured taggers. A format whose key changes on retag falls back to a per-format recipe or to path binding, and the key version lets the recipe change.
- **External matching** is open in its own design.
