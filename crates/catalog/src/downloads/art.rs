//! The artwork a library's downloads keep (`dl.art`): the images of the tracks the device holds or
//! wants, of their albums and of their track and album artists, and each pinned playlist's own
//! artwork, a mosaic included. Each key is the artwork's as the API spells it, an image ID in
//! decimal or a mosaic such as `m1-2-3-4`.
//!
//! What is wanted is kept current two ways, neither counting references: a completed file adds its
//! track's keys and each art pass the pinned playlists' ([`want_art`]), and a recompute over every
//! row works the whole set out again in slices ([`gather_art`], then [`settle_art`]), which the
//! engine runs at its start and after the deletion pass removed files for an unpin or a pause for
//! room. The art to fetch and to delete is read in bounded slices of the primary key
//! ([`art_due`], [`art_unwanted`]), so no index is needed and no call reads the whole table.

use rusqlite::{Connection, OptionalExtension, params};

use crate::Json;

#[cfg(test)]
mod tests;

/// The artwork keys of the tracks whose IDs the CTE `d(id)` lists: each track's own image, its
/// album's, and those of its track and album artists. Each join is a key search from the track.
const KEYS_OF_TRACKS: &str = "\
    SELECT t.image_id FROM d CROSS JOIN main.tracks t \
        WHERE t.id = d.id AND t.image_id IS NOT NULL \
    UNION ALL SELECT al.image_id FROM d CROSS JOIN main.tracks t CROSS JOIN main.albums al \
        WHERE t.id = d.id AND al.id = t.album_id AND al.image_id IS NOT NULL \
    UNION ALL SELECT ar.image_id FROM d CROSS JOIN main.track_artists a \
        CROSS JOIN main.artists ar \
        WHERE a.track_id = d.id AND ar.id = a.artist_id AND ar.image_id IS NOT NULL \
    UNION ALL SELECT ar.image_id FROM d CROSS JOIN main.tracks t \
        CROSS JOIN main.album_artists a CROSS JOIN main.artists ar \
        WHERE t.id = d.id AND a.album_id = t.album_id AND ar.id = a.artist_id \
        AND ar.image_id IS NOT NULL";

/// The artwork keys of the pinned playlists not gone.
const KEYS_OF_PLAYLISTS: &str = "\
    SELECT pl.image_key FROM dl.pins p CROSS JOIN main.playlists pl \
        WHERE p.kind = 'playlist' AND p.gone = 0 AND pl.id = p.entity_id \
        AND pl.image_key IS NOT NULL";

/// Marks wanted the artwork of `track`, if given and its row is wanted, and of the pinned
/// playlists, and returns the keys this made wanted that are not held, for the engine to fetch.
/// Called once a track's file is complete, and without a track at the head of each art pass, so a
/// playlist pin or mosaic change is seen without a file; a key already wanted is not written.
pub fn want_art(conn: &Connection, track: Option<i64>) -> rusqlite::Result<Vec<String>> {
    let mut statement = conn.prepare_cached(&format!(
        "WITH d(id) AS (SELECT track_id FROM dl.downloads WHERE track_id = ?1 AND wanted = 1), \
         k(key) AS (SELECT CAST(image_id AS TEXT) FROM ({KEYS_OF_TRACKS}) \
             UNION SELECT image_key FROM ({KEYS_OF_PLAYLISTS})) \
         INSERT INTO dl.art (image_key, wanted) SELECT key, 1 FROM k \
         WHERE NOT EXISTS (SELECT 1 FROM dl.art a WHERE a.image_key = k.key AND a.wanted = 1) \
         ON CONFLICT DO UPDATE SET wanted = 1 \
         RETURNING image_key, done"
    ))?;
    let rows = statement.query_map([track], |row| Ok((row.get(0)?, row.get(1)?)))?;
    let mut due = Vec::new();
    for row in rows {
        let (key, done): (String, bool) = row?;
        if !done {
            due.push(key);
        }
    }
    Ok(due)
}

