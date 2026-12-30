//! Joining two tracks (`design/identity.md` §2, Absorb): a present track takes what users attached
//! to a missing one of the same library, as each user's own edit would move it, and the missing
//! track's row stays, still missing, naming the track that absorbed it. The join writes down what
//! it moved (`absorbed_moves`), and an undo puts that back, but for what users changed since.

use std::collections::BTreeMap;

use jewelcase_catalog::liked;
use jewelcase_catalog::mutate::{self, Effect, Fate, KEY_GAP, Place, Places, Repointed, Writer};
use jewelcase_scanner::TrackId;
use rusqlite::types::Value;
use rusqlite::{Connection, OptionalExtension, ToSql, Transaction, params};

use super::effects::{record, record_absorbed};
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

/// What a join moved, which it also writes down for [`undo`].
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
    /// How many plays count under the present track now, moved in chunks after the join's own
    /// transaction ([`move_plays`]).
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
/// transaction (`design/identity.md` §2), and then its plays, in chunks. Refused, and nothing
/// written, unless `missing` is a missing track of `library` and `present` a present one, or while
/// plays of the library are still moving: it first finishes what earlier joins and undos left,
/// so only a join or undo racing it can leave some.
///
/// For each user with an item of `missing` in a playlist of theirs, or a hide of it, the shared
/// re-point (`jewelcase_catalog::mutate::Writer::repoint`) moves them as that user's own edit
/// would, with the account feed's rows of it: items in place, with each playlist's totals,
/// artwork and version; a like unless they hid or like `present` already; a hide only when
/// `present` is a replacement ([`is_replacement`]). What `present` gains is a new mark, and
/// `missing`'s marks stay as they were ([`record_absorbed`]). `present` takes the
/// earlier `added_at` of the two. `missing` keeps its row, its identifiers and its fingerprint,
/// stays missing, and names `present` in `replaced_by`, with `replaced_exact` set when both held
/// one audio key. Both tracks are updates in the library feed, and the library's
/// `identity_changed_at` moves on as a scan batch moves it.
///
/// What it moved is written to `absorbed_moves` under `missing`, replacing any earlier record of
/// it: each item re-pointed and each like dropped, with its time; each hide moved or dropped,
/// with its time; and `present`'s own `added_at`. `present`'s own record, of a join of its own it
/// came back from, is deleted whole: it may be of a join into `missing`, which this one takes
/// back, and the record names no survivor to tell (the takeover rows narrow it to the pair).
///
/// When `missing` has plays, the join's transaction leaves a `plays_to` row naming `present`,
/// and the plays follow after it, [`PLAYS_CHUNK`] a transaction, each written to the record as it
/// moves, their snapshots untouched ([`move_plays`]). Meanwhile some still count under `missing`.
pub fn absorb(
    db: &Database,
    library: i64,
    missing: TrackId,
    present: TrackId,
) -> Result<Absorbed, DbError> {
    finish(db, library, None)?;
    match db.write_blocking(move |tx| absorb_in(tx, library, missing, present))? {
        Absorbed::Joined(mut join) => {
            join.plays = finish(db, library, Some(missing))?;
            Ok(Absorbed::Joined(join))
        }
        Absorbed::Refused => Ok(Absorbed::Refused),
    }
}

/// The most plays one transaction of [`move_plays`] moves: each is an update of a row on a page
/// of its own and a row of the record, so a chunk holds the writer about as long as a scan batch
/// (`design/scanning.md` §7).
pub const PLAYS_CHUNK: usize = 500;

/// Up to `?3` plays of track `?2` of library `?1`, by user and ID: one range of `plays_by_track`.
pub(super) const PLAYS_OF: &str =
    "SELECT user_id, id FROM plays WHERE library_id = ?1 AND track_id = ?2 LIMIT ?3";

/// Points play `?2` of user `?1` in library `?3` at track `?4` while it names track `?5`, by its
/// key, and leaves its snapshot as it is.
pub(super) const MOVE_PLAY: &str = "UPDATE plays SET track_id = ?4 \
     WHERE user_id = ?1 AND id = ?2 AND library_id = ?3 AND track_id = ?5";

