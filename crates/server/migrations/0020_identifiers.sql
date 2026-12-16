-- A track's tagged identifiers and match keys, which a query reaches by index
-- (design/identity.md §3, design/database.md §3).

-- What is asserted of an entity: one row per value, so an entity may hold several of a scheme. The
-- scanner is the only writer so far and writes the tagged identifiers of a track, with `source`
-- ''. The key has room for other sources. `entity_kind` names what `entity_id` is, in words as
-- the other closed sets are: only 'track' yet, since albums and artists bring their own kinds and
-- delete triggers. Every query names its library, so no lookup reaches across libraries.
CREATE TABLE identifiers (
    library_id  INTEGER NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    entity_kind TEXT    NOT NULL CHECK (entity_kind IN ('track')),
    entity_id   INTEGER NOT NULL,
    -- The identifier scheme, in its canonical form's name (`jewelcase_core::canonical_identifier`)
    scheme      TEXT    NOT NULL CHECK (scheme IN ('isrc', 'musicbrainz.recording')),
    -- The value in canonical form
    value       TEXT    NOT NULL CHECK (value <> ''),
    -- Who asserted it: '' for the scanner
    source      TEXT    NOT NULL CHECK (source = ''),
    PRIMARY KEY (library_id, entity_kind, entity_id, scheme, value, source)
) STRICT, WITHOUT ROWID;
-- The entities of a library holding an identifier
CREATE INDEX identifiers_by_value ON identifiers (library_id, entity_kind, scheme, value);

-- A deleted track's rows go with it. A library's rows go with it by the cascade above.
CREATE TRIGGER tracks_identifiers_removed AFTER DELETE ON tracks
BEGIN
    DELETE FROM identifiers
    WHERE library_id = OLD.library_id AND entity_kind = 'track' AND entity_id = OLD.id;
END;

-- The keys a track's title and artists fold into (`jewelcase_core::match_keys`): the title with
-- every artist, and the title with the first artist alone. NULL where the title or the artists
-- fold to nothing, and for a track not yet keyed.
ALTER TABLE tracks ADD COLUMN match_key TEXT;
ALTER TABLE tracks ADD COLUMN match_key_first TEXT;
-- The recipe the keys were made by (`jewelcase_core::MATCH_KEY_VERSION`); 0 for a track indexed
-- before keys were stored.
ALTER TABLE tracks ADD COLUMN match_key_version INTEGER NOT NULL DEFAULT 0;
CREATE INDEX tracks_by_match_key ON tracks (library_id, match_key) WHERE match_key IS NOT NULL;
CREATE INDEX tracks_by_match_key_first ON tracks (library_id, match_key_first)
    WHERE match_key_first IS NOT NULL;
-- The queue of tracks to key again, as tracks_unanalyzed is the analysis queue: those below the
-- current version, oldest recipe first, a chunk at a time past the last id. A missing track is in
-- it too, since a file may yet take over a missing track.
CREATE INDEX tracks_unkeyed ON tracks (library_id, match_key_version, id);

-- When the library's identifiers or match keys last changed, in ms; 0 for never. A scan batch that
-- changes them stamps it, so a later pass can tell its last result is stale.
ALTER TABLE libraries ADD COLUMN identity_changed_at INTEGER NOT NULL DEFAULT 0;
