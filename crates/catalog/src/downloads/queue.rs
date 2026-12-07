//! The work the download engine takes from the sidecar: the rows to fetch ([`next`], [`next_due`]),
//! what becomes of each fetch ([`begin`], [`recorded`], [`began`], [`complete`], [`fail`],
//! [`undecodable`]), the copy a row holds ([`held`], [`repair`]), what the start repair checks
//! ([`done_after`], [`untracked`]), the rows to delete ([`unwanted`], [`forget`]), the extras to
//! fetch ahead of audio ([`needs_extras`]) and keep ([`put_extras`], [`extras`], [`lyrics`]), a
//! re-key ([`requeue_all`]), the just-created mark ([`just_created`], [`set_just_created`]) and
//! the totals a status shows ([`summary`]) and the tracks with lyrics a search keeps
//! ([`lyric_tracks`]). Each statement reads the rows it touches through an index of
//! `downloads/schema.sql`, never the table, except [`lyric_tracks`], which reads the catalog's
//! index of the tracks that have lyrics and probes each one's sidecar row by its key.

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::Json;

/// The pause after a row's first failure, in milliseconds, doubled by each failure after it.
const BACKOFF_MS: i64 = 5_000;

/// The longest pause before a failed row is tried again, in milliseconds.
const BACKOFF_CAP_MS: i64 = 300_000;

/// The statement over the rows a re-key has still to queue again: the tracks of rows holding a
/// file, a revision or bytes (the predicate of index `downloads_held`) and of every body, at most
/// `?1` of them.
const HELD: &str = "\
    SELECT track_id FROM (SELECT track_id FROM dl.downloads INDEXED BY downloads_held \
        WHERE state IN ('done', 'failed') OR audio_rev IS NOT NULL OR extras_rev IS NOT NULL \
        OR bytes <> 0 LIMIT ?1) \
    UNION SELECT track_id FROM (SELECT track_id FROM dl.lyrics LIMIT ?1) \
    UNION SELECT track_id FROM (SELECT track_id FROM dl.waveforms LIMIT ?1) \
    LIMIT ?1";

/// Whether the row `d` holds a file the device can play: `done`, or queued again or failed while
/// it still holds the whole file of a previous fetch, whose audio the server has since replaced
/// ([`begin`] gives up its bytes before anything can cut the file short).
pub(super) const PLAYABLE: &str = "(d.state = 'done' OR d.state IN ('queued', 'failed') \
     AND d.bytes > 0 AND d.bytes = d.size AND d.etag IS NOT NULL)";

/// What [`undecodable`] did about a file that would not decode.
#[derive(Debug, PartialEq, Eq)]
pub enum Undecodable {
    /// The first failure, or a file whose audio the server has replaced: the row is queued again,
    /// to fetch the file anew.
    Repair,
    /// The file fetched anew failed the same way: the row is `unplayable`.
    Unplayable,
    /// The row no longer holds the file of that ETag, and is untouched.
    Stale,
}

/// A count of rows and the bytes they hold.
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub struct Count {
    pub items: i64,
    pub bytes: i64,
}

/// The downloads in numbers, as [`summary`] reads them from the counted totals.
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub queued: Count,
    pub downloading: Count,
    pub done: Count,
    pub failed: Count,
    pub unplayable: Count,
    /// The tracks in any state that are wanted.
    pub wanted: i64,
    /// The wanted tracks that are `done`.
    pub wanted_done: i64,
    /// The wanted tracks that are `unplayable`, which never become `done`.
    pub wanted_unplayable: i64,
    /// The art held.
    pub art: Count,
}

/// The tracks of up to `n` wanted rows that are `queued`, or `failed` and due at `now`, soonest
/// first, leaving out a track whose file the library no longer has.
pub fn next(conn: &Connection, now: i64, n: u32) -> rusqlite::Result<Vec<i64>> {
    conn.prepare_cached(
        "SELECT d.track_id FROM dl.downloads d INDEXED BY downloads_queue \
         WHERE d.wanted = 1 AND d.state IN ('queued', 'failed') AND d.retry_at <= ?1 \
         AND NOT EXISTS (SELECT 1 FROM main.tracks t \
             WHERE t.id = d.track_id AND t.missing_since IS NOT NULL) \
         ORDER BY d.retry_at LIMIT ?2",
    )?
    .query_map(params![now, n], |row| row.get(0))?
    .collect()
}

