-- A library's downloads on a device, in a sidecar database beside its catalog, attached as `dl`:
-- the user's pins, and what the device holds or must fetch for them. Device-only; the server
-- never has these tables. Version 1 (`downloads::VERSION`).

-- What the user asked to keep, one row per entity. `entity_id` is a library's ID for a `library`
-- pin. The sample is one track the pin covered, and for an artist where the artist stood in its
-- credits: `sample_credit` says whether `sample_position` is in the track's `track_artists` or its
-- album's `album_artists`. A pin whose entity is re-created under a new ID can so follow its
-- tracks. A `gone` pin could not be followed: it wants nothing and is listed until removed.
CREATE TABLE dl.pins (
    kind            TEXT    NOT NULL CHECK (kind IN ('track', 'album', 'artist', 'playlist', 'library')),
    entity_id       INTEGER NOT NULL,
    pinned_at       INTEGER NOT NULL,
    sample_track_id INTEGER,
    sample_position INTEGER,
    sample_credit   TEXT    CHECK (sample_credit IN ('track', 'album')),
    gone            INTEGER NOT NULL DEFAULT 0 CHECK (gone IN (0, 1)),
    PRIMARY KEY (kind, entity_id)
) STRICT, WITHOUT ROWID;

-- A track's download. `wanted` is recomputed from the pins, never counted; an unwanted row keeps
-- its state until its file is deleted. `extras_rev` is the revision of the lyrics and waveform
-- held, NULL while none are held or while those held are behind the track's.
CREATE TABLE dl.downloads (
    track_id   INTEGER PRIMARY KEY,
    wanted     INTEGER NOT NULL CHECK (wanted IN (0, 1)),
    state      TEXT    NOT NULL DEFAULT 'queued'
                       CHECK (state IN ('queued', 'downloading', 'done', 'failed', 'unplayable')),
    variant    TEXT    NOT NULL DEFAULT 'original',
    audio_rev  INTEGER,
    extras_rev INTEGER,
    -- The whole file's length, once known
    size       INTEGER,
    -- What the device holds of the file
    bytes      INTEGER NOT NULL DEFAULT 0,
    etag       TEXT,
    attempts   INTEGER NOT NULL DEFAULT 0,
    -- When a failed row may be tried again; 0 for at once
    retry_at   INTEGER NOT NULL DEFAULT 0,
    error      TEXT,
    -- When the row last went unwanted, in ms: 0 for at once, a time for the deletion pass to give
    -- a library change its grace (D51); NULL while wanted
    unwanted_at INTEGER
) STRICT;

-- The work queue: the wanted rows still to fetch, soonest first
CREATE INDEX dl.downloads_queue ON downloads (retry_at)
    WHERE wanted = 1 AND state IN ('queued', 'failed');
-- The extras queue: the wanted rows whose lyrics and waveform are to fetch
CREATE INDEX dl.downloads_extras ON downloads (track_id)
    WHERE wanted = 1 AND extras_rev IS NULL AND state <> 'unplayable';
-- The rows no longer wanted, whose files the deletion pass is to remove, by when they went
CREATE INDEX dl.downloads_unwanted ON downloads (unwanted_at) WHERE wanted = 0;
-- The rows left downloading, which the next start queues again
CREATE INDEX dl.downloads_active ON downloads (track_id) WHERE state = 'downloading';
-- The rows holding a file, a revision or bytes, which a re-key queues again in slices
CREATE INDEX dl.downloads_held ON downloads (track_id)
    WHERE state IN ('done', 'failed') OR audio_rev IS NOT NULL OR extras_rev IS NOT NULL
        OR bytes <> 0;

-- Each track's lyrics and waveform as fetched, opaque bytes; an empty body says the server had none
CREATE TABLE dl.lyrics (
    track_id INTEGER PRIMARY KEY,
    body     BLOB    NOT NULL
) STRICT;

CREATE TABLE dl.waveforms (
    track_id INTEGER PRIMARY KEY,
    body     BLOB    NOT NULL
) STRICT;

-- Named values of the library's downloads, such as `key_check`
CREATE TABLE dl.state (
    name  TEXT PRIMARY KEY,
    value BLOB
) STRICT, WITHOUT ROWID;

-- Artwork, keyed as the API spells it: an image ID, or a playlist's mosaic such as `m1-2-3-4`
CREATE TABLE dl.art (
    image_key TEXT    PRIMARY KEY,
    wanted    INTEGER NOT NULL CHECK (wanted IN (0, 1)),
    done      INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
    bytes     INTEGER NOT NULL DEFAULT 0
) STRICT, WITHOUT ROWID;

-- The art held, which a re-key marks not held in slices
CREATE INDEX dl.art_held ON art (image_key) WHERE done = 1 OR bytes <> 0;

-- The rows of `downloads` (`kind` 'track', by state) and of `art` (`kind` 'art', state 'done' or
-- 'queued'), counted with their bytes by whether they are wanted, so a summary reads no row of
-- either. Kept by the triggers below, which fire only on the columns counted.
CREATE TABLE dl.download_totals (
    kind   TEXT    NOT NULL CHECK (kind IN ('track', 'art')),
    state  TEXT    NOT NULL,
    wanted INTEGER NOT NULL,
    items  INTEGER NOT NULL,
    bytes  INTEGER NOT NULL,
    PRIMARY KEY (kind, state, wanted)
) STRICT, WITHOUT ROWID;

CREATE TRIGGER dl.downloads_counted AFTER INSERT ON downloads BEGIN
    INSERT INTO download_totals VALUES ('track', new.state, new.wanted, 1, new.bytes)
        ON CONFLICT DO UPDATE SET items = items + 1, bytes = bytes + excluded.bytes;
END;

CREATE TRIGGER dl.downloads_uncounted AFTER DELETE ON downloads BEGIN
    UPDATE download_totals SET items = items - 1, bytes = bytes - old.bytes
        WHERE kind = 'track' AND state = old.state AND wanted = old.wanted;
END;

CREATE TRIGGER dl.downloads_recounted AFTER UPDATE OF wanted, state, bytes ON downloads BEGIN
    UPDATE download_totals SET items = items - 1, bytes = bytes - old.bytes
        WHERE kind = 'track' AND state = old.state AND wanted = old.wanted;
    INSERT INTO download_totals VALUES ('track', new.state, new.wanted, 1, new.bytes)
        ON CONFLICT DO UPDATE SET items = items + 1, bytes = bytes + excluded.bytes;
END;

CREATE TRIGGER dl.art_counted AFTER INSERT ON art BEGIN
    INSERT INTO download_totals
        VALUES ('art', iif(new.done, 'done', 'queued'), new.wanted, 1, new.bytes)
        ON CONFLICT DO UPDATE SET items = items + 1, bytes = bytes + excluded.bytes;
END;

CREATE TRIGGER dl.art_uncounted AFTER DELETE ON art BEGIN
    UPDATE download_totals SET items = items - 1, bytes = bytes - old.bytes
        WHERE kind = 'art' AND state = iif(old.done, 'done', 'queued') AND wanted = old.wanted;
END;

CREATE TRIGGER dl.art_recounted AFTER UPDATE OF wanted, done, bytes ON art BEGIN
    UPDATE download_totals SET items = items - 1, bytes = bytes - old.bytes
        WHERE kind = 'art' AND state = iif(old.done, 'done', 'queued') AND wanted = old.wanted;
    INSERT INTO download_totals
        VALUES ('art', iif(new.done, 'done', 'queued'), new.wanted, 1, new.bytes)
        ON CONFLICT DO UPDATE SET items = items + 1, bytes = bytes + excluded.bytes;
END;
