//! A library's downloads on a device: the user's pins and each track's download, kept in a
//! sidecar database beside the library's catalog (`downloads/schema.sql`). Every function takes
//! the library's catalog connection, whose `main` is the device schema, with the sidecar attached
//! as `dl`. Device-only: the server never calls this.
//!
//! Which tracks the device should hold is one predicate, [`WANTED`], recomputed for the tracks a
//! change reaches: a [`sweep`] over a range of a library's tracks, which the caller runs in slices
//! after a pin or unpin, and a [`reconcile`] for what a change to the catalog touched. The same
//! pass queues again a file whose audio was replaced and marks lyrics and waveforms behind the
//! track's.

use rusqlite::{Connection, OptionalExtension, ToSql, params};

mod art;
#[cfg(test)]
mod bench;
mod queue;
mod reconcile;
mod status;
#[cfg(test)]
mod tests;

pub use art::{
    ArtPage, art_done, art_due, art_unwanted, forget_art, gather_art, settle_art, want_art,
};
pub use queue::{
    Count, Done, ExtrasItem, Found, Recorded, Summary, Undecodable, began, begin, complete,
    done_after, extras, fail, forget, held, just_created, key_check, lyric_tracks, lyrics,
    lyrics_by_ids, needs_extras, next, next_due, put_extras, recorded, repair, requeue_all,
    requeue_on_start, set_just_created, set_key_check, sidecar_attached, summary, undecodable,
    untracked, unwanted,
};
pub use reconcile::{Touched, follow_pins, reconcile, scope_mark, scope_reconcile};
pub use status::{Status, Usage, status, usage};

/// The sidecar schema's version, stamped as `dl.user_version`.
pub const VERSION: i32 = 1;

/// The sidecar's DDL, every name in `dl`.
const SCHEMA: &str = include_str!("downloads/schema.sql");

/// The sidecar's schema name, as the pragmas take it.
const DL: Option<&str> = Some("dl");

/// What [`migrate`] found the sidecar to be.
#[derive(Debug, PartialEq, Eq)]
pub enum Migrated {
    /// At [`VERSION`], created now if it was empty.
    Ready,
    /// Written by a newer build, and left untouched.
    Newer,
}

/// What a pin is on. A library pin's ID is the library's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Track,
    Album,
    Artist,
    Playlist,
    Library,
}

impl Kind {
    /// The kind `pins.kind` spells as `name`, if it is one.
    pub fn named(name: &str) -> Option<Kind> {
        [Kind::Track, Kind::Album, Kind::Artist, Kind::Playlist, Kind::Library]
            .into_iter()
            .find(|kind| kind.name() == name)
    }

    /// The kind as `pins.kind` spells it.
    pub fn name(self) -> &'static str {
        match self {
            Kind::Track => "track",
            Kind::Album => "album",
            Kind::Artist => "artist",
            Kind::Playlist => "playlist",
            Kind::Library => "library",
        }
    }

    /// One track a pin on the entity `?1` covers, and for an artist where the artist stands in
    /// its credits and which list that is: the track's own credits if it has one, otherwise its
    /// album's. An album's or an artist's is never a missing track: the server keeps one on its
    /// old album and credits when the rest are re-created under new IDs, so it leads nowhere.
    fn sample(self) -> &'static str {
        match self {
            Kind::Track => "SELECT id, NULL, NULL FROM main.tracks WHERE id = ?1",
            Kind::Album => {
                "SELECT id, NULL, NULL FROM main.tracks \
                 WHERE album_id = ?1 AND missing_since IS NULL LIMIT 1"
            }
            Kind::Artist => {
                "SELECT a.track_id, a.position, 'track' FROM main.track_artists a \
                 CROSS JOIN main.tracks t WHERE a.artist_id = ?1 AND t.id = a.track_id \
                 AND t.missing_since IS NULL \
                 UNION ALL SELECT t.id, a.position, 'album' \
                 FROM main.album_artists a CROSS JOIN main.tracks t \
                 WHERE a.artist_id = ?1 AND t.album_id = a.album_id AND t.missing_since IS NULL \
                 LIMIT 1"
            }
            Kind::Playlist => {
                "SELECT track_id, NULL, NULL FROM main.playlist_items WHERE playlist_id = ?1 LIMIT 1"
            }
            Kind::Library => "SELECT id, NULL, NULL FROM main.tracks WHERE library_id = ?1 LIMIT 1",
        }
    }
}