/// When the first row [`next`] leaves for later becomes due: the soonest `retry_at` of the wanted
/// rows still to fetch whose track the library has a file for, if there are any.
pub fn next_due(conn: &Connection) -> rusqlite::Result<Option<i64>> {
    conn.prepare_cached(
        "SELECT d.retry_at FROM dl.downloads d INDEXED BY downloads_queue \
         WHERE d.wanted = 1 AND d.state IN ('queued', 'failed') \
         AND NOT EXISTS (SELECT 1 FROM main.tracks t \
             WHERE t.id = d.track_id AND t.missing_since IS NOT NULL) \
         ORDER BY d.retry_at LIMIT 1",
    )?
    .query_row([], |row| row.get(0))
    .optional()
}

/// What a fetch of a row's file goes on from: the ETag and length [`began`] recorded for the file
/// on disk, the track's audio revision now, and the length of the track's file the catalog gives,
/// what the file is expected to take before its first answer says.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recorded {
    pub etag: Option<String>,
    pub total: Option<i64>,
    pub audio_rev: i64,
    pub file_size: i64,
}

/// What a fetch of the track's file goes on from, or nothing where the row or the track is gone.
pub fn recorded(conn: &Connection, track: i64) -> rusqlite::Result<Option<Recorded>> {
    conn.prepare_cached(
        "SELECT d.etag, d.size, t.audio_rev, t.file_size FROM dl.downloads d \
         JOIN main.tracks t ON t.id = d.track_id WHERE d.track_id = ?1",
    )?
    .query_row([track], |row| {
        Ok(Recorded {
            etag: row.get(0)?,
            total: row.get(1)?,
            audio_rev: row.get(2)?,
            file_size: row.get(3)?,
        })
    })
    .optional()
}

/// Records the ETag and length of the file the row's fetch has started from byte 0, so a fetch cut
/// short goes on only against them. A `decode` error goes unless the ETag is the one it was
/// recorded against, as [`complete`] keeps it.
pub fn began(conn: &Connection, track: i64, etag: &str, total: i64) -> rusqlite::Result<()> {
    conn.prepare_cached(
        "UPDATE dl.downloads SET size = ?3, \
         error = iif(error = 'decode' AND etag IS ?2, error, NULL), etag = ?2 \
         WHERE track_id = ?1",
    )?
    .execute(params![track, etag, total])?;
    Ok(())
}

/// Marks the row as being fetched, holding no bytes: the fetch may cut short a file it held whole.
pub fn begin(conn: &Connection, track: i64) -> rusqlite::Result<()> {
    conn.prepare_cached(
        "UPDATE dl.downloads SET state = 'downloading', bytes = 0 WHERE track_id = ?1",
    )?
    .execute([track])?;
    Ok(())
}

/// Marks the row `done` with its file of `size` bytes whole, of `etag` and of `audio_rev`. A
/// `decode` error stays while the ETag is the one it was recorded against.
pub fn complete(
    conn: &Connection,
    track: i64,
    size: i64,
    etag: &str,
    audio_rev: i64,
) -> rusqlite::Result<()> {
    conn.prepare_cached(
        "UPDATE dl.downloads SET state = 'done', size = ?2, bytes = ?2, audio_rev = ?4, \
         attempts = 0, retry_at = 0, \
         error = iif(error = 'decode' AND etag IS ?3, error, NULL), etag = ?3 \
         WHERE track_id = ?1",
    )?
    .execute(params![track, size, etag, audio_rev])?;
    Ok(())
}

/// Marks the row `failed` with `error`, to be tried again after a pause that starts at 5 s and
/// doubles with each failure up to 5 min. `now` is in milliseconds.
pub fn fail(conn: &Connection, track: i64, error: &str, now: i64) -> rusqlite::Result<()> {
    conn.prepare_cached(
        "UPDATE dl.downloads SET state = 'failed', error = ?2, \
         retry_at = ?3 + min(?4 << min(attempts, 6), ?5), attempts = attempts + 1 \
         WHERE track_id = ?1",
    )?
    .execute(params![track, error, now, BACKOFF_MS, BACKOFF_CAP_MS])?;
    Ok(())
}

