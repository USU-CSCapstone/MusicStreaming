//! Joining two tracks (`design/identity.md` §2, Absorb): a present track takes what users attached
//! to a missing one of the same library, as each user's own edit would move it, and the missing
//! track's row stays, still missing, naming the track that absorbed it.

use jewelcase_catalog::mutate::{self, Places, Repointed, Writer};
use jewelcase_scanner::TrackId;
use rusqlite::{Connection, OptionalExtension, Transaction, params};

use super::effects::record_absorbed;
use super::feed::{self, Entity, Op};
use super::{Database, DbError, now_ms};

/// How long before a track went missing a copy of its audio may have been added and still be its
/// replacement: copying files to a new place and deleting the originals a little later is a
/// reorganisation, and the watcher reads the copies within seconds of their arrival.
pub const RECENT_COPY_DAYS: i64 = 7;

/// A day, in milliseconds.
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// What [`absorb`] did.
#[derive(Debug, PartialEq, Eq)]
pub enum Absorbed {
    /// The missing track's places are the present one's now.
    Joined(Join),
    /// Not a missing and a present track of the library: nothing was written.
    Refused,
}

/// What a join moved.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Join {
    /// Whether the present track is the missing one's replacement ([`is_replacement`]), which
    /// a hide follows.
    pub replacement: bool,
    /// Whether both tracks held one audio key, which the missing track now records.
    pub exact: bool,
    /// What the re-point did for each user who had anything of the missing track, by user, in
    /// order of their IDs.
    pub users: Vec<(i64, Repointed)>,
    /// How many plays count under the present track now.
    pub plays: usize,
}

/// Whether `present` is the replacement of `missing`, both tracks of `library`, by Design §2's
/// rule: it was added at or after the start of the scan that marked `missing` missing (the latest
/// scan of the library that started at or before `missing_since`, or, when no such scan row
/// remains, at or after `missing_since` itself), or it holds `missing`'s audio key and was added
/// within [`RECENT_COPY_DAYS`] before `missing` went missing. Otherwise it is a kept copy. It
/// reads `present`'s `added_at` as it stands, so a track that has absorbed an older one, and taken
/// its time, is no longer a recent copy. A `missing` that is not missing, or a track the library
/// does not have, is no replacement.
pub fn is_replacement(
    conn: &Connection,
    library: i64,
    missing: TrackId,
    present: TrackId,
) -> Result<bool, DbError> {
    let (Some(m), Some(n)) = (track(conn, library, missing)?, track(conn, library, present)?)
    else {
        return Ok(false);
    };
    Ok(replaces(conn, library, &m, &n)?)
}

/// Moves what users attached to track `missing` of `library` onto track `present`, in one
/// transaction (`design/identity.md` §2). Refused, and nothing written, unless `missing` is a
/// missing track of `library` and `present` a present one.
///
/// For each user with an item of `missing` in a playlist of theirs, or a hide of it, the shared
/// re-point (`jewelcase_catalog::mutate::Writer::repoint`) moves them as that user's own edit
/// would, with the account feed's rows of it: items in place, with each playlist's totals,
/// artwork and version; a like unless they hid or like `present` already; a hide only when
/// `present` is a replacement ([`is_replacement`]). What `present` gains is a new mark, and
/// `missing`'s marks stay as they were ([`record_absorbed`]). Plays of `missing` count under
/// `present`, one update through `plays_by_track`, their snapshots untouched. `present` takes the
/// earlier `added_at` of the two. `missing` keeps its row, its identifiers and its fingerprint,
/// stays missing, and names `present` in `replaced_by`, with `replaced_exact` set when both held
/// one audio key. Both tracks are updates in the library feed, and the library's
/// `identity_changed_at` moves on as a scan batch moves it.
pub fn absorb(
    db: &Database,
    library: i64,
    missing: TrackId,
    present: TrackId,
) -> Result<Absorbed, DbError> {
    db.write_blocking(move |tx| absorb_in(tx, library, missing, present))
}

/// Points the plays of track `?2` of library `?1` at track `?3`, one range of `plays_by_track`,
/// and leaves their snapshots as they are.
pub(super) const PLAYS: &str =
    "UPDATE plays SET track_id = ?3 WHERE library_id = ?1 AND track_id = ?2";

/// What a join reads of a track.
struct Track {
    id: TrackId,
    missing_since: Option<i64>,
    audio_key: Option<Vec<u8>>,
    added_at: i64,
}

