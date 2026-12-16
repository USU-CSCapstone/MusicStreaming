//! Writing one scanned file: its track row, credits, tags, lyrics, and the art and sidecars it
//! resolved, in the batch's transaction.

use std::collections::{BTreeMap, HashSet};

use jewelcase_core::artists_key;
use jewelcase_scanner::{Lyrics, TagsReread, TrackId, TrackRecord};
use rusqlite::{OptionalExtension, Result, Transaction, params};

use super::entities::{find_or_create_album, find_or_create_artist, find_or_create_tag};
use super::roots::{Roots, relative};
use super::tracks::track_changed;
use crate::db::Json;
use crate::db::catalog::Touched;
use crate::db::feed::{self, Entity, Op};
use crate::db::identifiers::refresh_track;
use row::write_row;

mod row;

/// A track's artist and album-artist credits, each an artist's id and its name as tagged (`None`
/// for the unknown artist), and the album they place the track on. Each album artist is listed
/// once, where the file first names it.
struct Credits<'a> {
    artists: Vec<(i64, Option<&'a str>)>,
    album_artists: Vec<(i64, Option<&'a str>)>,
    album_id: i64,
}

/// What became of one upsert ([`upsert_track`]).
pub enum Upserted {
    /// Written, after marking missing the other present track that held its file, if there was
    /// one.
    Written { displaced: Option<TrackId> },
    /// Not written, and logged: under a root the library doesn't have, or naming another
    /// library's track.
    Skipped,
    /// Not written: it names this track, which no longer exists.
    Gone(TrackId),
}

/// Writes `rec` as a track of `lib`, with its credits, tags of every type, lyrics, and the art, artist image
/// and biography it resolved, records it in the feed at `now`, and adds the albums, artists and
/// tags it pointed at before and after to `touched`, which take their art and biographies from
/// their tracks as they are recomputed. Any other present track whose file is at its path is
/// displaced first ([`displace`]). A track whose file's size or mtime changed loses its
/// loudness, peak and waveform and goes back to analyzer version 0, which queues it for analysis
/// again: neither says whether the audio or only the tags changed. A record naming a track that
/// no longer exists writes nothing, so its ID is not made again. A record under a root `lib`
/// doesn't have, or one naming another library's track, is logged and skipped.
pub fn upsert_track(
    roots: &Roots,
    tx: &Transaction<'_>,
    lib: i64,
    rec: &TrackRecord,
    now: i64,
    touched: &mut Touched,
) -> Result<Upserted> {
    let Some(root_id) = roots.root_by_path(lib, &rec.root) else {
        tracing::warn!(path = %rec.path.display(), "track under an unknown root; skipped");
        return Ok(Upserted::Skipped);
    };
    // Whatever it pointed at before may now be orphaned.
    let before = match rec.id {
        Some(id) => touched.track(tx, lib, id)?,
        None => None,
    };
    // Every track has an album, so a named track with none here is gone or another library's.
    // One that is gone stays gone: writing it would make its ID again.
    if let Some(id) = rec.id
        && before.is_none()
        && !exists(tx, id)?
    {
        tracing::warn!(track = id, path = %rec.path.display(), "track no longer exists; refused");
        return Ok(Upserted::Gone(id));
    }
    // Another library's track is skipped below, so it displaces nothing.
    let ours = rec.id.is_none() || before.is_some();
    let displaced = if ours { displace(tx, lib, root_id, rec, now, touched)? } else { None };
    let credits = credits(tx, lib, rec, now)?;
    // A track moved onto another album takes its playlists' artwork with it.
    if let Some(id) = rec.id
        && before != Some(credits.album_id)
    {
        touched.moved.insert(id);
    }
    // Touched even if the track is skipped below, so an album or artist made only for it is
    // removed again.
    touched.albums.insert(credits.album_id);
    touched.artists.extend(credits.artists.iter().chain(&credits.album_artists).map(|&(id, _)| id));

    let Some(id) = write_row(tx, lib, root_id, rec, &credits, now)? else {
        tracing::error!(path = %rec.path.display(), "track of another library; skipped");
        return Ok(Upserted::Skipped);
    };
    replace_links(tx, lib, id, &credits, &rec.tags.tag_values, touched)?;
    refresh_track(tx, lib, id)?;
    replace_lyrics(tx, lib, id, rec.lyrics())?;
    feed::record(tx, lib, Entity::Track, id, Op::Upsert, now)?;
    Ok(Upserted::Written { displaced })
}

/// Whether a track `id` exists, in any library.
fn exists(tx: &Transaction<'_>, id: TrackId) -> Result<bool> {
    let found = tx
        .prepare_cached("SELECT 1 FROM tracks WHERE id = ?1")?
        .query_row([id], |_| Ok(()))
        .optional()?;
    Ok(found.is_some())
}

/// Marks missing at `now` the present track of `lib`, other than `rec`'s own, whose file is at
/// `rec`'s path under root `root_id`, so `rec` can take the path (`design/identity.md` §1), with
/// the feed entry and recount a missing mark gets. Returns it, if there was one: one present
/// track at most holds a path (`tracks_present_file`).
fn displace(
    tx: &Transaction<'_>,
    lib: i64,
    root_id: i64,
    rec: &TrackRecord,
    now: i64,
    touched: &mut Touched,
) -> Result<Option<TrackId>> {
    let displaced: Option<TrackId> = tx
        .prepare_cached(
            "UPDATE tracks SET missing_since = ?5 \
             WHERE root_id = ?2 AND path = ?3 AND missing_since IS NULL \
             AND library_id = ?1 AND id IS NOT ?4 \
             RETURNING id",
        )?
        .query_row(params![lib, root_id, relative(&rec.root, &rec.path), rec.id, now], |r| r.get(0))
        .optional()?;
    if let Some(id) = displaced {
        track_changed(tx, lib, id, now, touched)?;
    }
    Ok(displaced)
}

/// Finds or makes the artists `rec` credits, then its album artists as the scanner resolves them,
/// each once, then the album they place it on.
fn credits<'a>(
    tx: &Transaction<'_>,
    lib: i64,
    rec: &'a TrackRecord,
    now: i64,
) -> Result<Credits<'a>> {
    let artists = artist_ids(tx, lib, &rec.tags.artists, now)?;
    let mut album_artists = artist_ids(tx, lib, rec.tags.album_artists_or_primary(), now)?;
    let mut listed = HashSet::new();
    album_artists.retain(|&(id, _)| listed.insert(id));
    let artists_key = artists_key(album_artists.iter().map(|(_, name)| name.unwrap_or("")));
    let album_id = find_or_create_album(
        tx,
        lib,
        rec.tags.album.as_deref(),
        &artists_key,
        &rec.sort.album,
        now,
    )?;
    Ok(Credits { artists, album_artists, album_id })
}