/// The plays of library `?1` still to move, of track `?2` alone when it is not `NULL`: each
/// `plays_to` and `plays_back` row, as `(track, kind, other track)`, read from
/// `absorbed_moves_pending`, which holds those rows alone, so a library with nothing to move
/// costs one read of an empty range.
pub(super) const PENDING: &str = "SELECT r.track_id, r.kind, r.a \
     FROM absorbed_moves r INDEXED BY absorbed_moves_pending \
     CROSS JOIN tracks t ON t.id = r.track_id \
     WHERE r.kind IN ('plays_to', 'plays_back') AND t.library_id = ?1 \
     AND (?2 IS NULL OR r.track_id = ?2)";

/// Deletes the record of track `?1`.
const FORGET: &str = "DELETE FROM absorbed_moves WHERE track_id = ?1";

/// What one [`move_plays`] did.
#[derive(Debug, PartialEq, Eq)]
pub struct Moved {
    /// How many plays it moved.
    pub plays: usize,
    /// Whether the library has none left to move.
    pub done: bool,
}

/// Moves up to `limit` plays of `library` that a join or an undo left to move, in one write
/// transaction, and says whether any are left. Each `plays_to` row of a track's record moves that
/// track's plays to the survivor it names, writing each to the record, while the track still
/// names that survivor in `replaced_by`; once it does not (its file returned, or its row went),
/// the rest stay. Each `plays_back` row moves the record's plays back from the survivor it names,
/// while they still name it, deleting each `play` row. A row goes once nothing is left for it.
/// [`absorb`] and [`undo`] call it until done; whatever a stop or a crash leaves is for the
/// takeover job, which must call it on each pass (`design/identity.md` §2).
pub fn move_plays(db: &Database, library: i64, limit: usize) -> Result<Moved, DbError> {
    db.write_blocking(move |tx| move_chunk(tx, library, None, limit))
}

/// Calls [`move_plays`], of track `only` when given, until nothing is left, and returns how many
/// plays moved.
fn finish(db: &Database, library: i64, only: Option<TrackId>) -> Result<usize, DbError> {
    let mut plays = 0;
    loop {
        let moved = db.write_blocking(move |tx| move_chunk(tx, library, only, PLAYS_CHUNK))?;
        plays += moved.plays;
        if moved.done {
            return Ok(plays);
        }
    }
}

