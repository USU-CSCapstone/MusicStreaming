//! A track's identifier rows and match keys (`design/identity.md` §3), written from what the track
//! row and its artist links hold. This is the `identifiers` table's only writer.

use std::collections::BTreeMap;

use jewelcase_core::{MATCH_KEY_VERSION, canonical_identifier, match_keys};
use rusqlite::{Result, Transaction, params};

use super::Json;

/// The key of a track's recording ID in its stored `identifiers` object.
const RECORDING_ID_KEY: &str = "musicbrainz_recordingid";

/// Replaces track `track`'s scanner rows (source `''`) and match keys with what its stored columns
/// say: its `isrc` and the recording ID in its `identifiers` object, each in canonical form, a
/// malformed value making no row, and the keys of its title and the artists credited in order,
/// stored at [`MATCH_KEY_VERSION`]. Call it after the track's row and artist links are written,
/// in the same transaction. A track that is not `library`'s is left alone. Returns whether the
/// rows or keys changed.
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
    if stored_keys != (keys.full.clone(), keys.first_artist.clone())
        || stored_version != i64::from(MATCH_KEY_VERSION)
    {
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
        changed = true;
    }
    Ok(changed)
}
