-- A track's audio key, and a missing row that may share a path with a present one
-- (design/identity.md §1, design/database.md §3).

-- The key of the file's audio, which a retag leaves as it was. NULL for a track read before keys
-- were stored and for a file the key has no recipe for.
ALTER TABLE tracks ADD COLUMN audio_key BLOB CHECK (length(audio_key) = 16);
-- The recipe the key was made by. 0 where no key has been tried yet, or reading the file for one
-- failed, so the next scan tries again; a file the recipe has no key for holds the current version.
ALTER TABLE tracks ADD COLUMN audio_key_version INTEGER NOT NULL DEFAULT 0;
CREATE INDEX tracks_by_audio_key ON tracks (library_id, audio_key) WHERE audio_key IS NOT NULL;

-- Several rows may now hold one path, one present and the others missing, so the full index is no
-- longer unique. It stays whole, so the folder read is one ordered pass over it.
DROP INDEX tracks_file;
CREATE INDEX tracks_file ON tracks (root_id, path);
-- One present track holds a path.
CREATE UNIQUE INDEX tracks_present_file ON tracks (root_id, path) WHERE missing_since IS NULL;
