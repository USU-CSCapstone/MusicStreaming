-- The duplicate report: each library's groups of likely duplicates, recomputed whole in the
-- background (design/identity.md §2, design/scanning.md §14, design/database.md §8).

-- A group of a library's tracks that are duplicates of one kind. `run` is the recompute that
-- wrote it: readers see only the run `libraries.duplicates_run` names, so a recompute writes its
-- groups under a new run a chunk at a time, points the library at it, and deletes the old run
-- after. Rows of any other run are a recompute's leftovers, which the next one deletes first.
-- Written only by db/duplicates.rs. Server only: no device reads it.
CREATE TABLE duplicate_groups (
    id         INTEGER PRIMARY KEY,
    library_id INTEGER NOT NULL REFERENCES libraries (id) ON DELETE CASCADE,
    run        INTEGER NOT NULL CHECK (run > 0),
    kind       TEXT    NOT NULL
        CHECK (kind IN ('sameAudio', 'sameRecording', 'sameTags', 'albumTwice')),
    -- Target for duplicate_members' foreign key.
    UNIQUE (library_id, id)
) STRICT;
-- A run's groups, a kind at a time, as a reader pages them; and a library's other runs, which a
-- recompute deletes.
CREATE INDEX duplicate_groups_by_run ON duplicate_groups (library_id, run, kind, id);

-- The tracks of a group. A track appears in at most one group of each kind of a run. A member
-- goes with its group and with its track.
CREATE TABLE duplicate_members (
    library_id INTEGER NOT NULL,
    group_id   INTEGER NOT NULL,
    track_id   INTEGER NOT NULL,
    PRIMARY KEY (library_id, group_id, track_id),
    FOREIGN KEY (library_id, group_id) REFERENCES duplicate_groups (library_id, id)
        ON DELETE CASCADE,
    FOREIGN KEY (library_id, track_id) REFERENCES tracks (library_id, id) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
-- For the cascade as a track is deleted.
CREATE INDEX duplicate_members_by_track ON duplicate_members (library_id, track_id);

-- The run readers see; 0 before the first report.
ALTER TABLE libraries ADD COLUMN duplicates_run INTEGER NOT NULL DEFAULT 0;
-- When the data of that run was read, in ms; NULL before the first report.
ALTER TABLE libraries ADD COLUMN duplicates_computed_at INTEGER;
-- The identity_changed_at that run's recompute read, in the snapshot of its first read. The
-- report is stale when identity_changed_at is later: a stamp, compared with a stamp, never with
-- a clock.
ALTER TABLE libraries ADD COLUMN duplicates_as_of INTEGER NOT NULL DEFAULT 0;
