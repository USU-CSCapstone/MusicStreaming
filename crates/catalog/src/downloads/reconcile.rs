//! Keeping `wanted` current from what changed, without walking the library: a feed slice's
//! touched IDs ([`reconcile`]), an account-side change's before and after ([`scope_mark`] and
//! [`scope_reconcile`]), and pins whose entity was re-created under a new ID ([`follow_pins`]).

use rusqlite::{Connection, OptionalExtension, ToSql, params};

use super::{Kind, Sample, idle, recompute, sample, statements};
use crate::Json;

#[cfg(test)]
mod tests;

/// What a change to the catalog touched, by ID. Deleted entities' IDs included.
#[derive(Debug, Default)]
pub struct Touched {
    pub tracks: Vec<i64>,
    pub albums: Vec<i64>,
    pub artists: Vec<i64>,
}

/// Recomputes `wanted` and the revisions for the tracks `touched` reaches, in one transaction:
/// each touched track, every track of a touched album, every track crediting a touched artist on
/// itself or on its album, for an artist that carries a pin. A touched track that no longer exists
/// is unwanted from its ID. A row un-wanted is stamped `now`, as a library-side change (D51). The
/// caller keeps each call to a few hundred tracks, and calls [`follow_pins`] first, so a pin whose
/// album or artist was re-created holds its tracks before they are recomputed.
pub fn reconcile(conn: &Connection, touched: &Touched, now: i64) -> rusqlite::Result<()> {
    if idle(conn)? {
        return Ok(());
    }
    let tx = conn.unchecked_transaction()?;
    recompute_touched(&tx, touched, now)?;
    tx.commit()
}

/// Recomputes what `touched` reaches, a row un-wanted stamped `now`.
fn recompute_touched(conn: &Connection, touched: &Touched, now: i64) -> rusqlite::Result<()> {
    let Touched { tracks, albums, artists } = touched;
    recompute(conn, &touched_statements(), params![now, Json(tracks), Json(albums), Json(artists)])
}

/// Marks the tracks an account-side change may change the wants of: those in pinned playlists
/// and the hidden ones, in a temp table. Marked twice without a [`scope_reconcile`] between, the
/// first mark stands, so the changes after it are all reconciled.
pub fn scope_mark(conn: &Connection) -> rusqlite::Result<()> {
    if idle(conn)? {
        return Ok(());
    }
    conn.execute_batch(&format!("CREATE TEMP TABLE IF NOT EXISTS dl_scope_mark AS {SCOPE}"))
}

/// Recomputes at most `limit` (at least 1) of the tracks in the marked set or the set now but not
/// both, and returns how many remain, to be called again until none do. The first call after
/// [`scope_mark`] fixes that difference, so later changes to the sets cannot keep it from ending.
/// A row un-wanted is stamped 0, as an account-side change (D51). Idle, it drops both tables, so a
/// mark left from before cannot stand for the next change.
pub fn scope_reconcile(conn: &Connection, limit: u32) -> rusqlite::Result<u32> {
    if idle(conn)? {
        conn.execute_batch(
            "DROP TABLE IF EXISTS temp.dl_scope_mark; DROP TABLE IF EXISTS temp.dl_scope_todo",
        )?;
        return Ok(0);
    }
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch("CREATE TEMP TABLE IF NOT EXISTS dl_scope_todo (id INTEGER PRIMARY KEY)")?;
    let marked: bool = tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM temp.sqlite_schema WHERE name = 'dl_scope_mark')",
        [],
        |row| row.get(0),
    )?;
    if marked {
        tx.execute(
            &format!(
                "WITH s(id, hidden) AS ({SCOPE}) INSERT OR IGNORE INTO temp.dl_scope_todo \
                 SELECT id FROM (SELECT id, hidden FROM temp.dl_scope_mark EXCEPT SELECT * FROM s) \
                 UNION ALL \
                 SELECT id FROM (SELECT * FROM s EXCEPT SELECT id, hidden FROM temp.dl_scope_mark)"
            ),
            [],
        )?;
        tx.execute_batch("DROP TABLE temp.dl_scope_mark")?;
    }
    let last: i64 = tx
        .query_row(
            "SELECT id FROM temp.dl_scope_todo ORDER BY id LIMIT 1 OFFSET ?1",
            [limit.max(1) - 1],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or(i64::MAX);
    recompute(&tx, &scope_statements(), params![last])?;
    tx.execute("DELETE FROM temp.dl_scope_todo WHERE id <= ?1", [last])?;
    let remaining =
        tx.query_row("SELECT count(*) FROM temp.dl_scope_todo", [], |row| row.get(0))?;
    tx.commit()?;
    Ok(remaining)
}