/// Records that the file of `etag` held for the row would not decode. A file whose audio the
/// server has replaced is given up, the row already queued for the new one. The caller deletes the
/// file whatever is answered.
pub fn undecodable(conn: &Connection, track: i64, etag: &str) -> rusqlite::Result<Undecodable> {
    let tx = conn.unchecked_transaction()?;
    let first = tx
        .prepare_cached(
            "UPDATE dl.downloads SET error = 'decode', state = 'queued', bytes = 0 \
             WHERE track_id = ?1 AND state = 'done' AND etag IS ?2 AND error IS NOT 'decode'",
        )?
        .execute(params![track, etag])?;
    let again = tx
        .prepare_cached(
            "UPDATE dl.downloads SET state = 'unplayable', bytes = 0 \
             WHERE track_id = ?1 AND state = 'done' AND etag IS ?2 AND error = 'decode'",
        )?
        .execute(params![track, etag])?;
    let replaced = tx
        .prepare_cached(&format!(
            "UPDATE dl.downloads AS d SET bytes = 0 \
             WHERE track_id = ?1 AND state <> 'done' AND etag IS ?2 AND {PLAYABLE}"
        ))?
        .execute(params![track, etag])?;
    tx.commit()?;
    Ok(match (first, again, replaced) {
        (1, _, _) | (_, _, 1) => Undecodable::Repair,
        (_, 1, _) => Undecodable::Unplayable,
        _ => Undecodable::Stale,
    })
}

/// The ETag of the file the row holds whole and playable: `done`, or queued again or failed with
/// the whole file of a previous fetch still held. With `current`, only a `done` row's: a copy
/// known to be behind the server's does not count.
pub fn held(conn: &Connection, track: i64, current: bool) -> rusqlite::Result<Option<String>> {
    let etag = conn
        .prepare_cached(&format!(
            "SELECT etag FROM dl.downloads d \
             WHERE track_id = ?1 AND {PLAYABLE} AND (NOT ?2 OR state = 'done')"
        ))?
        .query_row(params![track, current], |row| row.get::<_, Option<String>>(0))
        .optional()?;
    Ok(etag.flatten())
}

/// Queues the row again, to fetch its file anew, if [`held`] still answers it with the file of
/// `etag`, and answers whether it did. Nothing else in the row changes.
pub fn repair(conn: &Connection, track: i64, etag: &str) -> rusqlite::Result<bool> {
    let queued = conn
        .prepare_cached(&format!(
            "UPDATE dl.downloads AS d SET state = 'queued', bytes = 0 \
             WHERE track_id = ?1 AND etag IS ?2 AND {PLAYABLE}"
        ))?
        .execute(params![track, etag])?;
    Ok(queued == 1)
}

/// Queues again the rows left `downloading`, keeping the bytes they hold.
pub fn requeue_on_start(conn: &Connection) -> rusqlite::Result<()> {
    conn.prepare_cached(
        "UPDATE dl.downloads INDEXED BY downloads_active SET state = 'queued' \
         WHERE state = 'downloading'",
    )?
    .execute([])?;
    Ok(())
}

/// The tracks of up to `n` rows no longer wanted, whose files are to be deleted: those un-wanted
/// at or before `before`, and those stamped later than `now`, so a clock set back holds nothing
/// for good (D51). Each is a range of the index, so rows still in their grace are never read.
pub fn unwanted(conn: &Connection, n: u32, before: i64, now: i64) -> rusqlite::Result<Vec<i64>> {
    conn.prepare_cached(
        "SELECT track_id FROM dl.downloads INDEXED BY downloads_unwanted \
         WHERE wanted = 0 AND unwanted_at <= ?1 \
         UNION ALL SELECT track_id FROM dl.downloads INDEXED BY downloads_unwanted \
         WHERE wanted = 0 AND unwanted_at > ?2 LIMIT ?3",
    )?
    // Past `before` as well, so the ranges never meet
    .query_map(params![before, now.max(before), n], |row| row.get(0))?
    .collect()
}

/// A `done` row: its track and the ETag of its whole file.
#[derive(Debug, PartialEq, Eq)]
pub struct Done {
    pub track: i64,
    pub etag: String,
}

