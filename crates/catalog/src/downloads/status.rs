//! Each entity's download state as its row, card or header shows it: whether it is pinned, the
//! tracks its own view counts and how many of those the device should hold, holds, is fetching or
//! cannot play. Read for the IDs on screen, each statement starting from them, and never written.
//! Also what each pin holds, read for every pin when the account page asks.

use rusqlite::Connection;

use super::Kind;
use super::queue::PLAYABLE;
use crate::Json;

#[cfg(test)]
mod tests;

/// One entity's download state, as [`status`] reads it.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Status {
    pub id: i64,
    /// The entity's own pin exists and is not gone.
    pub pinned: bool,
    /// The tracks the entity's own view counts: those a pin on it reaches, less the hidden ones,
    /// and less the missing ones unless their file is complete.
    pub total: i64,
    /// Those of `total` the device should hold.
    pub wanted: i64,
    /// Those of `wanted` held whole and playable, a file whose audio the server has replaced
    /// since included.
    pub done: i64,
    /// Those of `wanted` being fetched.
    pub active: i64,
    /// Those of `wanted` this browser could not decode.
    pub unplayable: i64,
}

/// What the device holds for one pin, as [`usage`] reads it.
#[derive(Debug, PartialEq, Eq)]
pub struct Usage {
    pub kind: Kind,
    pub id: i64,
    /// The tracks the pin reaches that the device should hold and holds whole or is fetching.
    pub tracks: i64,
    /// The bytes held of the files of the tracks the pin reaches that the device should hold,
    /// those of a file paused part-way included.
    pub bytes: i64,
    /// The pin's entity is gone: it wants nothing, so it holds nothing.
    pub gone: bool,
}

/// Whether the entity `a.id` of the kind `?2` has its own pin, not gone.
const PINNED: &str =
    "EXISTS (SELECT 1 FROM dl.pins p WHERE p.kind = ?2 AND p.entity_id = a.id AND p.gone = 0)";

/// Whether the device should hold any track, read from the sidecar's totals.
const ANY_WANTED: &str = "EXISTS (SELECT 1 FROM dl.download_totals \
     WHERE kind = 'track' AND wanted = 1 AND items > 0)";

/// The tracks a pin of each kind on the IDs counted reaches, the same paths as `WANTED` read from
/// the entity's side: a `FROM` of those IDs `a`, each with its place `a.n`, and their tracks `t`,
/// then the `WHERE` joining them. A playlist's tracks and an artist's, credited on a track and on
/// its album, are each counted once.
fn reach(kind: Kind) -> (&'static str, &'static str) {
    match kind {
        Kind::Track => ("counting a CROSS JOIN main.tracks t", "t.id = a.id"),
        Kind::Album => ("counting a CROSS JOIN main.tracks t", "t.album_id = a.id"),
        Kind::Artist => (
            "(SELECT a.n, c.track_id AS track FROM counting a CROSS JOIN main.track_artists c \
                 WHERE c.artist_id = a.id \
             UNION SELECT a.n, t.id FROM counting a \
                 CROSS JOIN main.album_artists b CROSS JOIN main.tracks t \
                 WHERE b.artist_id = a.id AND t.album_id = b.album_id) a \
             CROSS JOIN main.tracks t",
            "t.id = a.track",
        ),
        Kind::Playlist => (
            "(SELECT DISTINCT a.n, i.track_id AS track FROM counting a \
                 CROSS JOIN main.playlist_items i WHERE i.playlist_id = a.id) a \
             CROSS JOIN main.tracks t",
            "t.id = a.track",
        ),
        Kind::Library => unreachable!("a library's status is read by `library_statement`"),
    }
}

/// The statement reading the status of the IDs `?1` (a JSON array) of the kind `?2`, one row per
/// ID in the order asked; an unknown ID counts nothing. While the device holds nothing wanted, an
/// ID that is not pinned counts nothing without a track being read; the others are counted. A
/// track counts while it is not hidden and is not missing unless its row is `done`. The device's
/// file holds one library and only the signed-in user's hidden tracks, so both are read once from
/// any of them, and a track's own row is read only for whether it is missing, and only where its
/// download is not `done`.
fn statement(kind: Kind) -> String {
    if kind == Kind::Library {
        return library_statement();
    }
    let (from, joined) = reach(kind);
    format!(
        "WITH asked(n, id) AS (SELECT key, value FROM json_each(?1)), \
         counting AS (SELECT a.n, a.id FROM asked a WHERE {PINNED} OR {ANY_WANTED}), \
         counted AS (SELECT a.n AS n, count(*) AS total, \
             count(*) FILTER (WHERE d.wanted = 1) AS wanted, \
             count(*) FILTER (WHERE d.wanted = 1 AND {PLAYABLE}) AS done, \
             count(*) FILTER (WHERE d.wanted = 1 AND d.state = 'downloading') AS active, \
             count(*) FILTER (WHERE d.wanted = 1 AND d.state = 'unplayable') AS unplayable \
             FROM {from} LEFT JOIN dl.downloads d ON d.track_id = t.id \
             WHERE {joined} \
             AND NOT EXISTS (SELECT 1 FROM main.hidden_tracks h \
                 WHERE (h.user_id, h.library_id) = \
                     (SELECT user_id, library_id FROM main.hidden_tracks LIMIT 1) \
                 AND h.track_id = t.id) \
             AND (d.state = 'done' OR t.missing_since IS NULL) \
             GROUP BY a.n) \
         SELECT a.id, {PINNED}, \
             ifnull(c.total, 0), ifnull(c.wanted, 0), ifnull(c.done, 0), ifnull(c.active, 0), \
             ifnull(c.unplayable, 0) \
         FROM asked a LEFT JOIN counted c ON c.n = a.n ORDER BY a.n"
    )
}