/// Keeps each pin that is not gone and not on a library on its entity, and returns those marked
/// gone now (D14):
///
/// - one whose entity exists and still covers a track that is not missing keeps it, its sample
///   taken again when the sample track is no longer its own or has gone missing;
/// - an album or artist pin whose entity no longer exists, or is left with missing tracks alone,
///   follows its sample track to the album it is on now, or the artist now at its place in the
///   credits, merging with a pin already there, and the tracks of both entities are recomputed.
///   A missing track left on the old entity is under no pin from then on, so a complete file of
///   it is no longer kept. A missing sample leads nowhere, so a pin whose every track is missing
///   stays as it is, and is read for a track to sample at every call;
/// - any other is marked gone, and wants nothing, only when `settled`: until the catalog is caught
///   up and the device's own changes answered, its entity may yet come back or its sample move.
///
/// A row un-wanted by a recompute is stamped `now`, as a library-side change (D51).
pub fn follow_pins(
    conn: &Connection,
    settled: bool,
    now: i64,
) -> rusqlite::Result<Vec<(Kind, i64)>> {
    let tx = conn.unchecked_transaction()?;
    let mut gone = Vec::new();
    for kind in [Kind::Track, Kind::Album, Kind::Artist, Kind::Playlist] {
        let pins: Vec<(i64, Sample)> = tx
            .prepare_cached(
                "SELECT entity_id, sample_track_id, sample_position, sample_credit FROM dl.pins \
                 WHERE kind = ?1 AND gone = 0",
            )?
            .query_map([kind.name()], |row| {
                Ok((row.get(0)?, (row.get(1)?, row.get(2)?, row.get(3)?)))
            })?
            .collect::<rusqlite::Result<_>>()?;
        for (id, held) in pins {
            let target = target(&tx, kind, id, &held)?;
            if target == Some(id) {
                continue;
            }
            let exists: bool =
                tx.prepare_cached(kind.exists())?.query_row([id], |row| row.get(0))?;
            if exists {
                let fresh = sample(&tx, kind, id)?;
                if fresh.0.is_some() {
                    if fresh != held {
                        tx.execute(
                            "UPDATE dl.pins SET sample_track_id = ?3, sample_position = ?4, \
                             sample_credit = ?5 WHERE kind = ?1 AND entity_id = ?2",
                            params![kind.name(), id, fresh.0, fresh.1, fresh.2],
                        )?;
                    }
                    continue;
                }
                // An entity left with no track to sample keeps its pin and its old sample until
                // that sample leads elsewhere: missing tracks alone may hold it in the catalog
                // after the rest were re-created under a new ID.
                if target.is_none() {
                    continue;
                }
            }
            // Only an album or an artist leads elsewhere: a track or a playlist leads to itself.
            let reached = match target {
                Some(new) => {
                    tx.execute(
                        "UPDATE OR REPLACE dl.pins SET entity_id = ?3 \
                         WHERE kind = ?1 AND entity_id = ?2",
                        params![kind.name(), id, new],
                    )?;
                    vec![id, new]
                }
                None if settled => {
                    tx.execute(
                        "UPDATE dl.pins SET gone = 1 WHERE kind = ?1 AND entity_id = ?2",
                        params![kind.name(), id],
                    )?;
                    gone.push((kind, id));
                    vec![id]
                }
                None => continue,
            };
            let mut touched = Touched::default();
            match kind {
                Kind::Track => touched.tracks = reached,
                Kind::Album => touched.albums = reached,
                Kind::Artist => {
                    // Only a pinned artist reaches its tracks, and `id` no longer is one: the
                    // missing tracks that still credit it are named.
                    touched.tracks = credited(&tx, id)?;
                    touched.artists = reached;
                }
                // A deleted playlist's items went with it, so it reaches no track.
                Kind::Playlist | Kind::Library => {}
            }
            recompute_touched(&tx, &touched, now)?;
        }
    }
    tx.commit()?;
    Ok(gone)
}

/// The tracks that credit the artist `id` on themselves or on their album.
fn credited(conn: &Connection, id: i64) -> rusqlite::Result<Vec<i64>> {
    conn.prepare_cached(
        "SELECT track_id FROM main.track_artists WHERE artist_id = ?1 \
         UNION SELECT t.id FROM main.album_artists a CROSS JOIN main.tracks t \
         WHERE a.artist_id = ?1 AND t.album_id = a.album_id",
    )?
    .query_map([id], |row| row.get(0))?
    .collect()
}

impl Kind {
    /// Whether the entity `?1` exists.
    fn exists(self) -> &'static str {
        match self {
            Kind::Track => "SELECT EXISTS (SELECT 1 FROM main.tracks WHERE id = ?1)",
            Kind::Album => "SELECT EXISTS (SELECT 1 FROM main.albums WHERE id = ?1)",
            Kind::Artist => "SELECT EXISTS (SELECT 1 FROM main.artists WHERE id = ?1)",
            Kind::Playlist => "SELECT EXISTS (SELECT 1 FROM main.playlists WHERE id = ?1)",
            Kind::Library => "SELECT EXISTS (SELECT 1 FROM main.libraries WHERE id = ?1)",
        }
    }
}