/// `WANTED(t)`: whether the device should hold the track `t`. It is pinned through its library,
/// its album, itself, an artist credited on it or on its album, or a playlist holding it, by a pin
/// not gone; it is not hidden; and it is not missing unless its file is already complete, so a
/// missing track keeps a complete file but never waits in the queue. Every join starts from `t`,
/// so each `EXISTS` is one key or covering-index search. The device's file holds only the signed-in
/// user's hidden tracks, so the user is read from any of them once per statement.
const WANTED: &str = "\
    NOT EXISTS (SELECT 1 FROM main.hidden_tracks h \
        WHERE h.user_id = (SELECT user_id FROM main.hidden_tracks LIMIT 1) \
        AND h.library_id = t.library_id AND h.track_id = t.id) \
    AND (t.missing_since IS NULL \
        OR EXISTS (SELECT 1 FROM dl.downloads d WHERE d.track_id = t.id AND d.state = 'done')) \
    AND (EXISTS (SELECT 1 FROM dl.pins p \
            WHERE p.kind = 'library' AND p.entity_id = t.library_id AND p.gone = 0) \
        OR EXISTS (SELECT 1 FROM dl.pins p \
            WHERE p.kind = 'album' AND p.entity_id = t.album_id AND p.gone = 0) \
        OR EXISTS (SELECT 1 FROM dl.pins p \
            WHERE p.kind = 'track' AND p.entity_id = t.id AND p.gone = 0) \
        OR EXISTS (SELECT 1 FROM main.track_artists a CROSS JOIN dl.pins p \
            WHERE a.track_id = t.id \
            AND p.kind = 'artist' AND p.entity_id = a.artist_id AND p.gone = 0) \
        OR EXISTS (SELECT 1 FROM main.album_artists a CROSS JOIN dl.pins p \
            WHERE a.album_id = t.album_id \
            AND p.kind = 'artist' AND p.entity_id = a.artist_id AND p.gone = 0) \
        OR EXISTS (SELECT 1 FROM main.playlist_items i CROSS JOIN dl.pins p \
            WHERE i.library_id = t.library_id AND i.track_id = t.id \
            AND p.kind = 'playlist' AND p.entity_id = i.playlist_id AND p.gone = 0))";

/// Creates the sidecar's tables in an empty `dl` and stamps it with [`VERSION`], in one
/// transaction.
pub fn create(conn: &Connection) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch(SCHEMA)?;
    tx.pragma_update(DL, "user_version", VERSION)?;
    tx.commit()
}

/// Brings the sidecar to [`VERSION`]: an empty one is created, and one a newer build wrote is
/// reported and left as it is.
pub fn migrate(conn: &Connection) -> rusqlite::Result<Migrated> {
    let version: i32 = conn.pragma_query_value(DL, "user_version", |row| row.get(0))?;
    match version {
        0 => create(conn).map(|()| Migrated::Ready),
        v if v > VERSION => Ok(Migrated::Newer),
        _ => Ok(Migrated::Ready),
    }
}

/// Pins the entity `id` of `kind` at `now`, or pins again one that is gone, with one track it
/// covers as its sample. Only the pin is written: the caller sweeps its library for the tracks it
/// reaches.
pub fn pin(conn: &Connection, kind: Kind, id: i64, now: i64) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    let (track, position, credit) = sample(&tx, kind, id)?;
    tx.execute(
        "INSERT INTO dl.pins
             (kind, entity_id, pinned_at, sample_track_id, sample_position, sample_credit)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT DO UPDATE SET gone = 0, sample_track_id = excluded.sample_track_id,
             sample_position = excluded.sample_position, sample_credit = excluded.sample_credit",
        params![kind.name(), id, now, track, position, credit],
    )?;
    tx.commit()
}

/// A sample of the entity `id` of `kind` as [`Kind::sample`] reads it, all `None` when it covers
/// no track.
fn sample(conn: &Connection, kind: Kind, id: i64) -> rusqlite::Result<Sample> {
    let sample = conn
        .prepare_cached(kind.sample())?
        .query_row([id], |row| Ok((Some(row.get(0)?), row.get(1)?, row.get(2)?)))
        .optional()?;
    Ok(sample.unwrap_or_default())
}

/// A pin's sample: its track, and for an artist its place in a credit list and which list.
type Sample = (Option<i64>, Option<i64>, Option<String>);

/// Removes the pin on the entity `id` of `kind`. Only the pin is removed: the caller sweeps its
/// library with the stamp 0, so the tracks it reached free their files at once.
pub fn unpin(conn: &Connection, kind: Kind, id: i64) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM dl.pins WHERE kind = ?1 AND entity_id = ?2", params![kind.name(), id])
        .map(drop)
}

/// Recomputes `wanted` and the revisions for the tracks of `library` from the ID `from` up to and
/// including the `limit`th of them, and for the rows in that range, those whose track is gone
/// included. Returns where the next slice starts, or `None` when this one reached past the
/// library's last track. A whole sweep starts from 0; the caller sizes `limit`, at least 1. A row
/// the slice un-wants is stamped `unwanted_at`: now, or 0 for a sweep an unpin asked for.
pub fn sweep(
    conn: &Connection,
    library: i64,
    from: i64,
    limit: u32,
    unwanted_at: i64,
) -> rusqlite::Result<Option<i64>> {
    let tx = conn.unchecked_transaction()?;
    let last: Option<i64> = tx
        .query_row(RANGE_END, params![library, from, limit.max(1) - 1], |row| row.get(0))
        .optional()?;
    let last_id = last.unwrap_or(i64::MAX);
    recompute(&tx, &sweep_statements(), params![unwanted_at, library, from, last_id])?;
    tx.commit()?;
    Ok(last.and_then(|id| id.checked_add(1)))
}