/// Finds or makes the artist of each of `names`, paired with the name, or the unknown artist
/// (`None`, key "") alone when there are none.
fn artist_ids<'a>(
    tx: &Transaction<'_>,
    lib: i64,
    names: &'a [String],
    now: i64,
) -> Result<Vec<(i64, Option<&'a str>)>> {
    if names.is_empty() {
        return Ok(vec![(find_or_create_artist(tx, lib, None, now)?, None)]);
    }
    names
        .iter()
        .map(|name| {
            let name = Some(name.as_str());
            Ok((find_or_create_artist(tx, lib, name, now)?, name))
        })
        .collect()
}

/// Replaces track `id`'s artist, album-artist and tag links wholesale with `credits` and
/// `tag_values`, its tags' values by type, and adds each tag to `touched`.
fn replace_links(
    tx: &Transaction<'_>,
    lib: i64,
    id: i64,
    credits: &Credits<'_>,
    tag_values: &BTreeMap<String, Vec<String>>,
    touched: &mut Touched,
) -> Result<()> {
    tx.prepare_cached("DELETE FROM track_artists WHERE track_id = ?1")?.execute([id])?;
    tx.prepare_cached("DELETE FROM track_album_artists WHERE track_id = ?1")?.execute([id])?;
    let mut artists = tx.prepare_cached(
        "INSERT INTO track_artists (library_id, track_id, position, artist_id, artist_name) \
         VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT DO NOTHING",
    )?;
    for (pos, (artist_id, name)) in credits.artists.iter().enumerate() {
        artists.execute(params![lib, id, pos, artist_id, name.map(str::trim)])?;
    }
    let mut album_artists = tx.prepare_cached(
        "INSERT INTO track_album_artists (library_id, track_id, position, artist_id, artist_name) \
         VALUES (?1, ?2, ?3, ?4, ?5)",
    )?;
    for (pos, (artist_id, name)) in credits.album_artists.iter().enumerate() {
        album_artists.execute(params![lib, id, pos, artist_id, name.map(str::trim)])?;
    }
    replace_tags(tx, lib, id, tag_values, touched)
}

