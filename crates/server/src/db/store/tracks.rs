//! Tracks as the scanner sees them: applying a batch, and finding a library's tracks by audio
//! key.

use std::path::PathBuf;

use jewelcase_scanner::{AudioKey, Batch, KeyedTrack, UNREAD};
use rusqlite::{Connection, Result, Row, Transaction, params};

use super::SqliteStore;
use super::problems::{clear_problem, clear_problem_of, record_problem};
use super::scans;
use super::upsert::{reread_tags, upsert_track};
use crate::db::catalog::{self, Touched};
use crate::db::feed::{self, Entity, Op};
use crate::db::{DbError, now_ms};

/// Writes `batch` in one transaction: its tracks, tags read again, keys made again, returned files, tracks gone, problems, the
/// derived data they touch, and the scan row it carries, with the row's missing count raised by
/// the tracks the batch marked missing that were not already. Returns that number.
pub fn apply(store: &SqliteStore, lib: i64, batch: Batch) -> Result<i64, DbError> {
    let roots = store.roots.clone();
    store.db.write_blocking(move |tx| {
        let now = now_ms();
        let mut touched = Touched::default();
        for record in &batch.upserts {
            upsert_track(&roots, tx, lib, record, now, &mut touched)?;
        }
        for reread in &batch.rereads {
            reread_tags(tx, lib, reread, now, &mut touched)?;
        }
        for rekey in &batch.rekeys {
            // Only the key and its version: the file is as it was, so nothing else changes and
            // nothing is announced. A track of another library matches no row.
            tx.prepare_cached(
                "UPDATE tracks SET audio_key = ?3, audio_key_version = ?4 \
                 WHERE id = ?1 AND library_id = ?2",
            )?
            .execute(params![
                rekey.track_id,
                lib,
                rekey.audio_key.as_ref().map(|k| k.as_bytes().as_slice()),
                rekey.audio_key_version
            ])?;
        }
        let mut marked = 0;
        for &id in &batch.missing {
            let changed = tx
                .prepare_cached(
                    "UPDATE tracks SET missing_since = ?3 \
                     WHERE id = ?1 AND library_id = ?2 AND missing_since IS NULL",
                )?
                .execute(params![id, lib, now])?;
            if changed > 0 {
                track_changed(tx, lib, id, now, &mut touched)?;
                marked += 1;
            }
        }
        for &id in &batch.returned {
            let changed = tx
                .prepare_cached(
                    "UPDATE tracks SET missing_since = NULL \
                     WHERE id = ?1 AND library_id = ?2 AND missing_since IS NOT NULL",
                )?
                .execute(params![id, lib])?;
            if changed > 0 {
                track_changed(tx, lib, id, now, &mut touched)?;
            }
        }
        for path in &batch.cleared {
            clear_problem(&roots, tx, lib, path)?;
        }
        for path in &batch.cleared_unread {
            clear_problem_of(&roots, tx, lib, path, &UNREAD)?;
        }
        for problem in &batch.problems {
            record_problem(&roots, tx, lib, problem)?;
        }
        catalog::recompute(tx, lib, &touched, now)?;
        if let Some(mut scan) = batch.scan {
            scan.progress.missing += marked;
            scans::save(tx, &roots, &scan)?;
        }
        Ok(marked)
    })
}

/// Library `?1`'s tracks holding audio key `?2`, present and missing, with where each one's file
/// was and the tags a tie is broken on: one seek of `tracks_by_audio_key`.
const WITH_KEY: &str = "SELECT id, root_id, path, file_size, file_mtime, \
     missing_since IS NOT NULL, album_title, disc_number, track_number, title \
     FROM tracks WHERE library_id = ?1 AND audio_key = ?2";

/// Every track of `lib` holding `key`, present and missing. A track whose root is no longer one
/// of `lib`'s active roots is left out: the scanner could not reach its file.
pub fn with_key(store: &SqliteStore, lib: i64, key: AudioKey) -> Result<Vec<KeyedTrack>, DbError> {
    let found = store.db.read_blocking(move |conn| holders(conn, lib, key))?;
    Ok(found
        .into_iter()
        .filter_map(|(root_id, mut track)| {
            track.root = store.roots.root(lib, root_id)?;
            Some(track)
        })
        .collect())
}

/// The rows of [`WITH_KEY`] for `lib` and `key`, each with its root's ID and its `root` left
/// empty for the caller to fill.
fn holders(conn: &Connection, lib: i64, key: AudioKey) -> Result<Vec<(i64, KeyedTrack)>> {
    conn.prepare_cached(WITH_KEY)?
        .query_map(params![lib, key.as_bytes().as_slice()], |row| {
            Ok((row.get(1)?, keyed_track(row)?))
        })?
        .collect()
}

/// The [`KeyedTrack`] in a row of [`WITH_KEY`], with no root.
fn keyed_track(row: &Row<'_>) -> Result<KeyedTrack> {
    Ok(KeyedTrack {
        track_id: row.get(0)?,
        root: PathBuf::new(),
        path: PathBuf::from(row.get::<_, String>(2)?),
        size: row.get(3)?,
        mtime_ms: row.get(4)?,
        missing: row.get(5)?,
        album: row.get(6)?,
        disc: row.get(7)?,
        track_number: row.get(8)?,
        title: row.get(9)?,
    })
}

/// Records in the feed at `now` that track `id` of `lib` changed, and adds what it points at to
/// `touched`, so the albums, artists and tags it counts toward follow.
fn track_changed(
    tx: &Transaction<'_>,
    lib: i64,
    id: i64,
    now: i64,
    touched: &mut Touched,
) -> Result<()> {
    touched.track(tx, lib, id)?;
    feed::record(tx, lib, Entity::Track, id, Op::Upsert, now)
}

#[cfg(test)]
mod tests;
