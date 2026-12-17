# 0010. Track identity follows audio: an audio key binds files, a fingerprint judges recordings

- **Date:** 2026-12-07
- **Status:** Proposed
- **Commit:** (when it merges)

## Context
A track keeps its playlists, likes, hides and history through any move, rename or retag, and through a better encode of the same song ([`requirements/scanning.md` §6](../requirements/scanning.md#6-track-identity)). Today the scanner keys on path, so a moved file is a new track and the old one goes missing. Identity has to follow content, not path or tags, without ever joining two tracks on a guess.

## Decision
- A **tag-independent audio key** binds a file to its row, and the row's random ID is kept. It is 16 bytes computed at stage 3: for FLAC, the file's own STREAMINFO MD5 with the audio region's length; otherwise a hash of the region's length and a 64 KiB sample from its middle. The key is bound to a track only when that track's file is gone.
- A **Chromaprint fingerprint**, computed with `rusty-chromaprint` as a third sink on the analysis decode that already runs, judges whether two tracks are the same recording. It is compared only inside candidate blocks.
- **Identifiers** (`isrc`, `musicbrainz.recording`, from tags) and **match keys** (the core's fold of title and artists) only choose which tracks to compare. Neither joins anything by itself.
- A **join happens only on audio evidence**, and the present track survives: it absorbs the missing track's playlist places, likes, hides and plays. The absorbed row stays, is recorded, and an admin can undo the join while it lasts. Tags alone only ever propose.

The design is [`design/identity.md`](../design/identity.md).

## Alternatives considered
- **Path or tag identity.** Fails the requirement outright; Navidrome's own docs say retagging and moving cannot happen in one scan.
- **Inodes.** Unstable on mergerfs, CIFS and after a disk copy.
- **Whole-file hashing at scan time.** Reads every byte of every new file, against the cold-scan budget; the key reads a small sample.
- **`symphonia` packet hashing.** MPL, large, and parses in-process what the project already decodes out of process.
- **libchromaprint.** LGPL and native linking.
- **`ffmpeg -f chromaprint`.** Absent from most builds.
- **AGPL fingerprinters (Olaf, Panako).** The licence does not fit.
- **Neural fingerprints.** Need a GPU.
- **Scored fuzzy matching in the core.** A guess is not audio evidence; ListenBrainz's production mapper disables its own fuzzy stage and matches on a folded key by equality, which is what the match key does.
- **Comparing every pair of tracks.** About 41 days at 500,000 tracks.

## Consequences
- Per track: the key costs +0.1 to 0.46 ms cold per non-FLAC file (measured on a development machine); the fingerprint costs 3,792 bytes (1.9 GB at 500,000) and 75 to 155 ms of CPU on top of the decode. Low-power figures are scaled, not measured.
- A retag no longer costs a decode: analysis is kept when the audio key is unchanged.
- `rusty-chromaprint` declares MIT in `Cargo.toml` but ships no LICENSE file, and its last release was in 2024. It builds clean with no `unsafe` of its own; the project accepts the risk and can vendor or replace it.
- Fingerprints are not `fpcalc`'s bit for bit, so they serve comparison within a library and could not be sent to AcoustID as they are.
- A speed or pitch change never matches, and an alternate mix is a different recording. A missed match is accepted; a wrong automatic join is not.
- An exact copy already in the library takes over a missing track only once it has been missing 30 days, so a folder that is away for a while comes back with nothing lost; a fingerprint match with such a copy waits for an admin.
- A file moved and remuxed in one scan interval misses the key and is left to takeover.
- Matching tracks to external services is not decided here.