/// [`move_plays`] in the writer's transaction, of track `only` when given.
fn move_chunk(
    tx: &Connection,
    library: i64,
    only: Option<TrackId>,
    limit: usize,
) -> rusqlite::Result<Moved> {
    let limit = limit.max(1);
    let pending: Vec<(TrackId, String, TrackId)> = tx
        .prepare_cached(PENDING)?
        .query_map(params![library, only], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let (mut worked, mut plays) = (0, 0);
    for (track, kind, other) in pending {
        let left = limit - worked;
        if left == 0 {
            break;
        }
        let (seen, moved) = if kind == "plays_to" {
            plays_to(tx, library, track, other, left)?
        } else {
            plays_back(tx, library, track, other, left)?
        };
        (worked, plays) = (worked + seen, plays + moved);
        if seen < left {
            tx.prepare_cached(
                "DELETE FROM absorbed_moves WHERE track_id = ?1 AND kind = ?2 AND a = ?3 AND b = 0",
            )?
            .execute(params![track, kind, other])?;
        }
    }
    Ok(Moved { plays, done: worked < limit })
}

/// Moves up to `limit` plays of track `absorbed` of `library` to `survivor`, writing each to the
/// record, while `absorbed` names `survivor`. Returns how many plays it read and moved.
fn plays_to(
    tx: &Connection,
    library: i64,
    absorbed: TrackId,
    survivor: TrackId,
    limit: usize,
) -> rusqlite::Result<(usize, usize)> {
    let names: bool = tx
        .prepare_cached(
            "SELECT EXISTS (SELECT 1 FROM tracks \
             WHERE id = ?1 AND library_id = ?2 AND replaced_by = ?3)",
        )?
        .query_row(params![absorbed, library, survivor], |r| r.get(0))?;
    if !names {
        return Ok((0, 0));
    }
    let plays: Vec<(i64, Value)> = tx
        .prepare_cached(PLAYS_OF)?
        .query_map(params![library, absorbed, limit], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut moved = 0;
    for (user, id) in &plays {
        remember(tx, absorbed, "play", *user, id, None)?;
        moved += tx
            .prepare_cached(MOVE_PLAY)?
            .execute(params![user, id, library, survivor, absorbed])?;
    }
    Ok((plays.len(), moved))
}

/// Moves up to `limit` plays of the record of track `absorbed` of `library` back from
/// `survivor`, while they name it, deleting each `play` row. Returns how many rows it read, and
/// how many plays moved.
fn plays_back(
    tx: &Connection,
    library: i64,
    absorbed: TrackId,
    survivor: TrackId,
    limit: usize,
) -> rusqlite::Result<(usize, usize)> {
    let plays: Vec<(i64, Value)> = tx
        .prepare_cached(
            "SELECT a, b FROM absorbed_moves WHERE track_id = ?1 AND kind = 'play' LIMIT ?2",
        )?
        .query_map(params![absorbed, limit], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut moved = 0;
    for (user, id) in &plays {
        moved += tx
            .prepare_cached(MOVE_PLAY)?
            .execute(params![user, id, library, absorbed, survivor])?;
        tx.prepare_cached(
            "DELETE FROM absorbed_moves WHERE track_id = ?1 AND kind = 'play' AND a = ?2 AND b = ?3",
        )?
        .execute(params![absorbed, user, id])?;
    }
    Ok((plays.len(), moved))
}

/// Whether plays of library `?1` are still moving: one read of `absorbed_moves_pending`.
const IN_FLIGHT: &str = "SELECT EXISTS (SELECT 1 FROM absorbed_moves r \
     INDEXED BY absorbed_moves_pending CROSS JOIN tracks t ON t.id = r.track_id \
     WHERE r.kind IN ('plays_to', 'plays_back') AND t.library_id = ?1)";

/// What [`undo`] did.
#[derive(Debug, PartialEq, Eq)]
pub enum Undone {
    /// What the join moved is the absorbed track's again, but for what users changed since.
    Restored(Restore),
    /// The absorbed track is no track of the library with a record of a join, or the survivor no
    /// other track of it, or plays of the library are still moving: nothing was written.
    Refused,
}

/// What an undo put back.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Restore {
    /// What went back for each user the record names, by user, in order of their IDs.
    pub users: Vec<(i64, Back)>,
    /// How many plays count under the absorbed track again, moved in chunks after the undo's own
    /// transaction ([`move_plays`]).
    pub plays: usize,
}

/// What went back to the absorbed track for one user.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Back {
    /// What the re-point back did: the items that hold the absorbed track again, in place, a like
    /// the join moved among them.
    pub items: Repointed,
    /// The likes the join dropped, given back with their times, each where it went: at its place,
    /// or just after an item that took its key since.
    pub likes: Vec<Place>,
    /// The hide the absorbed track has back, with its time.
    pub hide: Option<i64>,
    /// Whether that hide is the one the join moved, and so left the survivor.
    pub unhid: bool,
}

/// Puts back what the join of track `absorbed` of `library` moved, as its record has it, from
/// track `survivor`, which holds it now, in one transaction (`design/identity.md` §2), and then
/// its plays, in chunks. Refused, and nothing written, unless `absorbed` is a track of `library`
/// with a record of a join and `survivor` another track of it, or while plays of the library are
/// still moving, as for [`absorb`]. `absorbed` may be missing still, or present again.
///
/// For each user the record names, in ID order, through the write a user's own edit takes, with
/// its account-feed rows: each recorded item still holding `survivor` under its key and time goes
/// back in place through the shared re-point (`Places::Only`), with its playlist's totals,
/// artwork and version; each like the join dropped is given back at its place with its time; a
/// hide the join moved leaves `survivor` when that hide still carries the recorded time, and one
/// it dropped is given back, each with its time; no like or hide goes back to a track the user
/// likes or hid since. Every like or hide it changes is a mark, as the user's own would be: what
/// `survivor` loses withdraws the mark the join wrote, and what `absorbed` regains is marked
/// after it. `survivor` has its own `added_at` back while it carries `absorbed`'s. What users
/// changed since stays: an item removed or moved, a like or hide given to `survivor`, a play made
/// since. The record is deleted but for its `play` rows, `absorbed` names no survivor, both tracks
/// are updates in the library feed, and the library's `identity_changed_at` moves on as the join
/// moved it. A `plays_back` row naming `survivor` is left, and the recorded plays still of
/// `survivor` go back after it, [`PLAYS_CHUNK`] a transaction, each `play` row deleted as its play
/// goes ([`move_plays`]).
pub fn undo(
    db: &Database,
    library: i64,
    absorbed: TrackId,
    survivor: TrackId,
) -> Result<Undone, DbError> {
    finish(db, library, None)?;
    match db.write_blocking(move |tx| undo_in(tx, library, absorbed, survivor))? {
        Undone::Restored(mut restore) => {
            restore.plays = finish(db, library, Some(absorbed))?;
            Ok(Undone::Restored(restore))
        }
        Undone::Refused => Ok(Undone::Refused),
    }
}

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

/// [`absorb`] in the writer's transaction, but for the plays, which it leaves to [`move_plays`].
pub(super) fn absorb_in(
    tx: &Transaction<'_>,
    library: i64,
    missing: TrackId,
    present: TrackId,
) -> rusqlite::Result<Absorbed> {
    let (Some(m), Some(n)) = (track(tx, library, missing)?, track(tx, library, present)?) else {
        return Ok(Absorbed::Refused);
    };
    if m.missing_since.is_none() || n.missing_since.is_some() || in_flight(tx, library)? {
        return Ok(Absorbed::Refused);
    }
    // Read before `present` takes the earlier time.
    let replacement = replaces(tx, library, &m, &n)?;
    let exact = exact(&m, &n);
    let now = now_ms();
    // An earlier record of `missing` is replaced, and `present` keeps none of its own.
    for id in [m.id, n.id] {
        tx.prepare_cached(FORGET)?.execute([id])?;
    }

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
        write_down(tx, m.id, user, &done)?;
        join.users.push((user, done));
    }

    // The plays follow in transactions of their own, from this row.
    tx.prepare_cached(
        "INSERT INTO absorbed_moves (track_id, kind, a, b) SELECT ?2, 'plays_to', ?3, 0 \
         WHERE EXISTS (SELECT 1 FROM plays WHERE library_id = ?1 AND track_id = ?2)",
    )?
    .execute(params![library, m.id, n.id])?;
    remember(tx, m.id, "added_at", 0, 0, Some(n.added_at))?;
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

/// Whether plays of `library` are still moving.
fn in_flight(conn: &Connection, library: i64) -> rusqlite::Result<bool> {
    conn.prepare_cached(IN_FLIGHT)?.query_row([library], |r| r.get(0))
}

/// Writes what `user`'s re-point `done` moved off track `absorbed` to its record.
fn write_down(
    tx: &Connection,
    absorbed: TrackId,
    user: i64,
    done: &Repointed,
) -> rusqlite::Result<()> {
    for place in &done.items {
        remember(tx, absorbed, "item", place.playlist, place.key, Some(place.added_at))?;
    }
    for like in &done.likes {
        if let Fate::Dropped(place) = like {
            remember(
                tx,
                absorbed,
                "like_dropped",
                place.playlist,
                place.key,
                Some(place.added_at),
            )?;
        }
    }
    match done.hide {
        Some(Fate::Moved(at)) => remember(tx, absorbed, "hide_moved", user, 0, Some(at)),
        Some(Fate::Dropped(at)) => remember(tx, absorbed, "hide_dropped", user, 0, Some(at)),
        None => Ok(()),
    }
}

/// Writes one row of track `absorbed`'s record.
fn remember(
    tx: &Connection,
    absorbed: TrackId,
    kind: &str,
    a: i64,
    b: impl ToSql,
    at: Option<i64>,
) -> rusqlite::Result<()> {
    tx.prepare_cached(
        "INSERT INTO absorbed_moves (track_id, kind, a, b, at) VALUES (?1, ?2, ?3, ?4, ?5)",
    )?
    .execute(params![absorbed, kind, a, b, at])
    .map(drop)
}

/// What the record of a join holds for one user.
#[derive(Default)]
struct Recorded {
    /// The items to move back, each `(playlist, key)`: those that still hold the survivor, with
    /// the time they had.
    items: Vec<(i64, i64)>,
    /// The likes the join dropped.
    likes: Vec<Place>,
    /// The hide the join moved (`true`) or dropped, and its time.
    hide: Option<(bool, i64)>,
}

/// [`undo`] in the writer's transaction, but for the plays, which it leaves to [`move_plays`].
pub(super) fn undo_in(
    tx: &Transaction<'_>,
    library: i64,
    absorbed: TrackId,
    survivor: TrackId,
) -> rusqlite::Result<Undone> {
    let (Some(m), Some(n)) = (track(tx, library, absorbed)?, track(tx, library, survivor)?) else {
        return Ok(Undone::Refused);
    };
    // Every join writes this row, and an undo deletes it at once, though its plays go later.
    let recorded: bool = tx
        .prepare_cached(
            "SELECT EXISTS (SELECT 1 FROM absorbed_moves \
             WHERE track_id = ?1 AND kind = 'added_at' AND a = 0 AND b = 0)",
        )?
        .query_row([m.id], |r| r.get(0))?;
    if m.id == n.id || !recorded || in_flight(tx, library)? {
        return Ok(Undone::Refused);
    }
    let now = now_ms();

    let mut restore = Restore::default();
    for (user, these) in recorded_by_user(tx, library, m.id, n.id)? {
        let mut effects = |effect| record(tx, user, library, effect);
        let mut back = Back::default();
        if !these.items.is_empty() {
            let mut w = Writer::new(tx, user, library, now, &mut effects);
            back.items = w.repoint(n.id, m.id, Places::Only(&these.items)).map_err(sql)?;
        }
        for place in these.likes {
            back.likes.extend(give_like(tx, user, library, m.id, place, now, &mut effects)?);
        }
        if let Some((moved, at)) = these.hide
            && give_hide(tx, user, library, (m.id, n.id), (moved, at), &mut effects)?
        {
            back.hide = Some(at);
            back.unhid = moved;
        }
        restore.users.push((user, back));
    }

    let added_at: Option<i64> = tx
        .prepare_cached(
            "SELECT at FROM absorbed_moves WHERE track_id = ?1 AND kind = 'added_at' AND a = 0",
        )?
        .query_row([m.id], |r| r.get(0))
        .optional()?
        .flatten();
    if let Some(own) = added_at {
        // Unless something since gave it another.
        tx.prepare_cached(
            "UPDATE tracks SET added_at = ?3 WHERE id = ?1 AND library_id = ?2 AND added_at = ?4",
        )?
        .execute(params![n.id, library, own, m.added_at])?;
    }
    tx.prepare_cached(
        "UPDATE tracks SET replaced_by = NULL, replaced_exact = 0 WHERE id = ?1 AND library_id = ?2",
    )?
    .execute(params![m.id, library])?;
    // The `play` rows stay, for the plays to go back from the survivor after this.
    tx.prepare_cached("DELETE FROM absorbed_moves WHERE track_id = ?1 AND kind <> 'play'")?
        .execute([m.id])?;
    tx.prepare_cached(
        "INSERT INTO absorbed_moves (track_id, kind, a, b) SELECT ?1, 'plays_back', ?2, 0 \
         WHERE EXISTS (SELECT 1 FROM absorbed_moves WHERE track_id = ?1 AND kind = 'play')",
    )?
    .execute(params![m.id, n.id])?;
    for id in [m.id, n.id] {
        feed::record(tx, library, Entity::Track, id, Op::Upsert, now)?;
    }
    tx.prepare_cached(
        "UPDATE libraries SET identity_changed_at = MAX(identity_changed_at + 1, ?2) WHERE id = ?1",
    )?
    .execute(params![library, now])?;
    Ok(Undone::Restored(restore))
}

/// The record of track `absorbed` of `library`, by user, in order of their IDs: each item only
/// while it is in a playlist of the library and holds `survivor` with the time it had, which an
/// item removed, or moved and so given another key, does not; each dropped like only while its
/// Liked Songs lasts; each hide only while its user's account lasts, not being deleted.
fn recorded_by_user(
    tx: &Connection,
    library: i64,
    absorbed: TrackId,
    survivor: TrackId,
) -> rusqlite::Result<Vec<(i64, Recorded)>> {
    let mut users: BTreeMap<i64, Recorded> = BTreeMap::new();
    let items = tx
        .prepare_cached(
            "SELECT p.user_id, r.a, r.b FROM absorbed_moves r \
             CROSS JOIN playlist_items i ON i.playlist_id = r.a AND i.key = r.b \
             CROSS JOIN playlists p ON p.id = i.playlist_id \
             WHERE r.track_id = ?1 AND r.kind = 'item' AND i.library_id = ?2 \
             AND i.track_id = ?3 AND i.added_at IS r.at AND p.library_id = ?2",
        )?
        .query_map(params![absorbed, library, survivor], |r| {
            Ok((r.get(0)?, (r.get(1)?, r.get(2)?)))
        })?
        .collect::<rusqlite::Result<Vec<(i64, (i64, i64))>>>()?;
    for (user, item) in items {
        users.entry(user).or_default().items.push(item);
    }
    let likes = tx
        .prepare_cached(
            "SELECT p.user_id, r.a, r.b, r.at FROM absorbed_moves r \
             CROSS JOIN playlists p ON p.id = r.a \
             WHERE r.track_id = ?1 AND r.kind = 'like_dropped' AND p.library_id = ?2 \
             AND p.kind = 'liked' ORDER BY r.a, r.b",
        )?
        .query_map(params![absorbed, library], |r| {
            Ok((r.get(0)?, Place { playlist: r.get(1)?, key: r.get(2)?, added_at: r.get(3)? }))
        })?
        .collect::<rusqlite::Result<Vec<(i64, Place)>>>()?;
    for (user, place) in likes {
        users.entry(user).or_default().likes.push(place);
    }
    let hides = tx
        .prepare_cached(
            "SELECT r.a, r.kind = 'hide_moved', r.at FROM absorbed_moves r \
             CROSS JOIN users u ON u.id = r.a \
             WHERE r.track_id = ?1 AND r.kind IN ('hide_moved', 'hide_dropped') \
             AND u.status <> 'deleting'",
        )?
        .query_map([absorbed], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?))))?
        .collect::<rusqlite::Result<Vec<(i64, (bool, i64))>>>()?;
    for (user, hide) in hides {
        users.entry(user).or_default().hide = Some(hide);
    }
    Ok(users.into_iter().collect())
}

