# 0009. Downloads are encrypted files in the origin-private file system

- **Date:** 2026-12-01 19:37 -0700
- **Status:** Proposed
- **Commit:** (when it merges)

## Context
Downloads must survive a password change, an admin reset and a suspension without being sent again, yet the next person to use the browser must not be able to read them ([`requirements/offline.md` §9](../requirements/offline.md#9-download-lifecycle)). They must play offline on a phone, from files of tens of gigabytes.

## Decision
- Downloaded audio and art are files in the browser's origin-private file system (OPFS), written by the catalog worker through a synchronous access handle. The download rules and the lyrics and waveforms of downloaded tracks are in a per-library sidecar SQLite database beside the catalog's ([`design/web.md`](../design/web.md#downloads)).
- Everything kept is encrypted at rest under one key per account, which the server holds and gives to a signed-in device. The device keeps it as a non-extractable key and clears it at every session end.
- **One rule:** whatever a device holds is deleted when its session ends, or is ciphertext under the account's key, which is deleted then.
- The catalog is not encrypted. SQLite's file layer is synchronous and WebCrypto is not, so encrypting it would cost every commit; it is deleted at every session end and fetched again, at most 127 MB at 500,000 tracks.

## Alternatives considered
- **Cache Storage.** WebKit buffers a whole body when it is stored and reads it whole for each range; it crashed iOS at 100 MB and cannot resume.
- **IndexedDB chunks.** More code for the same result.
- **A blob URL of the plain file.** The best-supported way to play on Safari, but it cannot decrypt.
- **Background Fetch.** Chromium only, and a second download path.
- **Unencrypted files, deleted at a password change.** The user would download the library again after securing their account.

## Consequences
- Local playback needs iOS 18 or later, where a service worker can read OPFS.
- A service worker answers the player's byte ranges by decrypting, so local playback exists only in a production build.
- Downloads run in the foreground only, in the one tab that owns the catalog.
- A device whose account never signs in again keeps unreadable files until another account signs in or the browser's storage is cleared.
