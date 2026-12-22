//! A track's identifier rows and match keys (`design/identity.md` §3), written from what the track
//! row and its artist links hold. This is the `identifiers` table's only writer.

use std::collections::BTreeMap;

use jewelcase_core::{MATCH_KEY_VERSION, canonical_identifier, match_keys};
use rusqlite::{Connection, Result, Transaction, params};

use super::{Database, DbError, Json, now_ms};

/// The key of a track's recording ID in its stored `identifiers` object.
const RECORDING_ID_KEY: &str = "musicbrainz_recordingid";

/// Replaces track `track`'s scanner rows (source `''`) and match keys with what its stored columns
/// say: its `isrc` and the recording ID in its `identifiers` object, each in canonical form, a
/// malformed value making no row, and the keys of its title and the artists credited in order,
/// stored at [`MATCH_KEY_VERSION`]. Call it after the track's row and artist links are written,
/// in the same transaction. A track that is not `library`'s is left alone. Returns whether the
/// rows or keys changed: a track whose version alone was out of date, with nothing to say in
/// either, is brought up to date and reports no change, since nothing the duplicate report reads
/// moved.
pub fn refresh_track(tx: &Transaction<'_>, library: i64, track: i64) -> Result<bool> {
    let row = tx
        .prepare_cached(
            "SELECT title, isrc, identifiers, match_key, match_key_first, match_key_version \
             FROM tracks WHERE id = ?1 AND library_id = ?2",
        )?
        .query_row(params![track, library], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Json<BTreeMap<String, String>>>(2)?.0,
                (r.get::<_, Option<String>>(3)?, r.get::<_, Option<String>>(4)?),
                r.get::<_, i64>(5)?,
            ))
        });
    let (title, isrc, identifiers, stored_keys, stored_version) = match row {
        Ok(row) => row,
        Err(rusqlite::Error::QueryReturnedNoRows) => return Ok(false),
        Err(error) => return Err(error),
    };

    // In scheme order, as the rows are read back.
    let mut asserted: Vec<(&str, String)> = Vec::new();
    let tagged = [
        ("isrc", isrc.as_deref()),
        ("musicbrainz.recording", identifiers.get(RECORDING_ID_KEY).map(String::as_str)),
    ];
    for (scheme, value) in tagged {
        if let Some(value) = value.and_then(|value| canonical_identifier(scheme, value)) {
            asserted.push((scheme, value.into_owned()));
        }
    }
    let held: Vec<(String, String)> = tx
        .prepare_cached(
            "SELECT scheme, value FROM identifiers \
             WHERE library_id = ?1 AND entity_kind = 'track' AND entity_id = ?2 AND source = '' \
             ORDER BY scheme, value",
        )?
        .query_map(params![library, track], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_>>()?;
    let mut changed = held.len() != asserted.len()
        || held.iter().zip(&asserted).any(|((s, v), (scheme, value))| s != scheme || v != value);
    if changed {
        tx.prepare_cached(
            "DELETE FROM identifiers \
             WHERE library_id = ?1 AND entity_kind = 'track' AND entity_id = ?2 AND source = ''",
        )?
        .execute(params![library, track])?;
        let mut insert = tx.prepare_cached(
            "INSERT INTO identifiers (library_id, entity_kind, entity_id, scheme, value, source) \
             VALUES (?1, 'track', ?2, ?3, ?4, '')",
        )?;
        for (scheme, value) in &asserted {
            insert.execute(params![library, track, scheme, value])?;
        }
    }

    // The unknown artist has no name and is no credit to key.
    let credited: Vec<String> = tx
        .prepare_cached(
            "SELECT artist_name FROM track_artists \
             WHERE library_id = ?1 AND track_id = ?2 AND artist_name IS NOT NULL \
             ORDER BY position",
        )?
        .query_map(params![library, track], |r| r.get(0))?
        .collect::<Result<_>>()?;
    let artists: Vec<&str> = credited.iter().map(String::as_str).collect();
    let keys = match_keys(&title, &artists);
    let keys_changed = stored_keys != (keys.full.clone(), keys.first_artist.clone());
    if keys_changed || stored_version != i64::from(MATCH_KEY_VERSION) {
        tx.prepare_cached(
            "UPDATE tracks SET match_key = ?3, match_key_first = ?4, match_key_version = ?5 \
             WHERE id = ?1 AND library_id = ?2",
        )?
        .execute(params![
            track,
            library,
            keys.full,
            keys.first_artist,
            MATCH_KEY_VERSION
        ])?;
        changed |= keys_changed;
    }
    Ok(changed)
}

