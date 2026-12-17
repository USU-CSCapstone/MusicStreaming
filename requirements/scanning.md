# Scanning Requirements

## Overview
Scanning is how music on disk becomes music in Jewelcase. It is the only ingestion path — no import wizard, no manual entry, and no way for any component to add content except by placing it in a library and letting the scanner find it. This holds whether a file arrived by a user copying it over a network share or by a plugin writing it.

That single path is what keeps the architecture simple: content is content, regardless of who produced it.

The scanner reads and never writes. When something is ambiguous or unavailable it preserves what it already knows rather than assuming the user destroyed something.

---

## 1. Supported Formats

**FLAC, ALAC, WAV, AIFF, MP3, AAC/M4A, Ogg Vorbis, and Opus.**

- **WMA is deliberately unsupported**, and is treated like any other unsupported file. Reading its tags well would need a second, format-specific code path for a format that is rare in collections assembled today, and a half-supported format — playable but badly tagged — is worse than an absent one. The cost is that a WMA-only collection scans clean with nothing indexed; the format list is where a user finds out why.
- **Unsupported files are ignored, not flagged.** A library containing documents, images, or archives scans cleanly without noise about files Jewelcase was never meant to index.
- **Supported-but-unreadable files are reported** as scan problems rather than silently dropped.
- **Technical properties are captured accurately** — duration, sample rate, bit depth, channel count, bitrate, codec — including multi-channel and high-resolution audio. Playback and transcoding depend on these being right.
- **Every track is analyzed**, in **a single decoding pass** producing three results:
  - its **loudness**, so normalization is consistent however the files were tagged ([`playback.md` §5](playback.md#5-loudness));
  - a description of **how it sounds** — tempo, key, energy, sonic character — which is what lets recommendations reach music never played and never tagged ([`recommendations.md` §2.1](recommendations.md#21-how-the-music-sounds));
  - its **waveform**, which the client draws as the progress bar so a listener can see the shape of a track and scrub to a point in it ([`playback.md` §3](playback.md#3-the-waveform)).

  **All three come out of one decode.** Decoding is nearly the entire cost of analysis, so any result that needs the audio is derived in that pass or not at all — adding a second pass would multiply the most expensive work in the system ([`performance.md` §5](performance.md#5-scanning--analysis)).
- **Analysis is background work and never blocks a library.** Results are stored in Jewelcase's own data, never written to the library, and tracks not yet analyzed are simply less well served rather than unavailable. Its cost and priority are set out in [`performance.md` §5](performance.md#5-scanning--analysis).

---

## 2. Tags Are the Only Truth

**Embedded tags are the sole source of track metadata. Folder structure is never interpreted as meaning.**

A file at `/music/Nirvana/Nevermind/01 - Smells Like Teen Spirit.flac` tells Jewelcase nothing about the artist, album, or track number. Only its tags do. The system therefore behaves identically for every collection regardless of arrangement, and there is exactly one place to look when metadata is wrong.

- **Albums and artists are formed entirely from tag values.** Two files in different folders with matching tags are the same album. Two files in one folder with different album tags are not.
- **Untagged files are indexed with what they have** — a track named after its filename, attributed to unknown artist and album. Playable, searchable, queueable, never discarded.
- **Unknown is a real value, not an error.** Tracks with no artist or album group together predictably rather than scattering.
- **Multi-value tags are preserved**, not flattened into a single string.
- **Disc and track numbers come from tags**, including totals where present.
- **Compilations and various-artist albums** are recognized from album-artist and compilation tags, so a compilation stays one album rather than fragmenting per contributing artist.
- **Tag formats differ; results must not.** The same logical metadata in different tagging schemes produces the same result.
- **Jewelcase does not edit tags and offers no interface to do so.** Metadata is corrected by correcting the files — by the user, or by a plugin. An in-application override would create a second, invisible source of truth diverging from disk.

---

## 3. Sidecar Content

Artwork, artist imagery, biographies, and lyrics cannot live in track tags, so Jewelcase finds them by convention.

**These rules are a public contract.** Plugins deliver results by following them exactly, which is what makes plugin-produced content indistinguishable from content placed by hand. Changing them breaks every plugin, so they are treated as a stable interface.

### 3.1 Album Art
1. **Embedded artwork wins.**
2. Otherwise, a file named **`cover.*`** (any supported image extension) in the track's directory.
3. Otherwise, move up to the parent directory and look again, repeating until found or the library root is reached.

### 3.2 Artist Images
A file named **`artist.*`**, resolved by the same upward walk.

### 3.3 Artist Biographies
A file named **`artist.txt`**, resolved by the same upward walk.

### 3.4 Lyrics
1. **Embedded lyrics win.**
2. Otherwise, matched by **filename** — the audio file's base name with a lyrics extension. `01 - Smells Like Teen Spirit.flac` pairs with `01 - Smells Like Teen Spirit.lrc`.

Lyrics resolve **only in the track's own directory**. There is no upward walk — inheriting them from a parent folder would attach the wrong words to the wrong song.

Both time-synchronized and plain-text lyrics are read ([`tracks.md` §5](tracks.md#5-lyrics)).

### 3.5 Resolution Rules
- **The nearest match wins.** A per-album cover overrides a per-artist one, which overrides one at the library root.
- **The walk never escapes the library**, stopping at the root folder.
- **A missing sidecar is normal**, producing a clean empty state, never a scan problem.
- **Sidecar changes are picked up like any other change**, with no admin action.
- **Sidecars are read, never written.** Only plugins write to a library.

---

## 4. Triggers

- **Live filesystem watching.** Changes detected as they happen, so a copied-in album or a plugin-written biography appears within seconds.
- **Scheduled scans.** Periodic reconciliation on an admin-configured interval — the safety net for network mounts, where live watching is frequently unreliable.
- **Manual scans.** On demand, scoped to a library or a single folder, with visible progress.

**Overlapping triggers never compound.** Several triggers firing at once cost no more than one, and never leave a library scanning itself repeatedly.

---

## 5. Behavior

- **Scanning is always a background operation.** The library stays browsable, searchable, and playable throughout — including the very first scan of a new library. There is no state in which Jewelcase is unusable because it is indexing.
- **Content appears progressively**, as found rather than all at once on completion.
- **Incremental work is proportional to change.** Ten new files cost what ten files cost, never what the library costs.
- **Scans are interruptible and resumable**, surviving restarts without starting over.
- **Scanning yields to listening.** Under contention, serving listeners wins.
- **Progress is visible** — what is being scanned, how far along, what it found, what it had trouble with.
- **Symlinks are never followed.** A symlinked file or folder in a library is reported as a problem, and nothing behind it is indexed, read, or served — a link could otherwise lead outside the library's roots and breach the isolation boundary ([`general.md` §3.6](general.md#36-libraries-are-the-isolation-boundary)). A library's root may itself be reached through a link.

---

## 6. Track Identity

**A track's identity follows its content, not its path.** Moving, renaming, or reorganizing files is recognized as the same tracks in new locations, with playlists, history, and statistics intact.

This is a hard requirement, not a best effort. Reorganizing a music collection is a normal thing to do, and a system that punishes it by destroying playlists is broken.

**Identity is independent of tags too.** Neither retagging nor moving creates a new track, in any combination.

**A file is bound to its track by its audio content first.** Where it lives and what it is tagged are consulted only after, so a file moved, renamed and retagged in one go is still the same track. Binding by path or by tags would lose exactly the combined case, which is the one a real reorganization produces.

### 6.1 Takeover

**A present track takes over a missing track that is the same recording**, so the missing track's playlist places, likes, and history follow to it. Re-encoding a collection, or replacing a file with a better copy, is a normal thing to do, and it must not cost anyone their playlists.

**The bar is one-sided: a missed match is acceptable, a wrong automatic join is not.** A missed match leaves a missing track and a new one, and the missing track's places stay with it until it is purged. A wrong join silently moves one track's places onto another.

- **Tags alone never join automatically.** They only propose a pair for an admin to confirm.
- **An automatic join needs the same audio, or the same recording as judged by the audio itself plus a second signal** (a shared identifier, or matching title and artists). Neither an identifier nor a title is one-to-one with a recording, so neither is enough alone.
- **Only a track a completed scan has confirmed missing is taken over.** A scan still running may be about to find that file moved, and a join made first would be wrong. A takeover does not wait for the next scheduled scan: Jewelcase asks for the confirming scan itself.
- **Each track is taken over once.** A missing track with several equally good candidates is not joined automatically.

**Takeover is a per-library choice of two modes**: **automatic** (the default), where a join that meets the bar is made without asking, or **confirm**, where an admin confirms every one. Libraries differ in how much an admin wants to supervise, and a household that tags carefully may want to see each join.

**A replacement joins at once; a copy already in the library waits.** A copy is a **replacement** when it arrived as the old file left, or when it is an exact copy made shortly before the original went away (within 7 days), which is what copying a folder to a new place and deleting the original a little later looks like. Otherwise it is a copy that was already in the library, and the user may simply have deleted one of two copies.

- **An exact copy already in the library** is joined only once the old file has been missing 30 days, the same wait as the purge ([§8](#8-missing-files)). Until then an admin may accept the pair sooner.
- **A copy matched only by the recording, not the exact audio, always waits for an admin.** Deleting one of two near-twins already in the library, such as a studio and a live take or a clean and an explicit version, is where a match by sound is most likely wrong and nobody is watching.

**Likes and hides at a takeover.** The present track's own marks win.

- **A like moves**, unless that user hid the present track, since a hidden track is never liked.
- **A hide moves only onto a replacement.** A hide that followed onto a copy the user kept would hide the song they chose to keep.

**Writes that arrive late still land.** An offline device may report plays, likes, or playlist additions naming the absorbed track after the join. They land on the surviving track, so no listening is lost because a file was upgraded meanwhile.

**Every join is recorded, listed to admins, and can be undone.** Undo is open while the absorbed track's record lasts, and at least 7 days after the join; after that it is permanent. What users changed since is left alone. The absorbed track shows as unavailable ([`conventions.md` §6](conventions.md#6-availability)) until it is purged.

---

## 7. Change Handling

- **Tags changed.** Updates in place, keeping identity, playlist memberships, and history. Grouping changes are applied faithfully — retagging an album moves those tracks, and albums or artists left with no tracks disappear.
- **Audio replaced.** The same track with its new audio, technical properties updated, unless the new audio is that of a missing track, which makes the file a move ([§6](#6-track-identity)).
- **A retag that changes a track's tag values costs no new analysis.** Retagging a title, album, numbers, or artists does not redo loudness or waveform, which are redone only when the audio changed. Retagging a large library must not mean decoding all of it again, which on a low-power server would be days of work for music that sounds the same. The costs: a change to something that is not one of the track's tag values, such as only the cover, genres, or ReplayGain tags, still costs a new analysis; and audio changed in place in the same interval as a tag change, in a way that leaves the sampled audio looking the same, keeps its old analysis until the analyzer is next upgraded.
- **File moved or renamed.** Same track, new location ([§6](#6-track-identity)).
- **Sidecar added, replaced, or removed.** Re-resolved per [§3](#3-sidecar-content), affecting every track that inherited from it.
- **Root or exclude rules changed.** Newly included content indexed; newly excluded content treated as missing.
- **Storage unavailable.** Scanning suspends for that root; the index is left intact. An unmounted drive is never interpreted as deleted music.

---

## 8. Missing Files

A track no longer on disk is **marked missing, not removed** — visible, clearly unavailable, unplayable.

- **Retained indefinitely if referenced by any playlist.** If the file returns, the track reconnects with nothing lost, provided no copy took its place meanwhile. A copy of the track's audio already in the library takes its place instead only once it has been missing as long as the purge's 30 days, or sooner if an admin says so ([§6.1](#61-takeover)). A joined track whose file returns is present again as itself, but its playlist places, likes, and plays stay with the track that took it over unless an admin undoes the join. The trade: a copy taking over protects the places of a track that is not coming back, at the cost of a folder that stays away longer than the wait.
- **Removed after 30 days** otherwise, once a scan started after those 30 days has completed and found it still missing. Playlist membership is the only reference that extends retention — a kept queue ([`queue.md` §6](queue.md#6-sessions)) expires on its own schedule and does not pin a track, and a copy downloaded to a device does not either ([`offline.md` §9](offline.md#9-download-lifecycle)).
- **Admins can clean up immediately**, without waiting out the retention period.

Retention is deliberately generous: an unmounted NAS must not quietly dismantle everyone's playlists, and a stale record costs far less than a destroyed one.

### 8.1 Purging Never Costs History
Removing a track record must leave listening history readable and statistics unchanged. History carries its own snapshot for exactly this reason ([`analytics.md` §8](analytics.md#8-durability)).

---

## 9. Duplicates

**Every file is its own track.** A FLAC and an MP3 of one song are two tracks, both visible and playable.

- Jewelcase **detects likely duplicates** and reports them to admins, in these kinds:
  - **the same audio**, whatever the tags or name;
  - **likely the same recording in another encoding**, say a FLAC and an MP3. "Likely" because it is judged by the audio itself, not by tags, and a match by sound can be wrong;
  - **the same tags**;
  - **one album in two places.**
- **Candidates are chosen by shared identifiers or by matching titles and artists**, and a plain remaster counts as the same song for that. Comparing every track with every other cannot scale, so only tracks that look alike are compared. The cost is that a badly tagged duplicate with no shared identifier and a different title can go unreported.
- The report is **informational only.** It never deletes, merges, or hides anything, and which copy to keep is the owner's judgment. The one join Jewelcase makes is a takeover of a missing track ([§6.1](#61-takeover)), never of two present ones.
- Detection runs in the background and never delays scanning or playback.

---

## 10. Problems

A scan never fails as a whole.

- **One bad file never aborts a scan.** Unreadable files, permission failures, and malformed tags are collected; the scan continues.
- **Problems are reviewable**, grouped so a systemic issue reads as one problem rather than ten thousand.
- **Problems clear themselves** when a file later scans successfully.
- **Problems are honest.** A library with unreadable content says so rather than reporting a clean scan over a partial result.