/// Adds to the recompute's set the images the download rows, wanted or not, from the track ID
/// `from` up to and including the `limit`th of them reach, so art stays while its track's file
/// does: each track's own image, its album's, and those of its track and album artists. Each album
/// and artist is looked up once per recompute, the first time a slice reaches it, and each image
/// the set gains is marked wanted at once. A recompute starts from 0, which begins the set anew and
/// marks the pinned playlists' artwork wanted. Returns where the next slice starts, or `None` after
/// the last. The set is temp tables of the connection, so a recompute is begun again after the
/// library's file is swapped.
pub fn gather_art(conn: &Connection, from: i64, limit: u32) -> rusqlite::Result<Option<i64>> {
    let tx = conn.unchecked_transaction()?;
    if from == 0 {
        tx.execute_batch(&format!(
            "DROP TABLE IF EXISTS temp.dl_art_images; DROP TABLE IF EXISTS temp.dl_art_albums; \
             DROP TABLE IF EXISTS temp.dl_art_artists; \
             CREATE TEMP TABLE dl_art_images (id INTEGER PRIMARY KEY); \
             CREATE TEMP TABLE dl_art_albums (id INTEGER PRIMARY KEY); \
             CREATE TEMP TABLE dl_art_artists (id INTEGER PRIMARY KEY); \
             INSERT INTO dl.art (image_key, wanted) SELECT k.image_key, 1 FROM ({KEYS_OF_PLAYLISTS}) k \
                 WHERE NOT EXISTS (SELECT 1 FROM dl.art a \
                     WHERE a.image_key = k.image_key AND a.wanted = 1) \
                 ON CONFLICT DO UPDATE SET wanted = 1"
        ))?;
    }
    let last: Option<i64> = tx
        .prepare_cached(
            "SELECT track_id FROM dl.downloads WHERE track_id >= ?1 \
             ORDER BY track_id LIMIT 1 OFFSET ?2",
        )?
        .query_row(params![from, limit.max(1) - 1], |row| row.get(0))
        .optional()?;
    let to = last.unwrap_or(i64::MAX);
    // Each insert returns only the IDs it added, those no earlier slice reached.
    let albums: Vec<i64> = tx
        .prepare_cached(
            "INSERT OR IGNORE INTO temp.dl_art_albums (id) SELECT t.album_id \
             FROM dl.downloads d CROSS JOIN main.tracks t \
             WHERE d.track_id BETWEEN ?1 AND ?2 AND t.id = d.track_id RETURNING id",
        )?
        .query_map(params![from, to], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let albums = Json(&albums);
    let artists: Vec<i64> = tx
        .prepare_cached(
            "INSERT OR IGNORE INTO temp.dl_art_artists (id) \
             SELECT a.artist_id FROM dl.downloads d CROSS JOIN main.track_artists a \
                 WHERE d.track_id BETWEEN ?1 AND ?2 AND a.track_id = d.track_id \
             UNION ALL SELECT a.artist_id FROM json_each(?3) j CROSS JOIN main.album_artists a \
                 WHERE a.album_id = j.value \
             RETURNING id",
        )?
        .query_map(params![from, to, albums], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let images: Vec<i64> = tx
        .prepare_cached(
            "INSERT OR IGNORE INTO temp.dl_art_images (id) \
             SELECT t.image_id FROM dl.downloads d CROSS JOIN main.tracks t \
                 WHERE d.track_id BETWEEN ?1 AND ?2 AND t.id = d.track_id \
                 AND t.image_id IS NOT NULL \
             UNION ALL SELECT al.image_id FROM json_each(?3) j CROSS JOIN main.albums al \
                 WHERE al.id = j.value AND al.image_id IS NOT NULL \
             UNION ALL SELECT ar.image_id FROM json_each(?4) j CROSS JOIN main.artists ar \
                 WHERE ar.id = j.value AND ar.image_id IS NOT NULL \
             RETURNING id",
        )?
        .query_map(params![from, to, albums, Json(&artists)], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    tx.prepare_cached(
        "INSERT INTO dl.art (image_key, wanted) SELECT CAST(j.value AS TEXT), 1 FROM json_each(?1) j \
         WHERE NOT EXISTS (SELECT 1 FROM dl.art a \
             WHERE a.image_key = CAST(j.value AS TEXT) AND a.wanted = 1) \
         ON CONFLICT DO UPDATE SET wanted = 1",
    )?
    .execute([Json(&images)])?;
    tx.commit()?;
    Ok(last.and_then(|id| id.checked_add(1)))
}

/// Ends a recompute [`gather_art`] built the set of, a slice at a time: of the next `limit` (at
/// least 1) art keys after `after`, in key order, those wanted that are neither in the set nor a
/// pinned playlist's are un-wanted, keeping what they hold for the deletion pass. Returns the last
/// key the slice read, for the next to go on after, or `None` once it reached the end, when the
/// set is dropped. A recompute's first slice goes on after `""`.
pub fn settle_art(conn: &Connection, after: &str, limit: u32) -> rusqlite::Result<Option<String>> {
    let tx = conn.unchecked_transaction()?;
    let last: Option<String> = tx
        .prepare_cached(
            "SELECT image_key FROM dl.art WHERE image_key > ?1 \
             ORDER BY image_key LIMIT 1 OFFSET ?2",
        )?
        .query_row(params![after, limit.max(1) - 1], |row| row.get(0))
        .optional()?;
    tx.prepare_cached(&format!(
        "UPDATE dl.art SET wanted = 0 WHERE image_key > ?1 AND image_key <= ?2 AND wanted = 1 \
         AND NOT EXISTS (SELECT 1 FROM temp.dl_art_images i \
             WHERE i.id = CAST(image_key AS INTEGER) AND CAST(i.id AS TEXT) = image_key) \
         AND image_key NOT IN ({KEYS_OF_PLAYLISTS})"
    ))?
    // Past every key the API spells, which are ASCII.
    .execute(params![after, last.as_deref().unwrap_or("\u{7f}")])?;
    if last.is_none() {
        tx.execute_batch(
            "DROP TABLE temp.dl_art_images; DROP TABLE temp.dl_art_albums; \
             DROP TABLE temp.dl_art_artists",
        )?;
    }
    tx.commit()?;
    Ok(last)
}

/// A bounded read of the art keys: those found, and the last key read, for the next read to go on
/// after, or `None` once the read reached the end.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct ArtPage {
    pub keys: Vec<String>,
    pub next: Option<String>,
}

/// Reads at most `scan` (at least 1) art rows after the key `after`, in key order, and answers up
/// to `n` keys of those `matches` is true of, `(wanted, done)`, stopping at the `n`th.
fn art_page(
    conn: &Connection,
    after: &str,
    n: u32,
    scan: u32,
    matches: fn(bool, bool) -> bool,
) -> rusqlite::Result<ArtPage> {
    let mut statement = conn.prepare_cached(
        "SELECT image_key, wanted, done FROM dl.art WHERE image_key > ?1 \
         ORDER BY image_key LIMIT ?2",
    )?;
    let mut rows = statement.query(params![after, scan.max(1)])?;
    let mut page = ArtPage::default();
    let mut read = 0;
    while let Some(row) = rows.next()? {
        let key: String = row.get(0)?;
        read += 1;
        if matches(row.get(1)?, row.get(2)?) {
            page.keys.push(key.clone());
        }
        if page.keys.len() as u32 >= n || read == scan.max(1) {
            page.next = Some(key);
            break;
        }
    }
    Ok(page)
}

/// Up to `n` keys of art wanted and not held after the key `after`, in key order, read from at
/// most `scan` rows.
pub fn art_due(conn: &Connection, after: &str, n: u32, scan: u32) -> rusqlite::Result<ArtPage> {
    art_page(conn, after, n, scan, |wanted, done| wanted && !done)
}

/// Up to `n` keys of art no longer wanted after the key `after`, in key order, read from at most
/// `scan` rows: those whose files the deletion pass removes.
pub fn art_unwanted(
    conn: &Connection,
    after: &str,
    n: u32,
    scan: u32,
) -> rusqlite::Result<ArtPage> {
    art_page(conn, after, n, scan, |wanted, _| !wanted)
}

/// Marks the art of `key` held, its files `bytes` long together, if it is still wanted, and answers
/// whether it did: where it is not, the caller deletes the files it wrote.
pub fn art_done(conn: &Connection, key: &str, bytes: i64) -> rusqlite::Result<bool> {
    let marked = conn
        .prepare_cached(
            "UPDATE dl.art SET done = 1, bytes = ?2 WHERE image_key = ?1 AND wanted = 1",
        )?
        .execute(params![key, bytes])?;
    Ok(marked == 1)
}

/// Records that the files of `keys` are gone, in one transaction: each row is removed if it is
/// still unwanted, or marked not held, to be fetched again, if it was wanted again meanwhile.
pub fn forget_art(conn: &Connection, keys: &[String]) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    for key in keys {
        let gone = tx
            .prepare_cached("DELETE FROM dl.art WHERE image_key = ?1 AND wanted = 0")?
            .execute([key])?;
        if gone == 0 {
            tx.prepare_cached("UPDATE dl.art SET done = 0, bytes = 0 WHERE image_key = ?1")?
                .execute([key])?;
        }
    }
    tx.commit()
}