/// Track `id` of `library`, if the library has it.
fn track(conn: &Connection, library: i64, id: TrackId) -> rusqlite::Result<Option<Track>> {
    conn.prepare_cached(
        "SELECT missing_since, audio_key, added_at FROM tracks WHERE id = ?1 AND library_id = ?2",
    )?
    .query_row(params![id, library], |r| {
        Ok(Track { id, missing_since: r.get(0)?, audio_key: r.get(1)?, added_at: r.get(2)? })
    })
    .optional()
}

/// [`is_replacement`] for the two tracks as read.
fn replaces(conn: &Connection, library: i64, m: &Track, n: &Track) -> rusqlite::Result<bool> {
    let Some(missing_since) = m.missing_since else { return Ok(false) };
    // Every scan that started by then was created by then: one range of `scans_by_created`.
    let started: Option<i64> = conn
        .prepare_cached(
            "SELECT max(started_at) FROM scans \
             WHERE library_id = ?1 AND created_at <= ?2 AND started_at <= ?2",
        )?
        .query_row(params![library, missing_since], |r| r.get(0))?;
    if n.added_at >= started.unwrap_or(missing_since) {
        return Ok(true);
    }
    let recent = missing_since.saturating_sub(RECENT_COPY_DAYS * DAY_MS);
    Ok(exact(m, n) && n.added_at >= recent)
}

/// Whether two tracks hold one audio key.
fn exact(m: &Track, n: &Track) -> bool {
    m.audio_key.is_some() && m.audio_key == n.audio_key
}

/// [`absorb`] in the writer's transaction.
fn absorb_in(
    tx: &Transaction<'_>,
    library: i64,
    missing: TrackId,
    present: TrackId,
) -> rusqlite::Result<Absorbed> {
    let (Some(m), Some(n)) = (track(tx, library, missing)?, track(tx, library, present)?) else {
        return Ok(Absorbed::Refused);
    };
    if m.missing_since.is_none() || n.missing_since.is_some() {
        return Ok(Absorbed::Refused);
    }
    // Read before `present` takes the earlier time.
    let replacement = replaces(tx, library, &m, &n)?;
    let exact = exact(&m, &n);
    let now = now_ms();

    let users: Vec<i64> = tx
        .prepare_cached(
            "SELECT p.user_id FROM playlist_items i INDEXED BY playlist_items_by_track \
             CROSS JOIN playlists p ON p.id = i.playlist_id \
             WHERE i.library_id = ?1 AND i.track_id = ?2 AND p.library_id = ?1 \
             UNION SELECT user_id FROM hidden_tracks WHERE library_id = ?1 AND track_id = ?2 \
             ORDER BY 1",
        )?
        .query_map(params![library, m.id], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut join = Join { replacement, exact, ..Join::default() };
    for user in users {
        let mut effects = |effect| record_absorbed(tx, user, library, m.id, effect);
        let mut w = Writer::new(tx, user, library, now, &mut effects);
        let done = w.repoint(m.id, n.id, Places::All { replacement }).map_err(sql)?;
        join.users.push((user, done));
    }

    join.plays = tx.prepare_cached(PLAYS)?.execute(params![library, m.id, n.id])?;
    tx.prepare_cached(
        "UPDATE tracks SET added_at = min(added_at, ?3) WHERE id = ?1 AND library_id = ?2",
    )?
    .execute(params![n.id, library, m.added_at])?;
    tx.prepare_cached(
        "UPDATE tracks SET replaced_by = ?3, replaced_exact = ?4 WHERE id = ?1 AND library_id = ?2",
    )?
    .execute(params![m.id, library, n.id, exact])?;
    for id in [m.id, n.id] {
        feed::record(tx, library, Entity::Track, id, Op::Upsert, now)?;
    }
    // Always above the stamp it replaces, as a scan batch stamps it.
    tx.prepare_cached(
        "UPDATE libraries SET identity_changed_at = MAX(identity_changed_at + 1, ?2) WHERE id = ?1",
    )?
    .execute(params![library, now])?;
    Ok(Absorbed::Joined(join))
}

/// A refusal of the re-point as a database error, so the join rolls back. The checks above leave
/// it none to make: two different tracks, both the library's.
fn sql(error: mutate::Error) -> rusqlite::Error {
    match error {
        mutate::Error::Sql(error) => error,
        error => rusqlite::Error::ToSqlConversionFailure(Box::new(error)),
    }
}
