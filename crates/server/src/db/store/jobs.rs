//! The background jobs' queues and results: loudness, waveform and fingerprint analysis, and
//! image placeholders. Each queue is the rows still without a result.

use jewelcase_scanner::{AnalysisResult, FileToDecode, PickedTrack};
use rusqlite::{OptionalExtension, Transaction, params};

use super::SqliteStore;
use super::roots::{Roots, join};
use crate::db::feed::{self, Entity, Op};
use crate::db::{DbError, now_ms};
use crate::db::{catalog, waveform};

/// The analysis queue: library `?1`'s tracks analyzed below version `?2`, at most `?3` of them,
/// in the order of `tracks_unanalyzed`, so each pick reads the head of one index range.
const UNANALYZED: &str = "SELECT id, file_size, file_mtime, root_id, path FROM tracks \
     WHERE library_id = ?1 AND missing_since IS NULL \
     AND analyzer_version < ?2 \
     ORDER BY analyzer_version, added_at DESC, id LIMIT ?3";

/// Tracks of `lib` analyzed below `analyzer_version`, each with its file and the size and mtime
/// that file had when picked: those never analyzed (version 0) before those an older analyzer
/// did, and newest first within each.
pub fn next_unanalyzed(
    store: &SqliteStore,
    lib: i64,
    analyzer_version: u32,
    limit: usize,
) -> Result<Vec<(PickedTrack, FileToDecode)>, DbError> {
    let found = store.db.read_blocking(move |conn| {
        conn.prepare_cached(UNANALYZED)?
            .query_map(params![lib, analyzer_version, limit], |r| {
                let track = PickedTrack { id: r.get(0)?, size: r.get(1)?, mtime_ms: r.get(2)? };
                Ok((track, r.get(3)?, r.get(4)?))
            })?
            .collect()
    })?;
    Ok(files(&store.roots, lib, found))
}

/// Saves `result`'s loudness, waveform and audio hash on the track, refreshes its album's
/// loudness, and records both in the feed. Raises the track's `extras_rev` when the waveform
/// stored differs from the one held, or one is stored or removed where there was none or one.
/// Raises the track's `audio_rev` when a scan found its file changed since a hash was stored (it
/// is back at analyzer version 0 with one) and the new hash differs; a result with no hash raises
/// nothing. Does nothing when the track is not in `lib`, or when its file's size or mtime differs
/// from those it was picked with: a scan found the file changed during the decode, so the result
/// may have measured other audio.
///
/// Stores the fingerprint in `track_fingerprints` at the result's analyzer version, replacing the
/// one held. An empty one (audio under 3 s, a failed decode) stores no row and deletes the one
/// held, while the rest of the result is stored as for any other, so the track is not picked
/// again. When the row changed (one stored where there was none, other values or another
/// version, or one removed), the library's `identity_changed_at` is stamped, once, at this
/// transaction's time, or at one more than the stamp held when that time is not later, as a scan
/// batch does; the same fingerprint stored again, or none where there was none, leaves it alone. A fingerprint never reaches a
/// device, so it raises no revision and writes no feed entry of its own.
pub fn store_analysis(
    store: &SqliteStore,
    lib: i64,
    track: PickedTrack,
    result: AnalysisResult,
) -> Result<(), DbError> {
    store.db.write_blocking(move |tx| {
        let now = now_ms();
        let id = track.id;
        // No row means the track is not in this library or its file changed, so nothing else
        // may change.
        let Some(album_id) = tx
            .prepare_cached(
                "UPDATE tracks SET loudness_lufs = ?2, peak_dbtp = ?3, analyzer_version = ?4, \
                 audio_hash = ?8, audio_rev = audio_rev + (analyzer_version = 0 \
                 AND audio_hash IS NOT NULL AND ?8 IS NOT NULL AND audio_hash IS NOT ?8) \
                 WHERE id = ?1 AND library_id = ?5 AND file_size = ?6 AND file_mtime = ?7 \
                 RETURNING album_id",
            )?
            .query_row(
                params![
                    id,
                    result.integrated_lufs,
                    result.true_peak_dbtp,
                    result.analyzer_version,
                    lib,
                    track.size,
                    track.mtime_ms,
                    result.audio_hash
                ],
                |r| r.get::<_, i64>(0),
            )
            .optional()?
        else {
            return Ok(());
        };
        let changed = if result.waveform.is_empty() {
            tx.prepare_cached("DELETE FROM track_waveforms WHERE track_id = ?1")?.execute([id])?
        } else {
            tx.prepare_cached(
                "INSERT INTO track_waveforms (library_id, track_id, data) VALUES (?1, ?2, ?3) \
                 ON CONFLICT (track_id) DO UPDATE SET data = excluded.data \
                 WHERE data IS NOT excluded.data",
            )?
            .execute(params![lib, id, waveform::encode(&result.waveform)])?
        };
        if changed > 0 {
            tx.prepare_cached("UPDATE tracks SET extras_rev = extras_rev + 1 WHERE id = ?1")?
                .execute([id])?;
        }
        if store_fingerprint(tx, lib, id, result.analyzer_version, &result.fingerprint)? {
            // Always above the stamp it replaces, so a reader that saw the old one can tell, even in
            // the same millisecond or with the clock gone back.
            tx.prepare_cached(
                "UPDATE libraries SET identity_changed_at = MAX(identity_changed_at + 1, ?2) \
                 WHERE id = ?1",
            )?
            .execute(params![lib, now])?;
        }
        catalog::recompute_album_loudness(tx, album_id)?;
        feed::record(tx, lib, Entity::Album, album_id, Op::Upsert, now)?;
        feed::record(tx, lib, Entity::Track, id, Op::Upsert, now)
    })
}