/// Up to `n` of the `done` rows whose track is after `after`, by track, for the start repair to
/// check against the files on disk.
pub fn done_after(conn: &Connection, after: i64, n: u32) -> rusqlite::Result<Vec<Done>> {
    // The index's predicate restated, so the planner may read the rows through it.
    conn.prepare_cached(
        "SELECT track_id, etag FROM dl.downloads INDEXED BY downloads_held \
         WHERE (state IN ('done', 'failed') OR audio_rev IS NOT NULL OR extras_rev IS NOT NULL \
             OR bytes <> 0) \
         AND state = 'done' AND etag IS NOT NULL AND track_id > ?1 ORDER BY track_id LIMIT ?2",
    )?
    .query_map(params![after, n], |row| Ok(Done { track: row.get(0)?, etag: row.get(1)? }))?
    .collect()
}

/// Those of `tracks` that have no row, whose files the start repair deletes.
pub fn untracked(conn: &Connection, tracks: &[i64]) -> rusqlite::Result<Vec<i64>> {
    conn.prepare_cached(
        "SELECT value FROM json_each(?1) \
         WHERE NOT EXISTS (SELECT 1 FROM dl.downloads WHERE track_id = value)",
    )?
    .query_map([Json(tracks)], |row| row.get(0))?
    .collect()
}

/// Removes the rows of `tracks` and their lyrics and waveforms, in one transaction, except a row
/// wanted again: it stays as it is, for the start repair or the player to find its file gone.
pub fn forget(conn: &Connection, tracks: &[i64]) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    for &track in tracks {
        let gone = tx
            .prepare_cached("DELETE FROM dl.downloads WHERE track_id = ?1 AND wanted = 0")?
            .execute([track])?;
        if gone == 1 {
            for table in ["lyrics", "waveforms"] {
                tx.prepare_cached(&format!("DELETE FROM dl.{table} WHERE track_id = ?1"))?
                    .execute([track])?;
            }
        }
    }
    tx.commit()
}

/// The tracks of up to `n` wanted rows, not `unplayable`, whose lyrics and waveform are to be
/// fetched.
pub fn needs_extras(conn: &Connection, n: u32) -> rusqlite::Result<Vec<i64>> {
    conn.prepare_cached(
        "SELECT track_id FROM dl.downloads INDEXED BY downloads_extras \
         WHERE wanted = 1 AND extras_rev IS NULL AND state <> 'unplayable' LIMIT ?1",
    )?
    .query_map([n], |row| row.get(0))?
    .collect()
}

/// One track's lyrics and waveform as the engine fetched, sealed and hands over: opaque bytes, empty
/// where the server had none, with the revision of the answer they came in, or `None` for the
/// revision the catalog holds for the track now (0 if it has none), where the answer left it out.
#[derive(Debug, PartialEq, Eq)]
pub struct ExtrasItem {
    pub track: i64,
    pub rev: Option<i64>,
    pub lyrics: Vec<u8>,
    pub waveform: Vec<u8>,
}

/// Stores the bodies of every item in one transaction, each for a row that still exists and is
/// wanted (any other gets nothing), and sets its `extras_rev` to the item's revision, or leaves it
/// NULL where the catalog's revision for the track is already ahead, so the row is asked again.
pub fn put_extras(conn: &Connection, items: &[ExtrasItem]) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    for item in items {
        let kept = tx
            .prepare_cached(
                "UPDATE dl.downloads SET extras_rev = iif(?2 IS NULL OR ?2 >= t.rev, \
                     coalesce(?2, t.rev, 0), NULL) \
                 FROM (SELECT (SELECT extras_rev FROM main.tracks WHERE id = ?1) AS rev) t \
                 WHERE track_id = ?1 AND wanted = 1",
            )?
            .execute(params![item.track, item.rev])?;
        if kept == 0 {
            continue;
        }
        for (table, body) in [("lyrics", &item.lyrics), ("waveforms", &item.waveform)] {
            tx.prepare_cached(&format!(
                "INSERT INTO dl.{table} (track_id, body) VALUES (?1, ?2) \
                 ON CONFLICT DO UPDATE SET body = excluded.body"
            ))?
            .execute(params![item.track, body])?;
        }
    }
    tx.commit()
}

/// The lyrics and waveform bodies held for the track, or nothing where it holds none. With
/// `current`, only bodies the row's `extras_rev` says are current answer: one known to be behind,
/// empty or not, answers nothing.
pub fn extras(
    conn: &Connection,
    track: i64,
    current: bool,
) -> rusqlite::Result<Option<(Vec<u8>, Vec<u8>)>> {
    conn.prepare_cached(
        "SELECT l.body, w.body FROM dl.lyrics l JOIN dl.waveforms w USING (track_id) \
         WHERE track_id = ?1 AND (NOT ?2 OR EXISTS (SELECT 1 FROM dl.downloads \
             WHERE track_id = ?1 AND extras_rev IS NOT NULL))",
    )?
    .query_row(params![track, current], |row| Ok((row.get(0)?, row.get(1)?)))
    .optional()
}