/// Whether `user` likes or hid `track` of `library`.
fn marked(conn: &Connection, user: i64, library: i64, track: TrackId) -> rusqlite::Result<bool> {
    let hid: bool = conn
        .prepare_cached(
            "SELECT EXISTS (SELECT 1 FROM hidden_tracks \
             WHERE user_id = ?1 AND library_id = ?2 AND track_id = ?3)",
        )?
        .query_row(params![user, library, track], |r| r.get(0))?;
    let Some((id, _)) = liked::find(conn, user, library)? else { return Ok(hid) };
    let likes: bool = conn
        .prepare_cached(
            "SELECT EXISTS (SELECT 1 FROM playlist_items INDEXED BY playlist_items_by_track \
             WHERE library_id = ?1 AND track_id = ?2 AND playlist_id = ?3)",
        )?
        .query_row(params![library, track, id], |r| r.get(0))?;
    Ok(hid || likes)
}

/// Gives `user`'s like of track `absorbed` of `library` back at `place` of their Liked Songs with
/// its time, unless they like or hid the track since. When an item has taken the key since, the
/// like goes just after it, where its time puts it; with no key left there, it is not given back.
/// Moves the playlist on as a like does. Returns where it was given back.
fn give_like(
    tx: &Connection,
    user: i64,
    library: i64,
    absorbed: TrackId,
    place: Place,
    now: i64,
    effects: &mut dyn FnMut(Effect) -> rusqlite::Result<()>,
) -> rusqlite::Result<Option<Place>> {
    let Place { playlist, key, added_at } = place;
    if marked(tx, user, library, absorbed)? {
        return Ok(None);
    }
    let taken = |key| -> rusqlite::Result<bool> {
        tx.prepare_cached("SELECT 1 FROM playlist_items WHERE playlist_id = ?1 AND key = ?2")?
            .exists(params![playlist, key])
    };
    let key = if taken(key)? {
        let next: Option<i64> = tx
            .prepare_cached(
                "SELECT min(key) FROM playlist_items WHERE playlist_id = ?1 AND key > ?2",
            )?
            .query_row(params![playlist, key], |r| r.get(0))?;
        let after = match next {
            Some(next) => next.checked_sub(key).map(|gap| key + gap / 2),
            None => key.checked_add(KEY_GAP),
        };
        match after {
            Some(after) if after != key => after,
            _ => return Ok(None),
        }
    } else {
        key
    };
    let duration: i64 = tx
        .prepare_cached("SELECT duration_us FROM tracks WHERE library_id = ?1 AND id = ?2")?
        .query_row(params![library, absorbed], |r| r.get(0))?;
    tx.prepare_cached(
        "INSERT INTO playlist_items (playlist_id, key, library_id, track_id, added_at) \
         VALUES (?1, ?2, ?3, ?4, ?5)",
    )?
    .execute(params![playlist, key, library, absorbed, added_at])?;
    effects(Effect::Item { playlist, key, kept: true })?;
    tx.prepare_cached(
        "UPDATE playlists SET track_count = track_count + 1, duration_us = duration_us + ?2, \
         version = version + 1, modified_at = ?3 WHERE id = ?1",
    )?
    .execute(params![playlist, duration, now])?;
    effects(Effect::Playlist { id: playlist })?;
    effects(Effect::Liked { track: absorbed, liked: true })?;
    Ok(Some(Place { playlist, key, added_at }))
}

