-- Each track's Chromaprint fingerprint, which tells the same recording across encodes
-- (design/identity.md §2, design/database.md §8).

-- A track's fingerprint, written by the analysis that measured it: the first 120 s of its audio,
-- about 8 values a second, as little-endian 32-bit values, 3,792 bytes a full span. A track with
-- none (audio under 3 s, a failed decode, not analysed yet) has no row. Kept while the track keeps
-- its analysis, a retag of the same audio and a missing file included; a file found changed
-- otherwise loses it until analysed again. Fingerprints compare only within one analyzer version,
-- so the row carries the version that made it, which a newer analyzer's result replaces. Server
-- only: no device reads it. A stored analysis whose fingerprint changed stamps
-- libraries.identity_changed_at, as a scan batch does.
CREATE TABLE track_fingerprints (
    library_id       INTEGER NOT NULL,
    track_id         INTEGER NOT NULL PRIMARY KEY,
    analyzer_version INTEGER NOT NULL CHECK (analyzer_version > 0),
    fingerprint      BLOB    NOT NULL
        CHECK (length(fingerprint) > 0 AND length(fingerprint) % 4 = 0),
    FOREIGN KEY (library_id, track_id) REFERENCES tracks (library_id, id) ON DELETE CASCADE
) STRICT;