/// Replaces track `id`'s fingerprint in `lib` with `fingerprint`, made by `analyzer_version`, as
/// little-endian values; an empty one deletes the row. Returns whether the row changed.
fn store_fingerprint(
    tx: &Transaction<'_>,
    lib: i64,
    id: i64,
    analyzer_version: u32,
    fingerprint: &[u32],
) -> rusqlite::Result<bool> {
    let changed = if fingerprint.is_empty() {
        tx.prepare_cached("DELETE FROM track_fingerprints WHERE library_id = ?1 AND track_id = ?2")?
            .execute(params![lib, id])?
    } else {
        let blob: Vec<u8> = fingerprint.iter().flat_map(|value| value.to_le_bytes()).collect();
        tx.prepare_cached(
            "INSERT INTO track_fingerprints (library_id, track_id, analyzer_version, fingerprint) \
             VALUES (?1, ?2, ?3, ?4) \
             ON CONFLICT (track_id) DO UPDATE SET \
             analyzer_version = excluded.analyzer_version, fingerprint = excluded.fingerprint \
             WHERE library_id = excluded.library_id \
             AND (analyzer_version IS NOT excluded.analyzer_version \
             OR fingerprint IS NOT excluded.fingerprint)",
        )?
        .execute(params![lib, id, analyzer_version, blob])?
    };
    Ok(changed > 0)
}

/// Images of `lib` without a placeholder, by content hash, each with its file.
pub fn next_without_placeholder(
    store: &SqliteStore,
    lib: i64,
    limit: usize,
) -> Result<Vec<(Vec<u8>, FileToDecode)>, DbError> {
    let found = store.db.read_blocking(move |conn| {
        conn.prepare_cached(
            "SELECT hash, root_id, path FROM images \
             WHERE library_id = ?1 AND placeholder IS NULL LIMIT ?2",
        )?
        .query_map(params![lib, limit], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect()
    })?;
    Ok(files(&store.roots, lib, found))
}

/// Each of `found`, a key with a root ID and a path relative to it, with its file. A row whose
/// root is no longer active is left out.
fn files<K>(roots: &Roots, lib: i64, found: Vec<(K, i64, String)>) -> Vec<(K, FileToDecode)> {
    found
        .into_iter()
        .filter_map(|(key, root_id, rel)| {
            let root = roots.root(lib, root_id)?;
            let path = join(&root, &rel);
            Some((key, FileToDecode { root, path }))
        })
        .collect()
}

/// Stores `placeholder` for `lib`'s image with content `hash`, and puts the albums and artists
/// showing it on the change feed, and the tracks showing it whose album does not. An empty
/// placeholder, one that could not be made, keeps the image from being picked again and changes
/// nothing clients see. An image no longer there is left alone.
pub fn store_placeholder(
    store: &SqliteStore,
    lib: i64,
    hash: &[u8],
    placeholder: Vec<u8>,
) -> Result<(), DbError> {
    let hash = hash.to_vec();
    store.db.write_blocking(move |tx| {
        let now = now_ms();
        let changed = !placeholder.is_empty();
        let Some(image) = tx
            .prepare_cached(
                "UPDATE images SET placeholder = ?3 WHERE library_id = ?1 AND hash = ?2 \
                 RETURNING id",
            )?
            .query_row(params![lib, hash, placeholder], |r| r.get::<_, i64>(0))
            .optional()?
        else {
            return Ok(());
        };
        // What clients see of a track, album or artist includes its image's placeholder. One
        // that could not be made leaves them as they were. A device keeps one row per image, so
        // the album's change brings the placeholder to its tracks showing the same image.
        if changed {
            for (entity, table, unless) in [
                (
                    Entity::Track,
                    "tracks",
                    "AND NOT EXISTS (SELECT 1 FROM albums AS al \
                     WHERE al.id = t.album_id AND al.image_id = ?2)",
                ),
                (Entity::Album, "albums", ""),
                (Entity::Artist, "artists", ""),
            ] {
                let ids: Vec<i64> = tx
                    .prepare_cached(&format!(
                        "SELECT t.id FROM {table} AS t WHERE t.library_id = ?1 \
                         AND t.image_id = ?2 {unless}"
                    ))?
                    .query_map([lib, image], |r| r.get(0))?
                    .collect::<rusqlite::Result<_>>()?;
                for id in ids {
                    feed::record(tx, lib, entity, id, Op::Upsert, now)?;
                }
            }
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests;
