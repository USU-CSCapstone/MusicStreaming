-- What a join moved, so it can go back to the absorbed track (design/identity.md §2,
-- design/database.md §8). Keyed by the absorbed track, whose library its rows belong to, and
-- gone with its row.
--
-- kind          a                 b          at
-- item          playlist          item key   the item's added_at
-- like_dropped  Liked Songs       item key   the item's added_at
-- hide_moved    user              0          its hidden_at
-- hide_dropped  user              0          its hidden_at
-- play          user              play ID    NULL
-- redirect      an earlier absorbed track
-- added_at      0                 0          the survivor's own added_at
-- plays_to      the survivor      0          NULL: plays still to move to it
-- plays_back    the survivor      0          NULL: recorded plays still to move back from it
CREATE TABLE absorbed_moves (
    track_id INTEGER NOT NULL REFERENCES tracks (id) ON DELETE CASCADE,
    kind     TEXT    NOT NULL,
    a        INTEGER NOT NULL,
    -- A play's ID is the client's text.
    b        ANY     NOT NULL DEFAULT 0,
    at       INTEGER,
    PRIMARY KEY (track_id, kind, a, b)
) STRICT, WITHOUT ROWID;

-- The plays still to move after a join or an undo, which move in transactions of their own: no
-- row while nothing is moving, so finding nothing to do is one read of an empty range.
CREATE INDEX absorbed_moves_pending ON absorbed_moves (kind, track_id)
    WHERE kind IN ('plays_to', 'plays_back');

-- The rows naming a user, which an account's deletion empties: no foreign key reaches them.
CREATE INDEX absorbed_moves_by_user ON absorbed_moves (kind, a)
    WHERE kind IN ('hide_moved', 'hide_dropped', 'play');