/// Up to `n` lyrics bodies held, empty ones left out, of the tracks after `after`, by track.
pub fn lyrics(conn: &Connection, after: i64, n: u32) -> rusqlite::Result<Vec<(i64, Vec<u8>)>> {
    conn.prepare_cached(
        "SELECT track_id, body FROM dl.lyrics WHERE track_id > ?1 AND length(body) > 0 \
         ORDER BY track_id LIMIT ?2",
    )?
    .query_map(params![after, n], |row| Ok((row.get(0)?, row.get(1)?)))?
    .collect()
}

/// The lyrics bodies held of the tracks `ids` names, by track, in one statement: an empty body, a
/// track with none and an ID named twice are left out or read once.
pub fn lyrics_by_ids(conn: &Connection, ids: &[i64]) -> rusqlite::Result<Vec<(i64, Vec<u8>)>> {
    conn.prepare_cached(
        "SELECT track_id, body FROM dl.lyrics \
         WHERE track_id IN (SELECT value FROM json_each(?1)) AND length(body) > 0",
    )?
    .query_map([Json(ids)], |row| Ok((row.get(0)?, row.get(1)?)))?
    .collect()
}

/// Whether the downloads sidecar is attached to `conn` as `dl`.
pub fn sidecar_attached(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM pragma_database_list WHERE name = 'dl')",
        [],
        |row| row.get(0),
    )
}

/// The tracks of library `?1` that have lyrics, ascending, read from index `tracks_with_lyrics`
/// alone: a library with none reads an empty range.
const WITH_LYRICS: &str = "SELECT t.id FROM tracks t INDEXED BY tracks_with_lyrics \
    WHERE t.library_id = ?1 AND t.lyrics_kind <> 'none'";

/// The condition, added to [`WITH_LYRICS`], that a track's lyrics are not held: its sidecar row,
/// if any, has no `extras_rev`.
const UNHELD: &str = " AND NOT EXISTS \
    (SELECT 1 FROM dl.downloads d WHERE d.track_id = t.id AND d.extras_rev IS NOT NULL)";

/// What [`lyric_tracks`] found of the tracks it looks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Found {
    /// The library has none.
    Nothing,
    /// The library has some, none of them kept.
    NoneKept,
    /// One at least is kept.
    Kept,
}

/// Whether `keeps` accepts any track of `library` that has lyrics (`lyrics_kind` is not `none`),
/// or, with `unheld`, any whose lyrics are also not held. It stops at the first kept. Held lyrics
/// are those of a sidecar row whose `extras_rev` is set; with no sidecar attached none is held.
pub fn lyric_tracks(
    conn: &Connection,
    library: i64,
    unheld: bool,
    keeps: impl Fn(i64) -> bool,
) -> rusqlite::Result<Found> {
    let held = if unheld && sidecar_attached(conn)? { UNHELD } else { "" };
    let mut statement = conn.prepare_cached(&format!("{WITH_LYRICS}{held}"))?;
    let mut rows = statement.query([library])?;
    let mut found = Found::Nothing;
    while let Some(row) = rows.next()? {
        if keeps(row.get(0)?) {
            return Ok(Found::Kept);
        }
        found = Found::NoneKept;
    }
    Ok(found)
}

/// The check value of the key the library's files and bodies were written under, if one was set.
pub fn key_check(conn: &Connection) -> rusqlite::Result<Option<Vec<u8>>> {
    let value = conn
        .query_row("SELECT value FROM dl.state WHERE name = 'key_check'", [], |row| {
            row.get::<_, Option<Vec<u8>>>(0)
        })
        .optional()?;
    Ok(value.flatten())
}

/// Sets the check value of the key the library's files and bodies are written under.
pub fn set_key_check(conn: &Connection, value: &[u8]) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO dl.state (name, value) VALUES ('key_check', ?1) \
         ON CONFLICT DO UPDATE SET value = excluded.value",
        [value],
    )?;
    Ok(())
}