/// The most tracks one backfill transaction refreshes, so no chunk holds the writer for long.
const CHUNK: usize = 500;

/// Library `?1`'s tracks whose keys are of a recipe older than `?2`, at most `?3` of them, in the
/// order of `tracks_unkeyed`: oldest recipe first, by ID within one. Ordering by the version as
/// well, rather than by ID alone, is what lets one seek of the index return them already in
/// order, where a range on the version with only the ID to sort by would sort them in a temporary
/// tree. Missing tracks are in it, as a file may yet take over a missing track.
pub(crate) const NEXT_UNKEYED: &str = "SELECT id FROM tracks \
     WHERE library_id = ?1 AND match_key_version < ?2 \
     ORDER BY match_key_version, id LIMIT ?3";

/// Up to `limit` tracks of `library` due to be keyed again, by [`NEXT_UNKEYED`].
pub(crate) fn next_unkeyed(conn: &Connection, library: i64, limit: usize) -> Result<Vec<i64>> {
    conn.prepare_cached(NEXT_UNKEYED)?
        .query_map(params![library, MATCH_KEY_VERSION, limit], |r| r.get(0))?
        .collect()
}

/// Refreshes up to `limit` of `library`'s tracks whose match keys are of an older recipe than
/// [`MATCH_KEY_VERSION`], which includes every track indexed before identifiers existed, and
/// returns how many it refreshed; 0 means none is left. Each chunk of at most 500 tracks is one
/// transaction, so it is cheap to stop between chunks: it returns early, with what it has done,
/// once `stop` is asked, and a later call carries on with the tracks left, since a refreshed
/// track is no longer below the version. Reads only what the index already stores, never a file,
/// and writes no feed entry, since a track's keys are not part of what a client holds.
///
/// A chunk stamps the library's `identity_changed_at` (as a scan batch does, once, always above
/// what it was) when it changed a track's identifier rows or keys, as [`refresh_track`] says, and
/// not when it only brought versions up to date: that moves nothing the duplicate report reads.
/// When nothing is left it costs one read, of the head of one index range, and takes no write
/// transaction. The background job calls [`backfill_until`] with a test of its pass's `Stop`, so
/// a test can hold a pass inside; this form is what the tests of the backfill itself call.
#[cfg(test)]
pub fn backfill(
    db: &Database,
    library: i64,
    limit: usize,
    stop: &jewelcase_scanner::Stop,
) -> Result<usize, DbError> {
    backfill_until(db, library, limit, &|| stop.asked())
}

/// [`backfill`], with `stopped` as its test for being asked to stop, checked before each chunk.
pub(crate) fn backfill_until(
    db: &Database,
    library: i64,
    limit: usize,
    stopped: &dyn Fn() -> bool,
) -> Result<usize, DbError> {
    let mut refreshed = 0;
    while refreshed < limit && !stopped() {
        let want = CHUNK.min(limit - refreshed);
        let tracks = db.read_blocking(move |conn| next_unkeyed(conn, library, want))?;
        if tracks.is_empty() {
            break;
        }
        refreshed += tracks.len();
        db.write_blocking(move |tx| {
            let mut changed = false;
            for &track in &tracks {
                changed |= refresh_track(tx, library, track)?;
            }
            if changed {
                // Always above the stamp it replaces, so a reader that saw the old one can tell,
                // even in the same millisecond or with the clock gone back.
                tx.prepare_cached(
                    "UPDATE libraries SET identity_changed_at = MAX(identity_changed_at + 1, ?2) \
                     WHERE id = ?1",
                )?
                .execute(params![library, now_ms()])?;
            }
            Ok(())
        })?;
    }
    Ok(refreshed)
}