/// The existing entity of `kind` a pin with the sample `held` now leads to: the sample track
/// itself, the album it is on, the artist at the sample's place in its credits, or the playlist
/// `entity` if it still holds the track. `None` with no sample, when that entity does not exist,
/// or for an album or an artist while the sample is missing.
fn target(
    conn: &Connection,
    kind: Kind,
    entity: i64,
    held: &Sample,
) -> rusqlite::Result<Option<i64>> {
    let (Some(track), position, credit) = held else {
        return Ok(None);
    };
    let (sql, params): (&str, &[&dyn ToSql]) = match kind {
        Kind::Track => ("SELECT id FROM main.tracks WHERE id = ?1", &[track]),
        Kind::Album => (
            "SELECT al.id FROM main.tracks t CROSS JOIN main.albums al \
             WHERE t.id = ?1 AND t.missing_since IS NULL AND al.id = t.album_id",
            &[track],
        ),
        Kind::Artist => (
            "SELECT ar.id FROM main.tracks t CROSS JOIN main.track_artists a \
             CROSS JOIN main.artists ar WHERE ?3 = 'track' AND t.id = ?1 \
             AND t.missing_since IS NULL AND a.track_id = t.id AND a.position = ?2 \
             AND ar.id = a.artist_id \
             UNION ALL SELECT ar.id FROM main.tracks t CROSS JOIN main.album_artists a \
             CROSS JOIN main.artists ar WHERE ?3 = 'album' AND t.id = ?1 \
             AND t.missing_since IS NULL AND a.album_id = t.album_id AND a.position = ?2 \
             AND ar.id = a.artist_id",
            &[track, position, credit],
        ),
        Kind::Playlist => (
            "SELECT i.playlist_id FROM main.tracks t CROSS JOIN main.playlist_items i \
             CROSS JOIN main.playlists p WHERE t.id = ?1 AND i.library_id = t.library_id \
             AND i.track_id = t.id AND i.playlist_id = ?2 AND p.id = i.playlist_id LIMIT 1",
            &[track, &entity],
        ),
        Kind::Library => return Ok(Some(entity)),
    };
    conn.prepare_cached(sql)?.query_row(params, |row| row.get(0)).optional()
}

/// The tracks an account-side change can change the wants of, each with the set it is in
/// (`hidden` 0 or 1): those of the pinned playlists not gone, and the hidden ones. A track in both
/// is listed in each, so leaving one of them is a difference.
const SCOPE: &str = "SELECT i.track_id AS id, 0 AS hidden FROM dl.pins p \
    CROSS JOIN main.playlist_items i \
    WHERE p.kind = 'playlist' AND p.gone = 0 AND i.playlist_id = p.entity_id \
    UNION SELECT track_id, 1 FROM main.hidden_tracks";

/// A recompute of what the JSON arrays of track (`?2`), album (`?3`) and artist (`?4`) IDs reach,
/// a row un-wanted stamped `?1`. Each list leads its join, so every catalog read is a key search.
///
/// An artist reaches its tracks only through a pin on it: [`super::WANTED`] reads credits, never
/// the artist's own row, and a change of credits touches the track or album that holds it. So an
/// unpinned artist, however many tracks it credits, costs one key search.
fn touched_statements() -> [String; 5] {
    over(
        "WITH x(id) AS (SELECT value FROM json_each(?2) \
         UNION SELECT t.id FROM json_each(?3) j CROSS JOIN main.tracks t WHERE t.album_id = j.value \
         UNION SELECT a.track_id FROM json_each(?4) j CROSS JOIN dl.pins p \
             CROSS JOIN main.track_artists a \
             WHERE p.kind = 'artist' AND p.entity_id = j.value AND p.gone = 0 \
             AND a.artist_id = p.entity_id \
         UNION SELECT t.id FROM json_each(?4) j CROSS JOIN dl.pins p \
             CROSS JOIN main.album_artists a CROSS JOIN main.tracks t \
             WHERE p.kind = 'artist' AND p.entity_id = j.value AND p.gone = 0 \
             AND a.artist_id = p.entity_id AND t.album_id = a.album_id)",
        "?1",
    )
}

/// A recompute of the account side's remaining tracks up to the ID `?1`, a row un-wanted stamped
/// 0.
fn scope_statements() -> [String; 5] {
    over("WITH x(id) AS (SELECT id FROM temp.dl_scope_todo WHERE id <= ?1)", "0")
}

/// A recompute of the set of track IDs `x` that `with` defines, those with no track included, a
/// row un-wanted stamped by the SQL `unwanted_at`.
fn over(with: &str, unwanted_at: &str) -> [String; 5] {
    statements(with, "x CROSS JOIN main.tracks t WHERE t.id = x.id", "r.track_id IN x", unwanted_at)
}