/// Whether the sidecar is marked just created, the pins of any audio directory beside it lost
/// (D53).
pub fn just_created(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row("SELECT EXISTS (SELECT 1 FROM dl.state WHERE name = 'created')", [], |row| {
        row.get(0)
    })
}

/// Marks the sidecar just created, or with `created` false lifts the mark.
pub fn set_just_created(conn: &Connection, created: bool) -> rusqlite::Result<()> {
    let sql = if created {
        "INSERT INTO dl.state (name) VALUES ('created') ON CONFLICT DO NOTHING"
    } else {
        "DELETE FROM dl.state WHERE name = 'created'"
    };
    conn.execute(sql, [])?;
    Ok(())
}

/// Queues the library's downloads again after a re-key, at most `limit` (at least 1) rows at a
/// time, and returns how many rows and art items are still to do, each kind counted up to `limit`
/// so a call reads no more than a slice or two, to be called again until it returns 0. A row
/// that holds a file, a revision, a body or bytes is set `queued` with no revision, ETag, size,
/// bytes or error and no lyrics or waveform, `unplayable` rows included (their file
/// was deleted, but a revision or bytes they hold are reset like any other row's). Once no row
/// is left the art is marked not held, then the `key_check` row is removed with the last of
/// either. Pins and `wanted` are untouched.
pub fn requeue_all(conn: &Connection, limit: u32) -> rusqlite::Result<u32> {
    let limit = limit.max(1);
    let tx = conn.unchecked_transaction()?;
    let tracks: Vec<i64> = tx
        .prepare_cached(HELD)?
        .query_map([limit], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    if tracks.is_empty() {
        tx.prepare_cached(
            "UPDATE dl.art SET done = 0, bytes = 0 WHERE image_key IN \
             (SELECT image_key FROM dl.art INDEXED BY art_held WHERE done = 1 OR bytes <> 0 \
              LIMIT ?1)",
        )?
        .execute([limit])?;
    } else {
        let ids = Json(&tracks);
        tx.prepare_cached(
            "UPDATE dl.downloads SET state = 'queued', audio_rev = NULL, extras_rev = NULL, \
             size = NULL, bytes = 0, etag = NULL, attempts = 0, retry_at = 0, error = NULL \
             WHERE track_id IN (SELECT value FROM json_each(?1))",
        )?
        .execute(params![ids])?;
        for table in ["lyrics", "waveforms"] {
            tx.prepare_cached(&format!(
                "DELETE FROM dl.{table} WHERE track_id IN (SELECT value FROM json_each(?1))"
            ))?
            .execute(params![ids])?;
        }
    }
    let remaining: u32 = tx.query_row(
        &format!(
            "SELECT (SELECT count(*) FROM ({HELD})) \
             + (SELECT count(*) FROM (SELECT 1 FROM dl.art INDEXED BY art_held \
                WHERE done = 1 OR bytes <> 0 LIMIT ?1))"
        ),
        [limit],
        |row| row.get(0),
    )?;
    if remaining == 0 {
        tx.execute("DELETE FROM dl.state WHERE name = 'key_check'", [])?;
    }
    tx.commit()?;
    Ok(remaining)
}

/// The downloads in numbers, from the counted totals alone.
pub fn summary(conn: &Connection) -> rusqlite::Result<Summary> {
    let mut summary = Summary::default();
    let mut totals = conn.prepare_cached(
        "SELECT kind, state, wanted, items, bytes FROM dl.download_totals WHERE items <> 0",
    )?;
    let mut rows = totals.query([])?;
    while let Some(row) = rows.next()? {
        let (kind, state, wanted, items, bytes): (String, String, bool, i64, i64) =
            (row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?);
        let count = match (kind.as_str(), state.as_str()) {
            ("art", "done") => &mut summary.art,
            ("art", _) => continue,
            (_, "queued") => &mut summary.queued,
            (_, "downloading") => &mut summary.downloading,
            (_, "done") => &mut summary.done,
            (_, "failed") => &mut summary.failed,
            _ => &mut summary.unplayable,
        };
        count.items += items;
        count.bytes += bytes;
        if kind == "track" && wanted {
            summary.wanted += items;
            match state.as_str() {
                "done" => summary.wanted_done += items,
                "unplayable" => summary.wanted_unplayable += items,
                _ => {}
            }
        }
    }
    Ok(summary)
}

#[cfg(test)]
mod tests;