/// Whether the sidecar holds no pin, no download and no art, read without writing.
pub fn idle(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT NOT EXISTS (SELECT 1 FROM dl.pins) AND NOT EXISTS (SELECT 1 FROM dl.downloads) \
         AND NOT EXISTS (SELECT 1 FROM dl.art)",
        [],
        |row| row.get(0),
    )
}

/// The ID of the `?3 + 1`th track of library `?1` from the ID `?2`, in ID order: a sweep slice's
/// last track.
const RANGE_END: &str = "SELECT id FROM main.tracks \
    WHERE +library_id = ?1 AND id >= ?2 ORDER BY id LIMIT 1 OFFSET ?3";

/// A recompute of the tracks of library `?2` and the rows with IDs from `?3` to `?4`, a row
/// un-wanted stamped `?1`. The library is left out of the index choice, so the range is read by
/// ID alone.
fn sweep_statements() -> [String; 5] {
    statements(
        "",
        "main.tracks t WHERE +t.library_id = ?2 AND t.id BETWEEN ?3 AND ?4",
        "r.track_id BETWEEN ?3 AND ?4",
        "?1",
    )
}

/// The statements of a recompute over a set of tracks, each after `with`. `tracks` is the set as
/// a `FROM` of tracks `t` ending in a `WHERE`, and `rows` the same set as a condition on a
/// download `r`'s `track_id`, which in a sweep's range also takes in rows whose track is gone.
/// `unwanted_at` is the SQL of the stamp a row un-wanted gets (D51):
///
/// 1. the tracks wanted and not yet wanted, inserted as queued or set wanted again with the stamp
///    cleared;
/// 2. the wanted rows done or unplayable whose track's audio revision is not theirs, queued again
///    with their error cleared (D6), before the next statement so that a missing track's file
///    being replaced leaves it unwanted;
/// 3. the rows wanted and no longer so, set unwanted and stamped, keeping their state;
/// 4. the unwanted rows that hold nothing (no bytes, not being fetched, not done, no file begun,
///    no lyrics or waveform), deleted, since there is no file for the deletion pass to wait on;
/// 5. the rows, wanted or not, whose extras revision is behind their track's, set to none so the
///    extras are fetched again (D46). One ahead of the track's is left alone.
///
/// The first skips rows already wanted before evaluating [`WANTED`], so a steady recompute reads
/// each track once and writes nothing.
fn statements(with: &str, tracks: &str, rows: &str, unwanted_at: &str) -> [String; 5] {
    [
        format!(
            "{with} INSERT INTO dl.downloads (track_id, wanted) SELECT t.id, 1 FROM {tracks} \
             AND NOT EXISTS (SELECT 1 FROM dl.downloads d WHERE d.track_id = t.id AND d.wanted = 1) \
             AND {WANTED} \
             ON CONFLICT (track_id) DO UPDATE SET wanted = 1, unwanted_at = NULL"
        ),
        format!(
            "{with} UPDATE dl.downloads AS r SET state = 'queued', error = NULL \
             WHERE {rows} AND r.wanted = 1 AND r.state IN ('done', 'unplayable') \
             AND EXISTS (SELECT 1 FROM main.tracks t \
                 WHERE t.id = r.track_id AND t.audio_rev <> r.audio_rev)"
        ),
        format!(
            "{with} UPDATE dl.downloads AS r SET wanted = 0, unwanted_at = {unwanted_at} \
             WHERE {rows} AND r.wanted = 1 \
             AND NOT EXISTS (SELECT 1 FROM main.tracks t WHERE t.id = r.track_id AND {WANTED})"
        ),
        format!(
            "{with} DELETE FROM dl.downloads AS r WHERE {rows} AND r.wanted = 0 AND r.bytes = 0 \
             AND r.state IN ('queued', 'failed') AND r.etag IS NULL \
             AND NOT EXISTS (SELECT 1 FROM dl.lyrics l WHERE l.track_id = r.track_id) \
             AND NOT EXISTS (SELECT 1 FROM dl.waveforms w WHERE w.track_id = r.track_id)"
        ),
        format!(
            "{with} UPDATE dl.downloads AS r SET extras_rev = NULL WHERE {rows} \
             AND r.extras_rev < (SELECT t.extras_rev FROM main.tracks t WHERE t.id = r.track_id)"
        ),
    ]
}

/// Runs `statements` with `params`.
fn recompute(
    conn: &Connection,
    statements: &[String; 5],
    params: &[&dyn ToSql],
) -> rusqlite::Result<()> {
    for sql in statements {
        conn.prepare_cached(sql)?.execute(params)?;
    }
    Ok(())
}