/// The statement reading the status of the libraries `?1` (a JSON array) as `statement` does the
/// other kinds', reading no row per track. What is wanted, held, fetched and unplayable are the
/// device's totals, the sidecar being one library's. `total` is the library's track count as the
/// server keeps it, missing tracks included, less the missing ones whose row is not `done` (found
/// through the albums a track short, every album read) and less the hidden ones not already so
/// counted. An unknown library, and while nothing is wanted one not pinned, counts nothing.
fn library_statement() -> String {
    let totals = |state: &str| {
        format!(
            "iif(h.id IS NULL, 0, (SELECT ifnull(sum(items), 0) FROM dl.download_totals \
             WHERE kind = 'track' AND wanted = 1 AND {state}))"
        )
    };
    format!(
        "WITH asked(n, id) AS (SELECT key, value FROM json_each(?1)), \
         held AS (SELECT a.n, l.id, l.track_count FROM asked a CROSS JOIN main.libraries l \
             WHERE l.id = a.id AND ({PINNED} OR {ANY_WANTED})) \
         SELECT a.id, {PINNED}, \
             iif(h.id IS NULL, 0, h.track_count \
                 - (SELECT count(*) FROM main.albums al NOT INDEXED CROSS JOIN main.tracks t \
                     LEFT JOIN dl.downloads d ON d.track_id = t.id \
                     WHERE al.library_id = h.id AND al.available_track_count < al.track_count \
                     AND t.album_id = al.id AND t.missing_since IS NOT NULL \
                     AND d.state IS NOT 'done') \
                 - (SELECT count(*) FROM main.hidden_tracks x CROSS JOIN main.tracks t \
                     LEFT JOIN dl.downloads d ON d.track_id = t.id \
                     WHERE x.user_id = (SELECT user_id FROM main.hidden_tracks LIMIT 1) \
                     AND x.library_id = h.id AND t.id = x.track_id \
                     AND (t.missing_since IS NULL OR d.state = 'done'))), \
             {wanted}, {done}, {active}, {unplayable} \
         FROM asked a LEFT JOIN held h ON h.n = a.n ORDER BY a.n",
        wanted = totals("1"),
        done = totals("state = 'done'"),
        active = totals("state = 'downloading'"),
        unplayable = totals("state = 'unplayable'"),
    )
}

/// The status of each of `ids` of `kind`, one per ID in the order asked; an ID the library does
/// not hold answers all zeros. A library's own status reads every album row, the one read here
/// over the whole library.
pub fn status(conn: &Connection, kind: Kind, ids: &[i64]) -> rusqlite::Result<Vec<Status>> {
    conn.prepare_cached(&statement(kind))?
        .query_map((Json(ids), kind.name()), |row| {
            Ok(Status {
                id: row.get(0)?,
                pinned: row.get(1)?,
                total: row.get(2)?,
                wanted: row.get(3)?,
                done: row.get(4)?,
                active: row.get(5)?,
                unplayable: row.get(6)?,
            })
        })?
        .collect()
}

/// The statement reading the usage of every pin of `kind` (`?1`), in the order they were made: for
/// each pin not gone, the wanted rows of the tracks it reaches, read from the pin's side as
/// `status` reads them. A library's pin reads the sidecar's totals, every wanted row being the
/// library's.
fn usage_statement(kind: Kind) -> String {
    let counted = if kind == Kind::Library {
        "SELECT p.entity_id AS n, \
             (SELECT ifnull(sum(items), 0) FROM dl.download_totals WHERE kind = 'track' \
                 AND wanted = 1 AND state IN ('done', 'downloading')) AS tracks, \
             (SELECT ifnull(sum(bytes), 0) FROM dl.download_totals \
                 WHERE kind = 'track' AND wanted = 1) AS bytes \
         FROM dl.pins p WHERE p.kind = ?1 AND p.gone = 0"
            .to_owned()
    } else {
        let (from, joined) = reach(kind);
        format!(
            "SELECT a.n AS n, \
                 count(*) FILTER (WHERE d.state IN ('done', 'downloading')) AS tracks, \
                 sum(d.bytes) AS bytes \
             FROM {from} CROSS JOIN dl.downloads d \
             WHERE {joined} AND d.track_id = t.id AND d.wanted = 1 \
             GROUP BY a.n"
        )
    };
    format!(
        "WITH counting AS (SELECT entity_id AS n, entity_id AS id FROM dl.pins \
             WHERE kind = ?1 AND gone = 0), \
         counted AS ({counted}) \
         SELECT p.entity_id, ifnull(c.tracks, 0), ifnull(c.bytes, 0), p.gone \
         FROM dl.pins p LEFT JOIN counted c ON c.n = p.entity_id \
         WHERE p.kind = ?1 ORDER BY p.pinned_at, p.entity_id"
    )
}

/// What the device holds for each pin, gone ones included, the library's pin first, then each
/// kind's in the order they were made. A track under two pins counts in both. Reads every pin and,
/// for each, the rows of the tracks it reaches, so it is read when asked, never on a change.
pub fn usage(conn: &Connection) -> rusqlite::Result<Vec<Usage>> {
    let mut found = Vec::new();
    for kind in [Kind::Library, Kind::Artist, Kind::Album, Kind::Playlist, Kind::Track] {
        let mut statement = conn.prepare_cached(&usage_statement(kind))?;
        let rows = statement.query_map([kind.name()], |row| {
            Ok(Usage {
                kind,
                id: row.get(0)?,
                tracks: row.get(1)?,
                bytes: row.get(2)?,
                gone: row.get(3)?,
            })
        })?;
        for row in rows {
            found.push(row?);
        }
    }
    Ok(found)
}