/// Gives `user`'s hide back to track `absorbed` of `library`, at time `at`, unless they like or
/// hid it since: one the join `moved` only when `survivor` still carries it, with that time,
/// and is unhidden, one it dropped as it was. Returns whether it was given back.
fn give_hide(
    tx: &Connection,
    user: i64,
    library: i64,
    (absorbed, survivor): (TrackId, TrackId),
    (moved, at): (bool, i64),
    effects: &mut dyn FnMut(Effect) -> rusqlite::Result<()>,
) -> rusqlite::Result<bool> {
    if marked(tx, user, library, absorbed)? {
        return Ok(false);
    }
    if moved {
        // A hide of the survivor's at another time is one the user gave it since.
        let left = tx
            .prepare_cached(
                "DELETE FROM hidden_tracks \
                 WHERE user_id = ?1 AND library_id = ?2 AND track_id = ?3 AND hidden_at = ?4",
            )?
            .execute(params![user, library, survivor, at])?;
        if left == 0 {
            return Ok(false);
        }
        effects(Effect::Hidden { track: survivor, hidden: false })?;
    }
    tx.prepare_cached(
        "INSERT INTO hidden_tracks (user_id, library_id, track_id, hidden_at) \
         VALUES (?1, ?2, ?3, ?4)",
    )?
    .execute(params![user, library, absorbed, at])?;
    effects(Effect::Hidden { track: absorbed, hidden: true })?;
    Ok(true)
}

/// A refusal of the re-point as a database error, so the join or undo rolls back. The checks
/// above leave it none to make: two different tracks, both the library's.
fn sql(error: mutate::Error) -> rusqlite::Error {
    match error {
        mutate::Error::Sql(error) => error,
        error => rusqlite::Error::ToSqlConversionFailure(Box::new(error)),
    }
}