/// Writes the tags read again from the unchanged file of track `reread.track_id`, of every type,
/// with the generation they were read with, and keeps everything else the track holds, its analysis
/// included. Only when its tags changed does it record the track in the feed at `now` and add
/// what it points at to `touched`, so tags read as they were change nothing derived and announce
/// nothing. A track of another library is logged and skipped. A reread carries tag types' values
/// only, never the title, ISRC, identifiers or artists, so it leaves the track's identifier rows
/// and match keys as they are.
pub fn reread_tags(
    tx: &Transaction<'_>,
    lib: i64,
    reread: &TagsReread,
    now: i64,
    touched: &mut Touched,
) -> Result<()> {
    let id = reread.track_id;
    let updated = tx
        .prepare_cached("UPDATE tracks SET tags_generation = ?3 WHERE id = ?1 AND library_id = ?2")?
        .execute(params![id, lib, reread.tags_generation])?;
    if updated == 0 {
        tracing::error!(track = id, "tags read again for a track of another library; skipped");
        return Ok(());
    }
    let before = tag_links(tx, id)?;
    let mut reached = Touched::default();
    reached.track(tx, lib, id)?;
    replace_tags(tx, lib, id, &reread.tag_values, &mut reached)?;
    if tag_links(tx, id)? == before {
        return Ok(());
    }
    touched.albums.extend(reached.albums);
    touched.artists.extend(reached.artists);
    touched.tags.extend(reached.tags);
    feed::record(tx, lib, Entity::Track, id, Op::Upsert, now)
}

/// Track `id`'s tags, each with its spelling in the file, by tag.
fn tag_links(tx: &Transaction<'_>, id: i64) -> Result<Vec<(i64, String)>> {
    tx.prepare_cached(
        "SELECT tag_id, tag_name FROM track_tags WHERE track_id = ?1 ORDER BY tag_id, tag_name",
    )?
    .query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?
    .collect()
}

/// Replaces track `id`'s tag links wholesale with `tag_values`, its tags' values by type, and
/// adds each tag to `touched`.
fn replace_tags(
    tx: &Transaction<'_>,
    lib: i64,
    id: i64,
    tag_values: &BTreeMap<String, Vec<String>>,
    touched: &mut Touched,
) -> Result<()> {
    tx.prepare_cached("DELETE FROM track_tags WHERE track_id = ?1")?.execute([id])?;
    let mut tags = tx.prepare_cached(
        "INSERT INTO track_tags (library_id, track_id, tag_id, tag_name) VALUES (?1, ?2, ?3, ?4) \
         ON CONFLICT DO NOTHING",
    )?;
    for (tag_type, values) in tag_values {
        for value in values {
            let tag_id = find_or_create_tag(tx, lib, tag_type, value)?;
            tags.execute(params![lib, id, tag_id, value.trim()])?;
            touched.tags.insert(tag_id);
        }
    }
    Ok(())
}

/// Replaces track `id`'s lyrics with `lyrics`, or removes them when it is `None`. Lyrics
/// rewritten as they were are left alone and raise nothing, so rescanning a file neither makes a
/// device download its lyrics again nor moves the library's lyrics version, which the
/// `lyrics_changed` trigger raises only for a change, so the lyric index is not rebuilt; any
/// other change raises the track's `extras_rev`.
fn replace_lyrics(tx: &Transaction<'_>, lib: i64, id: i64, lyrics: Option<&Lyrics>) -> Result<()> {
    let Some(lyrics) = lyrics else {
        let removed =
            tx.prepare_cached("DELETE FROM track_lyrics WHERE track_id = ?1")?.execute([id])?;
        return raise_extras_rev(tx, id, removed);
    };
    let (plain, synced) = match lyrics {
        Lyrics::Plain(text) => (Some(text), None),
        Lyrics::Synced(lines) => (None, Some(Json(lines))),
    };
    let changed = tx
        .prepare_cached(
        "INSERT INTO track_lyrics (library_id, track_id, plain, synced) VALUES (?1, ?2, ?3, ?4) \
         ON CONFLICT (track_id) DO UPDATE SET plain = excluded.plain, synced = excluded.synced \
         WHERE plain IS NOT excluded.plain OR synced IS NOT excluded.synced",
        )?
        .execute(params![lib, id, plain, synced])?;
    raise_extras_rev(tx, id, changed)
}

/// Raises track `id`'s `extras_rev` by one when `changed` rows of its lyrics changed.
fn raise_extras_rev(tx: &Transaction<'_>, id: i64, changed: usize) -> Result<()> {
    if changed > 0 {
        tx.prepare_cached("UPDATE tracks SET extras_rev = extras_rev + 1 WHERE id = ?1")?
            .execute([id])?;
    }
    Ok(())
}
