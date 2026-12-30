-- A present track absorbing a missing one: what users attached to the missing track moves onto
-- the present one, and the missing track's row stays, naming it (design/identity.md §2,
-- design/database.md §3).

-- A track's plays, which an absorb points at its survivor in one indexed write.
CREATE INDEX plays_by_track ON plays (library_id, track_id);

-- The track that absorbed this one, while this one is missing: NULL for every other track. A
-- survivor that is purged leaves none.
ALTER TABLE tracks ADD COLUMN replaced_by INTEGER REFERENCES tracks (id) ON DELETE SET NULL;
-- 1 when the survivor held this track's audio key at the join. Means something only while
-- replaced_by is set: such a track is no longer a candidate for a file holding that key, so it
-- comes back by its own path only.
ALTER TABLE tracks ADD COLUMN replaced_exact INTEGER NOT NULL DEFAULT 0
    CHECK (replaced_exact IN (0, 1));
-- The tracks that name a survivor, which a survivor's delete reads to clear them, so a delete
-- never reads the table.
CREATE INDEX tracks_replaced_by ON tracks (replaced_by) WHERE replaced_by IS NOT NULL;

-- A track whose file returns is itself again and names no survivor.
CREATE TRIGGER tracks_returned_unreplaced AFTER UPDATE OF missing_since ON tracks
WHEN NEW.missing_since IS NULL AND OLD.replaced_by IS NOT NULL
BEGIN
    UPDATE tracks SET replaced_by = NULL, replaced_exact = 0 WHERE id = NEW.id;
END;
