//! Tracks as the scanner sees them: applying a batch, and finding a library's tracks by audio
//! key.

use std::collections::BTreeSet;
use std::path::PathBuf;

use jewelcase_scanner::{Applied, AudioKey, Batch, KeyedTrack, UNREAD};
use rusqlite::{Connection, Result, Row, Transaction, params};

use super::SqliteStore;
use super::problems::{clear_problem, clear_problem_of, record_problem};
use super::scans;
use super::upsert::{Upserted, reread_tags, upsert_track};
use crate::db::catalog::{self, Touched};
use crate::db::feed::{self, Entity, Op};
use crate::db::{DbError, now_ms};

/// Writes `batch` in one transaction: its tracks in the order the scan produced them, each
/// displacing any other present track at its path, then tags read again, keys made again,
/// returned files, tracks gone, problems, the derived data they touch, and the scan row it
/// carries, with the row's missing count raised by the tracks the batch marked missing that were
/// not already. A displaced track counts among them only when the batch leaves it missing, so a
/// swap applied in one batch counts none. Returns those tracks and the upserts refused because
/// their track no longer exists.
///
/// A batch that changed what the duplicate report and the takeover check read stamps its library's
/// `identity_changed_at` once, at the batch's `now`, or at one more than the stamp held when `now`
/// is not later than it, so a stamping batch always raises it: a track written (inserted,
/// updated, moved, and any track that write displaced), a track marked missing, a missing track
/// returned, or an audio key made again. Tags read again change only tag values, a
/// skipped or refused upsert writes nothing, and an empty batch does neither, so none of them
/// stamps. Purging is not part of a batch.
pub fn apply(store: &SqliteStore, lib: i64, batch: Batch) -> Result<Applied, DbError> {
    let roots = store.roots.clone();
    store.db.write_blocking(move |tx| {
        let now = now_ms();
        let mut touched = Touched::default();
        let mut displaced = BTreeSet::new();
        let mut refused = Vec::new();
        let mut changed_identity = false;
        // In order: a move onto a path another track holds displaces it before the track that
        // held it moves on, as in a rename chain or a swap.
        for record in &batch.upserts {
            match upsert_track(&roots, tx, lib, record, now, &mut touched)? {
                Upserted::Written { displaced: by } => {
                    changed_identity = true;
                    displaced.extend(by);
                }
                Upserted::Skipped => {}
                Upserted::Gone(id) => refused.push(id),
            }
        }
        let mut marked = Vec::new();
        for &id in &displaced {
            if is_missing(tx, id)? {
                marked.push(id);
            }
        }
        for reread in &batch.rereads {
            reread_tags(tx, lib, reread, now, &mut touched)?;
        }
        for rekey in &batch.rekeys {
            // Only the key and its version: the file is as it was, so nothing else changes and
            // nothing is announced. A track of another library matches no row.
            let changed = tx
                .prepare_cached(
                    "UPDATE tracks SET audio_key = ?3, audio_key_version = ?4 \
                     WHERE id = ?1 AND library_id = ?2",
                )?
                .execute(params![
                    rekey.track_id,
                    lib,
                    rekey.audio_key.as_ref().map(|k| k.as_bytes().as_slice()),
                    rekey.audio_key_version
                ])?;
            changed_identity |= changed > 0;
        }
        for &id in &batch.missing {
            let changed = tx
                .prepare_cached(
                    "UPDATE tracks SET missing_since = ?3 \
                     WHERE id = ?1 AND library_id = ?2 AND missing_since IS NULL",
                )?
                .execute(params![id, lib, now])?;
            if changed > 0 {
                track_changed(tx, lib, id, now, &mut touched)?;
                changed_identity = true;
                marked.push(id);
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
                changed_identity = true;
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
        if changed_identity {
            // Always above the stamp it replaces, so a reader that saw the old one can tell, even in
            // the same millisecond or with the clock gone back.
            tx.prepare_cached(
                "UPDATE libraries SET identity_changed_at = MAX(identity_changed_at + 1, ?2) \
                 WHERE id = ?1",
            )?
            .execute(params![lib, now])?;
        }
        if let Some(mut scan) = batch.scan {
            scan.progress.missing += i64::try_from(marked.len()).unwrap_or(i64::MAX);
            scans::save(tx, &roots, &scan)?;
        }
        Ok(Applied { missing: marked, refused })
    })
}

/// Whether track `id` is marked missing.
fn is_missing(tx: &Transaction<'_>, id: i64) -> Result<bool> {
    tx.prepare_cached("SELECT missing_since IS NOT NULL FROM tracks WHERE id = ?1")?
        .query_row([id], |r| r.get(0))
}

/// Library `?1`'s tracks holding audio key `?2`, present and missing, but for one an exact copy
/// absorbed, with where each one's file was and the tags a tie is broken on: one seek of
/// `tracks_by_audio_key`.
const WITH_KEY: &str = "SELECT id, root_id, path, file_size, file_mtime, \
     missing_since IS NOT NULL, album_title, disc_number, track_number, title \
     FROM tracks WHERE library_id = ?1 AND audio_key = ?2 \
     AND (replaced_by IS NULL OR replaced_exact = 0)";

/// Every track of `lib` holding `key`, present and missing. A track whose root is no longer one
/// of `lib`'s active roots is left out: the scanner could not reach its file. So is a track that
/// names a survivor holding the same audio (`replaced_exact`, `design/identity.md` §2): the
/// survivor holds the users' places, so a file with that audio is the survivor's, or a new copy,
/// and the absorbed track comes back by its own path only.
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
pub(super) fn track_changed(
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
