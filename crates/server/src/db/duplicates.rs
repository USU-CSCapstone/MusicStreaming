//! The duplicate report (`design/identity.md` §2, `design/scanning.md` §14): a library's groups
//! of likely duplicates, of four kinds, recomputed whole and swapped in, so a reader always sees
//! one whole report. This is the only writer of `duplicate_groups`, `duplicate_members` and the
//! `libraries.duplicates_*` columns, and it writes nothing else.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use jewelcase_scanner::{
    ANALYZER_VERSION, Fingerprinted, comparable_fingerprint, same_recording_of_comparable,
};
use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ToSqlOutput, ValueRef};
use rusqlite::{Connection, OptionalExtension, Result, ToSql, params};
use serde::{Deserialize, Serialize};

use super::{Database, DbError, new_id, now_ms};

/// The most present tracks a candidate block may hold and still be compared: a value shared by
/// more identifies nothing, and comparing every pair of them would cost the square of their
/// number.
pub const BLOCK_MAX: usize = 32;

/// Groups of tracks, each by ID.
type Groups = Vec<Vec<i64>>;

/// The most rows one write transaction holds, so no write keeps the writer longer than a scan
/// batch does.
const CHUNK: usize = 500;

/// The most tracks whose fingerprints one read loads, about 3.8 MB of them, so the comparison
/// never holds more than that in memory or a read open for long.
const PRINTS_CHUNK: usize = 1_000;

/// A kind of duplicate group (`design/identity.md` §2).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// Present tracks sharing an audio key.
    SameAudio,
    /// Present tracks of one candidate block whose fingerprints are the same recording: likely.
    SameRecording,
    /// Present tracks with the same title, artists, album, disc and track number.
    SameTags,
    /// The present tracks of an album found in two places that are not its discs.
    AlbumTwice,
}

impl Kind {
    /// Every kind, in the order a recompute writes them.
    pub const ALL: [Kind; 4] =
        [Kind::SameAudio, Kind::SameRecording, Kind::SameTags, Kind::AlbumTwice];

    /// The kind as `duplicate_groups.kind` stores it, the word it serialises as.
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::SameAudio => "sameAudio",
            Kind::SameRecording => "sameRecording",
            Kind::SameTags => "sameTags",
            Kind::AlbumTwice => "albumTwice",
        }
    }
}

impl ToSql for Kind {
    fn to_sql(&self) -> Result<ToSqlOutput<'_>> {
        Ok(self.as_str().into())
    }
}

impl FromSql for Kind {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        let text = value.as_str()?;
        Kind::ALL
            .into_iter()
            .find(|kind| kind.as_str() == text)
            .ok_or_else(|| FromSqlError::Other(format!("no such duplicate kind: {text}").into()))
    }
}

/// What a recompute did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    /// The run it put in place, or `None` when it stopped first, or found another run put in
    /// place meanwhile: the previous report stands, and the next recompute deletes what this one
    /// wrote.
    pub run: Option<i64>,
    /// The `identity_changed_at` its first read saw, which the library now records as the
    /// report's (`duplicates_as_of`); 0 when it stopped.
    pub as_of: i64,
    /// The groups it wrote of each kind, in [`Kind::ALL`]'s order.
    pub groups: [usize; 4],
    /// The write transactions it took, its leftovers' deletion included.
    pub writes: usize,
    /// The most rows one of them wrote or deleted, at most 500.
    pub most_rows: usize,
    /// The longest one of them took, from being queued to being committed, so any wait for the
    /// writer is in it.
    pub longest_write: Duration,
}

impl Report {
    /// Whether it stopped before its run was in place.
    pub fn stopped(&self) -> bool {
        self.run.is_none()
    }

    /// The groups it wrote of `kind`.
    #[cfg_attr(not(test), expect(dead_code, reason = "the admin API (identity stack 15) reads it"))]
    pub fn groups_of(&self, kind: Kind) -> usize {
        self.groups[kind as usize]
    }
}

/// A library's report, as the job deciding whether to recompute it reads it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Status {
    /// The run readers see; 0 before the first report.
    pub run: i64,
    /// When the data of that run was read, in ms; `None` before the first report.
    pub computed_at: Option<i64>,
    /// The `identity_changed_at` that run's recompute read before any of its data.
    pub as_of: i64,
    /// The library's `identity_changed_at` now.
    pub identity_changed_at: i64,
}

impl Status {
    /// Whether the report may be stale: there is none yet, or something it reads has changed
    /// since its recompute first read. Stamps are compared, never a clock, so a write whose
    /// stamp the recompute's first read did not see always makes the library dirty, however
    /// its time compares with the recompute's.
    pub fn dirty(&self) -> bool {
        self.computed_at.is_none() || self.identity_changed_at > self.as_of
    }
}

/// Library `library`'s report status, `None` for no such library.
pub fn status(conn: &Connection, library: i64) -> Result<Option<Status>> {
    conn.prepare_cached(
        "SELECT duplicates_run, duplicates_computed_at, duplicates_as_of, identity_changed_at \
         FROM libraries WHERE id = ?1",
    )?
    .query_row([library], |r| {
        Ok(Status {
            run: r.get(0)?,
            computed_at: r.get(1)?,
            as_of: r.get(2)?,
            identity_changed_at: r.get(3)?,
        })
    })
    .optional()
}

/// How long a library under analysis waits between recomputes, in ms.
pub const BUSY_INTERVAL_MS: i64 = 3_600_000;

/// Whether library `?1` has a scan not yet finished, queued or running: one seek of
/// `scans_unfinished`, the partial index of exactly these states.
pub(crate) const SCAN_UNFINISHED: &str =
    "SELECT EXISTS (SELECT 1 FROM scans WHERE library_id = ?1 AND state IN ('queued', 'running'))";

/// Whether library `?1` has a present track analyzed below version `?2`, the analysis queue not
/// yet empty: one seek of `tracks_unanalyzed`, as the queue's pick reads its head.
pub(crate) const ANALYSIS_QUEUED: &str = "SELECT EXISTS (SELECT 1 FROM tracks \
     WHERE library_id = ?1 AND missing_since IS NULL AND analyzer_version < ?2)";

/// Whether the job should recompute library `library`'s report at `now` (ms): it is dirty
/// ([`Status::dirty`]), no scan of it is queued or running, and either its analysis queue is empty
/// or an hour has passed since the last recompute read its data ([`BUSY_INTERVAL_MS`]), so a
/// long analysis, which keeps changing fingerprints, does not cost a recompute each time. A
/// library with no report yet counts as an hour past. `false` for no such library. Each test is
/// one indexed read, asked only when the one before says yes, so a clean library costs one.
pub fn due(conn: &Connection, library: i64, now: i64) -> Result<bool> {
    let Some(status) = status(conn, library)? else { return Ok(false) };
    if !status.dirty() {
        return Ok(false);
    }
    let exists = |sql: &str, params: &[&dyn ToSql]| -> Result<bool> {
        conn.prepare_cached(sql)?.query_row(params, |r| r.get(0))
    };
    if exists(SCAN_UNFINISHED, &[&library])? {
        return Ok(false);
    }
    let hour_passed =
        status.computed_at.is_none_or(|at| now.saturating_sub(at) >= BUSY_INTERVAL_MS);
    Ok(hour_passed || !exists(ANALYSIS_QUEUED, &[&library, &ANALYZER_VERSION])?)
}

/// One group of a report.
#[cfg_attr(not(test), expect(dead_code, reason = "the admin API (identity stack 15) reads it"))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Group {
    pub id: i64,
    pub kind: Kind,
    /// Its tracks, by ID.
    pub tracks: Vec<i64>,
}

/// Where a page of [`groups`] ends, for the next to start after.
#[cfg_attr(not(test), expect(dead_code, reason = "the admin API (identity stack 15) reads it"))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cursor {
    /// The run the page was of.
    pub run: i64,
    pub kind: Kind,
    pub group: i64,
}

/// A page of one run's groups.
#[cfg_attr(not(test), expect(dead_code, reason = "the admin API (identity stack 15) reads it"))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    /// The run it is of; 0 before the first report, which has no groups.
    pub run: i64,
    pub groups: Vec<Group>,
}

impl Page {
    /// Where the next page starts: after this one's last group, `None` when it has none.
    #[cfg_attr(not(test), expect(dead_code, reason = "the admin API (identity stack 15) reads it"))]
    pub fn next(&self) -> Option<Cursor> {
        self.groups.last().map(|last| Cursor { run: self.run, kind: last.kind, group: last.id })
    }
}

/// A page's groups of the cursor's kind `?3` after group `?4`, at most `?5`: library `?1`'s run
/// `?2`, a group a deleted track has left with one member left out. With [`PAGE_LATER`] for the
/// kinds after it, each is one seek of `duplicate_groups_by_run`, where one row-value test,
/// `(kind, id) > (?, ?)`, seeks only to the kind and walks every group of it before the cursor.
#[cfg_attr(not(test), expect(dead_code, reason = "the admin API (identity stack 15) reads it"))]
pub(crate) const PAGE_REST: &str = "SELECT g.id, g.kind FROM duplicate_groups g \
     WHERE g.library_id = ?1 AND g.run = ?2 AND g.kind = ?3 AND g.id > ?4 \
     AND (SELECT count(*) FROM duplicate_members m \
          WHERE m.library_id = g.library_id AND m.group_id = g.id) >= 2 \
     ORDER BY g.id LIMIT ?5";

/// A page's groups of the kinds after `?3`, at most `?4`, as [`PAGE_REST`] reads them.
#[cfg_attr(not(test), expect(dead_code, reason = "the admin API (identity stack 15) reads it"))]
pub(crate) const PAGE_LATER: &str = "SELECT g.id, g.kind FROM duplicate_groups g \
     WHERE g.library_id = ?1 AND g.run = ?2 AND g.kind > ?3 \
     AND (SELECT count(*) FROM duplicate_members m \
          WHERE m.library_id = g.library_id AND m.group_id = g.id) >= 2 \
     ORDER BY g.kind, g.id LIMIT ?4";

/// Up to `limit` of library `library`'s groups, of `kind` or of every kind, by kind and then ID,
/// after `after`. Call it inside one read: the run it pages is the one the library names in that
/// snapshot, so a page never mixes two runs or shows one half written. `None` when `after` is of
/// a run that has since been replaced: the report changed between pages, and a reader starts
/// again. A group a deleted track has left with one member is left out.
#[cfg_attr(not(test), expect(dead_code, reason = "the admin API (identity stack 15) reads it"))]
pub fn groups(
    conn: &Connection,
    library: i64,
    kind: Option<Kind>,
    after: Option<Cursor>,
    limit: usize,
) -> Result<Option<Page>> {
    let run: i64 = conn
        .prepare_cached("SELECT duplicates_run FROM libraries WHERE id = ?1")?
        .query_row([library], |r| r.get(0))
        .optional()?
        .unwrap_or(0);
    if after.is_some_and(|after| after.run != run) {
        return Ok(None);
    }
    let group = |r: &rusqlite::Row| Ok((r.get(0)?, r.get(1)?));
    let mut found: Vec<(i64, Kind)> = Vec::new();
    match kind {
        None => {
            // No kind's word is '' and every ID is above 0, so no cursor starts before them all.
            let (kind, id) = after.map_or(("", 0), |after| (after.kind.as_str(), after.group));
            found.extend(
                conn.prepare_cached(PAGE_REST)?
                    .query_map(params![library, run, kind, id, limit], group)?
                    .collect::<Result<Vec<_>>>()?,
            );
            let left = limit - found.len();
            if left > 0 {
                found.extend(
                    conn.prepare_cached(PAGE_LATER)?
                        .query_map(params![library, run, kind, left], group)?
                        .collect::<Result<Vec<_>>>()?,
                );
            }
        }
        Some(kind) => {
            // A cursor of another kind starts the kind over.
            let id = after.filter(|after| after.kind == kind).map_or(0, |after| after.group);
            found.extend(
                conn.prepare_cached(PAGE_REST)?
                    .query_map(params![library, run, kind, id, limit], group)?
                    .collect::<Result<Vec<_>>>()?,
            );
        }
    }
    let mut members = conn.prepare_cached(
        "SELECT track_id FROM duplicate_members WHERE library_id = ?1 AND group_id = ?2 \
         ORDER BY track_id",
    )?;
    let groups = found
        .into_iter()
        .map(|(id, kind)| {
            let tracks =
                members.query_map(params![library, id], |r| r.get(0))?.collect::<Result<_>>()?;
            Ok(Group { id, kind, tracks })
        })
        .collect::<Result<_>>()?;
    Ok(Some(Page { run, groups }))
}

/// Recomputes library `library`'s report and swaps it in (`design/identity.md` §2).
///
/// It first deletes what an earlier recompute stopped partway left. Then it reads, each in a
/// snapshot of its own so no read stays open long: the library's `identity_changed_at` with the
/// tracks sharing an audio key; its albums, for the same tags and an album twice; and the
/// candidate blocks of a match key, a first-artist match key and an identifier, of at most
/// [`BLOCK_MAX`] present tracks. Their fingerprints it reads a chunk at a time and compares
/// outside any read. It writes the groups under a new run in transactions of at most 500 rows,
/// points the library at the run, and deletes the old run in chunks as well. `stopped` is asked
/// before each read and write: stopped before the swap, the previous report stands whole and
/// what this one wrote stays until the next recompute deletes it; stopped after, the old run's
/// rows wait for the same. An error leaves the same. Only present tracks are in any group, a
/// track is in at most one group of a kind, and nothing but the report's own tables and the
/// library's `duplicates_*` columns is written: no track, no feed entry, no stamp.
///
/// The report records the stamp the first read saw, never a time: any write the reads missed
/// committed after that snapshot began, and so left the stamp above it ([`Status::dirty`]).
/// Each later read is no older than the first. One recompute of a library runs at a time: the
/// caller's guard sees to it.
pub fn recompute(
    db: &Database,
    library: i64,
    stopped: &dyn Fn() -> bool,
) -> Result<Report, DbError> {
    let mut writes = Writes::default();
    let halted = |writes: Writes| writes.report(None, 0, [0; 4]);
    if !clear_other_runs(db, library, stopped, &mut writes)? || stopped() {
        return Ok(halted(writes));
    }
    // The stamp first, in the snapshot of the first read of data, so nothing the reads miss can
    // have committed before it.
    let first = db.read_blocking(move |conn| {
        let Some(status) = status(conn, library)? else { return Ok(None) };
        let computed_at = now_ms();
        Ok(Some((status, computed_at, same_audio(conn, library)?)))
    })?;
    let Some((status, computed_at, same_audio)) = first else { return Ok(halted(writes)) };
    let as_of = status.identity_changed_at;

    if stopped() {
        return Ok(halted(writes));
    }
    let (same_tags, album_twice) = db.read_blocking(move |conn| albums(conn, library))?;
    let mut blocks = Blocks::default();
    for pass in [BY_MATCH_KEY, BY_MATCH_KEY_FIRST, BY_IDENTIFIER] {
        if stopped() {
            return Ok(halted(writes));
        }
        let found = db.read_blocking(move |conn| candidate_blocks(conn, library, pass))?;
        blocks.extend(found);
    }
    let Some(same_recording) = compare(db, library, blocks, &same_audio, stopped)? else {
        return Ok(halted(writes));
    };
    let mut groups: Vec<(Kind, Vec<i64>)> = Vec::new();
    groups.extend(same_audio.into_iter().map(|tracks| (Kind::SameAudio, tracks)));
    groups.extend(same_recording.into_iter().map(|tracks| (Kind::SameRecording, tracks)));
    groups.extend(same_tags.into_iter().map(|tracks| (Kind::SameTags, tracks)));
    groups.extend(album_twice.into_iter().map(|tracks| (Kind::AlbumTwice, tracks)));
    let mut counts = [0; 4];
    for (kind, _) in &groups {
        counts[*kind as usize] += 1;
    }

    let run = status.run + 1;
    if !write_run(db, library, run, &groups, stopped, &mut writes)? || stopped() {
        return Ok(halted(writes));
    }
    let old = status.run;
    let swapped = writes.write(db, move |tx| {
        let changed = tx
            .prepare_cached(
                "UPDATE libraries SET duplicates_run = ?2, duplicates_computed_at = ?3, \
                 duplicates_as_of = ?4 WHERE id = ?1 AND duplicates_run = ?5",
            )?
            .execute(params![library, run, computed_at, as_of, old])?;
        Ok((changed, changed == 1))
    })?;
    if !swapped {
        return Ok(halted(writes));
    }
    clear_other_runs(db, library, stopped, &mut writes)?;
    Ok(writes.report(Some(run), as_of, counts))
}

/// The write transactions a recompute has taken, measured.
#[derive(Debug, Clone, Copy, Default)]
struct Writes {
    count: usize,
    most_rows: usize,
    longest: Duration,
}

impl Writes {
    /// Runs `f` in one write transaction; it returns the rows it wrote or deleted with its value.
    fn write<T, F>(&mut self, db: &Database, f: F) -> Result<T, DbError>
    where
        F: FnOnce(&rusqlite::Transaction) -> Result<(usize, T)> + Send + 'static,
        T: Send + 'static,
    {
        let started = Instant::now();
        let (rows, value) = db.write_blocking(f)?;
        let held = started.elapsed();
        self.count += 1;
        self.most_rows = self.most_rows.max(rows);
        self.longest = self.longest.max(held);
        Ok(value)
    }

    fn report(self, run: Option<i64>, as_of: i64, groups: [usize; 4]) -> Report {
        Report {
            run,
            as_of,
            groups,
            writes: self.count,
            most_rows: self.most_rows,
            longest_write: self.longest,
        }
    }
}

/// Deletes every group of library `library` of a run other than the one it names, members first,
/// at most 500 rows a transaction. Returns whether it finished, false when `stopped` was asked.
fn clear_other_runs(
    db: &Database,
    library: i64,
    stopped: &dyn Fn() -> bool,
    writes: &mut Writes,
) -> Result<bool, DbError> {
    loop {
        if stopped() {
            return Ok(false);
        }
        let deleted = writes.write(db, move |tx| {
            let current: i64 = tx
                .prepare_cached("SELECT duplicates_run FROM libraries WHERE id = ?1")?
                .query_row([library], |r| r.get(0))
                .optional()?
                .unwrap_or(0);
            // Older runs and newer ones as two ranges of the index, so neither walks the current
            // run's groups.
            let mut stale = Vec::new();
            for side in ["<", ">"] {
                stale.extend(
                    tx.prepare_cached(&format!(
                        "SELECT id FROM duplicate_groups WHERE library_id = ?1 AND run {side} ?2 \
                         ORDER BY run, kind, id LIMIT ?3"
                    ))?
                    .query_map(params![library, current, CHUNK], |r| r.get::<_, i64>(0))?
                    .collect::<Result<Vec<_>>>()?,
                );
            }
            let mut budget = CHUNK;
            for group in stale {
                let members = tx
                    .prepare_cached(
                        "DELETE FROM duplicate_members WHERE (library_id, group_id, track_id) IN \
                         (SELECT library_id, group_id, track_id FROM duplicate_members \
                          WHERE library_id = ?1 AND group_id = ?2 LIMIT ?3)",
                    )?
                    .execute(params![library, group, budget])?;
                budget -= members;
                if budget == 0 {
                    break;
                }
                budget -= tx
                    .prepare_cached(
                        "DELETE FROM duplicate_groups WHERE library_id = ?1 AND id = ?2",
                    )?
                    .execute(params![library, group])?;
                if budget == 0 {
                    break;
                }
            }
            let deleted = CHUNK - budget;
            Ok((deleted, deleted))
        })?;
        if deleted == 0 {
            return Ok(true);
        }
    }
}

/// One row a recompute writes.
enum Row {
    Group { id: i64, kind: Kind },
    Member { group: i64, track: i64 },
}

/// Writes `groups` under run `run` of library `library`, at most 500 rows a transaction; a group
/// larger than that spans several, which no reader sees until the run is swapped in. A track
/// deleted since it was read is left out. Returns whether it finished, false when `stopped` was
/// asked.
fn write_run(
    db: &Database,
    library: i64,
    run: i64,
    groups: &[(Kind, Vec<i64>)],
    stopped: &dyn Fn() -> bool,
    writes: &mut Writes,
) -> Result<bool, DbError> {
    let ids: Vec<i64> = groups.iter().map(|_| new_id()).collect::<Result<_>>()?;
    let mut rows = groups.iter().zip(ids).flat_map(|((kind, tracks), id)| {
        let members = tracks.iter().map(move |&track| Row::Member { group: id, track });
        std::iter::once(Row::Group { id, kind: *kind }).chain(members)
    });
    loop {
        let chunk: Vec<Row> = rows.by_ref().take(CHUNK).collect();
        if chunk.is_empty() {
            return Ok(true);
        }
        if stopped() {
            return Ok(false);
        }
        writes.write(db, move |tx| {
            let mut group = tx.prepare_cached(
                "INSERT INTO duplicate_groups (id, library_id, run, kind) VALUES (?1, ?2, ?3, ?4)",
            )?;
            let mut member = tx.prepare_cached(
                "INSERT INTO duplicate_members (library_id, group_id, track_id) \
                 SELECT ?1, ?2, id FROM tracks WHERE library_id = ?1 AND id = ?3",
            )?;
            for row in &chunk {
                match *row {
                    Row::Group { id, kind } => group.execute(params![id, library, run, kind])?,
                    Row::Member { group, track } => {
                        member.execute(params![library, group, track])?
                    }
                };
            }
            Ok((chunk.len(), ()))
        })?;
    }
}

/// Runs of 2 or more of `rows`' track IDs sharing a key, from rows ordered by key, each run at
/// most `max` long: a longer run is left out whole.
fn runs<K: PartialEq>(rows: impl Iterator<Item = Result<(K, i64)>>, max: usize) -> Result<Groups> {
    let mut out = Vec::new();
    let mut key: Option<K> = None;
    let mut run: Vec<i64> = Vec::new();
    let mut over = false;
    let mut close = |run: &mut Vec<i64>, over: bool| {
        if run.len() >= 2 && !over {
            out.push(std::mem::take(run));
        }
        run.clear();
    };
    for row in rows {
        let (next, track) = row?;
        if key.as_ref() != Some(&next) {
            close(&mut run, over);
            over = false;
            key = Some(next);
        }
        if run.len() < max {
            run.push(track);
        } else {
            over = true;
        }
    }
    close(&mut run, over);
    Ok(out)
}

/// Library `library`'s present tracks that share an audio key, a group to a key, each by ID.
fn same_audio(conn: &Connection, library: i64) -> Result<Groups> {
    let mut statement = conn.prepare_cached(
        "SELECT audio_key, id FROM tracks \
         WHERE library_id = ?1 AND audio_key IS NOT NULL AND missing_since IS NULL \
         ORDER BY audio_key, id",
    )?;
    let rows = statement.query_map([library], |r| Ok((r.get::<_, Vec<u8>>(0)?, r.get(1)?)))?;
    runs(rows, usize::MAX)
}

/// The candidate blocks by match key: present tracks whose full-credit key is equal.
const BY_MATCH_KEY: &str = "SELECT match_key, id FROM tracks \
     WHERE library_id = ?1 AND match_key IS NOT NULL AND missing_since IS NULL \
     ORDER BY match_key, id";

/// The candidate blocks by first-artist match key.
const BY_MATCH_KEY_FIRST: &str = "SELECT match_key_first, id FROM tracks \
     WHERE library_id = ?1 AND match_key_first IS NOT NULL AND missing_since IS NULL \
     ORDER BY match_key_first, id";

/// The candidate blocks by identifier: present tracks holding one scheme's same value. The
/// scheme and value are one key, as a scheme's name holds no space.
const BY_IDENTIFIER: &str = "SELECT i.scheme || ' ' || i.value, i.entity_id FROM identifiers i \
     JOIN tracks t ON t.library_id = i.library_id AND t.id = i.entity_id \
     WHERE i.library_id = ?1 AND i.entity_kind = 'track' AND t.missing_since IS NULL \
     ORDER BY i.scheme, i.value, i.entity_id";

/// The candidate blocks one of the queries above gives: runs of 2 to [`BLOCK_MAX`] tracks.
fn candidate_blocks(conn: &Connection, library: i64, sql: &str) -> Result<Groups> {
    let mut statement = conn.prepare_cached(sql)?;
    let rows = statement.query_map([library], |r| Ok((r.get::<_, String>(0)?, r.get(1)?)))?;
    runs(rows, BLOCK_MAX)
}

/// The candidate blocks of a recompute, each once: a block of one track's two match keys is
/// usually the same block twice.
#[derive(Default)]
struct Blocks {
    blocks: Groups,
    seen: HashSet<Vec<i64>>,
}

impl Blocks {
    fn extend(&mut self, found: Groups) {
        for mut block in found {
            block.sort_unstable();
            if self.seen.insert(block.clone()) {
                self.blocks.push(block);
            }
        }
    }
}

/// A track's fingerprint, with what the comparison needs of it.
struct Print {
    values: Vec<u32>,
    version: u32,
    duration_ms: u64,
}

impl Print {
    fn fingerprinted(&self) -> Fingerprinted<'_> {
        Fingerprinted {
            fingerprint: &self.values,
            analyzer_version: self.version,
            duration_ms: self.duration_ms,
        }
    }
}

/// The fingerprints of those of `tracks` that have one that can match anything
/// ([`comparable_fingerprint`], asked once a track), from one read.
fn prints(db: &Database, library: i64, tracks: Vec<i64>) -> Result<HashMap<i64, Print>, DbError> {
    db.read_blocking(move |conn| {
        let mut statement = conn.prepare_cached(
            "SELECT f.analyzer_version, f.fingerprint, t.duration_us FROM track_fingerprints f \
             JOIN tracks t ON t.library_id = f.library_id AND t.id = f.track_id \
             WHERE f.library_id = ?1 AND f.track_id = ?2",
        )?;
        let mut prints = HashMap::new();
        for track in tracks {
            let row = statement
                .query_row(params![library, track], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, Vec<u8>>(1)?, r.get::<_, i64>(2)?))
                })
                .optional()?;
            let Some((version, blob, duration_us)) = row else { continue };
            let (Ok(version), Ok(duration_ms)) =
                (u32::try_from(version), u64::try_from(duration_us / 1000))
            else {
                continue;
            };
            let values: Vec<u32> =
                blob.as_chunks::<4>().0.iter().map(|&bytes| u32::from_le_bytes(bytes)).collect();
            if comparable_fingerprint(&values) {
                prints.insert(track, Print { values, version, duration_ms });
            }
        }
        Ok(prints)
    })
}

/// Joined classes of tracks: a track's class is its audio, and two classes are joined when a
/// track of each is the same recording.
#[derive(Default)]
struct Joined {
    parent: HashMap<i64, i64>,
}

impl Joined {
    fn root(&mut self, class: i64) -> i64 {
        let mut at = class;
        while let Some(&up) = self.parent.get(&at) {
            if up == at {
                break;
            }
            // Halving the path keeps later lookups short.
            let grand = self.parent.get(&up).copied().unwrap_or(up);
            self.parent.insert(at, grand);
            at = grand;
        }
        at
    }

    fn join(&mut self, a: i64, b: i64) {
        let (a, b) = (self.root(a), self.root(b));
        self.parent.entry(a).or_insert(a);
        self.parent.entry(b).or_insert(b);
        if a != b {
            self.parent.insert(a.max(b), a.min(b));
        }
    }
}

/// The `sameRecording` groups of `blocks`: each pair of a block whose fingerprints are the same
/// recording joins their classes, a class being the tracks of one audio (a `sameAudio` group, or
/// a track alone), and each set of two or more classes so joined is one group, of every track of
/// its classes. So a track is in one group at most, and tracks of one audio alone make none,
/// since that is `sameAudio`'s to say. A pair whose classes are already joined, or that was
/// compared in another block, is not compared again. `None` when `stopped` was asked.
fn compare(
    db: &Database,
    library: i64,
    blocks: Blocks,
    same_audio: &[Vec<i64>],
    stopped: &dyn Fn() -> bool,
) -> Result<Option<Groups>, DbError> {
    let class_of: HashMap<i64, usize> = same_audio
        .iter()
        .enumerate()
        .flat_map(|(class, tracks)| tracks.iter().map(move |&track| (track, class)))
        .collect();
    // A class is named by its first track.
    let class = |track: i64| class_of.get(&track).map_or(track, |&class| same_audio[class][0]);
    let mut joined = Joined::default();
    let mut compared: HashSet<(i64, i64)> = HashSet::new();

    // Blocks of one class alone have nothing to compare.
    let blocks: Groups = blocks
        .blocks
        .into_iter()
        .filter(|block| block.iter().any(|&track| class(track) != class(block[0])))
        .collect();
    let mut start = 0;
    while start < blocks.len() {
        if stopped() {
            return Ok(None);
        }
        let mut tracks: HashSet<i64> = HashSet::new();
        let mut end = start;
        while end < blocks.len()
            && (end == start || tracks.len() + blocks[end].len() <= PRINTS_CHUNK)
        {
            tracks.extend(&blocks[end]);
            end += 1;
        }
        let prints = prints(db, library, tracks.into_iter().collect())?;
        for block in &blocks[start..end] {
            for (i, &a) in block.iter().enumerate() {
                let Some(print_a) = prints.get(&a) else { continue };
                for &b in &block[i + 1..] {
                    let Some(print_b) = prints.get(&b) else { continue };
                    let (class_a, class_b) = (class(a), class(b));
                    if joined.root(class_a) == joined.root(class_b) || !compared.insert((a, b)) {
                        continue;
                    }
                    if same_recording_of_comparable(
                        &print_a.fingerprinted(),
                        &print_b.fingerprinted(),
                    ) {
                        joined.join(class_a, class_b);
                    }
                }
            }
        }
        start = end;
    }

    let classes: Vec<i64> = joined.parent.keys().copied().collect();
    let mut sets: HashMap<i64, Vec<i64>> = HashMap::new();
    for class in classes {
        let root = joined.root(class);
        let tracks = sets.entry(root).or_default();
        match class_of.get(&class) {
            Some(&index) => tracks.extend(&same_audio[index]),
            None => tracks.push(class),
        }
    }
    let mut groups: Groups = sets
        .into_values()
        .map(|mut tracks| {
            tracks.sort_unstable();
            tracks
        })
        .collect();
    groups.sort_unstable();
    Ok(Some(groups))
}

/// A present track as the album pass reads it.
struct AlbumTrack {
    id: i64,
    title: String,
    track_number: Option<i64>,
    /// Its disc, an untagged one (0) counting as the first.
    disc: i64,
    /// Its root, and its folder with a disc folder's name taken off.
    place: (i64, String),
    /// Its artists' IDs, sorted, as one value.
    artists: Option<String>,
}

/// Library `library`'s `sameTags` and `albumTwice` groups, from one pass over its present tracks
/// an album at a time, in the album order of `tracks_by_album`, which needs no sort.
fn albums(conn: &Connection, library: i64) -> Result<(Groups, Groups)> {
    let mut statement = conn.prepare_cached(
        "SELECT t.album_id, t.album_title IS NOT NULL, t.id, t.title, t.track_number, \
         t.disc_number, t.root_id, t.path, \
         (SELECT group_concat(artist_id, ' ' ORDER BY artist_id) FROM track_artists \
          WHERE library_id = t.library_id AND track_id = t.id) \
         FROM tracks t WHERE t.library_id = ?1 AND t.missing_since IS NULL \
         ORDER BY t.album_sort_key, t.album_id",
    )?;
    let mut rows = statement.query([library])?;
    let (mut same_tags, mut album_twice) = (Vec::new(), Vec::new());
    let mut album: Option<(i64, bool)> = None;
    let mut tracks: Vec<AlbumTrack> = Vec::new();
    while let Some(row) = rows.next()? {
        let next: (i64, bool) = (row.get(0)?, row.get(1)?);
        if album.is_some_and(|(id, _)| id != next.0) {
            let titled = album.is_some_and(|(_, titled)| titled);
            one_album(&mut tracks, titled, &mut same_tags, &mut album_twice);
        }
        album = Some(next);
        let path: String = row.get(7)?;
        tracks.push(AlbumTrack {
            id: row.get(2)?,
            title: row.get(3)?,
            track_number: row.get(4)?,
            disc: row.get::<_, i64>(5)?.max(1),
            place: (row.get(6)?, album_folder(&path).to_owned()),
            artists: row.get(8)?,
        });
    }
    let titled = album.is_some_and(|(_, titled)| titled);
    one_album(&mut tracks, titled, &mut same_tags, &mut album_twice);
    Ok((same_tags, album_twice))
}

/// A track's title, disc, track number and artists, as `sameTags` compares them.
type Tags<'a> = (&'a str, i64, Option<i64>, Option<&'a str>);

/// The groups of one album's present tracks, which it then clears: those with the same title,
/// artists, disc and track number, an untagged disc counting as the first and a missing track
/// number equal to another missing one; and, for an album with a title, all of them when two of its places
/// hold one disc.
fn one_album(
    tracks: &mut Vec<AlbumTrack>,
    titled: bool,
    same_tags: &mut Groups,
    album_twice: &mut Groups,
) {
    if tracks.len() < 2 {
        tracks.clear();
        return;
    }
    let mut by_tags: HashMap<Tags, Vec<i64>> = HashMap::new();
    for track in tracks.iter() {
        let tags = (track.title.as_str(), track.disc, track.track_number, track.artists.as_deref());
        by_tags.entry(tags).or_default().push(track.id);
    }
    let mut found: Groups = by_tags.into_values().filter(|ids| ids.len() >= 2).collect();
    for ids in &mut found {
        ids.sort_unstable();
    }
    found.sort_unstable();
    same_tags.extend(found);

    if titled {
        let mut places: HashMap<i64, HashSet<&(i64, String)>> = HashMap::new();
        for track in tracks.iter() {
            places.entry(track.disc).or_default().insert(&track.place);
        }
        if places.values().any(|places| places.len() >= 2) {
            let mut ids: Vec<i64> = tracks.iter().map(|track| track.id).collect();
            ids.sort_unstable();
            album_twice.push(ids);
        }
    }
    tracks.clear();
}

/// The folder a track at `path` (relative to its root, `/`-separated) counts as being in for its
/// album: its own, or, when that is named as a disc ([`is_disc_folder`]), the one above it.
fn album_folder(path: &str) -> &str {
    let folder = path.rsplit_once('/').map_or("", |(folder, _)| folder);
    let (parent, name) = folder.rsplit_once('/').unwrap_or(("", folder));
    if is_disc_folder(name) { parent } else { folder }
}

/// Whether a folder's name names a disc of an album: `CD`, `Disc` or `Disk` in any case, then
/// optionally a space, `_`, `-` or `.`, then a number, then nothing or anything after a character
/// that is not a letter or digit: `CD1`, `cd 2`, `Disc 02`, `Disk-3`, `Disc 1 - Live`, but not
/// `Discography`, `CDs` or `CD1A`.
fn is_disc_folder(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let Some(rest) = ["disc", "disk", "cd"].iter().find_map(|word| lower.strip_prefix(word)) else {
        return false;
    };
    let rest = rest.strip_prefix([' ', '_', '-', '.']).unwrap_or(rest);
    let digits = rest.len() - rest.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    digits > 0 && !rest[digits..].starts_with(|c: char| c.is_alphanumeric())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disc_folders_are_named_as_discs() {
        for name in [
            "CD1",
            "cd 2",
            "Disc 02",
            "Disk-3",
            "disc_4",
            "CD.5",
            "Disc 1 - Live",
            "DISC 2 (Bonus)",
        ] {
            assert!(is_disc_folder(name), "{name}");
        }
        for name in
            ["Discography", "CDs", "CD1A", "Disc", "Disc One", "Abbey Road", "", "CD 1x", "Disco 2"]
        {
            assert!(!is_disc_folder(name), "{name}");
        }
    }

    #[test]
    fn a_disc_folder_counts_as_the_folder_above() {
        assert_eq!(album_folder("Beatles/Abbey Road/CD1/01.flac"), "Beatles/Abbey Road");
        assert_eq!(album_folder("Beatles/Abbey Road/Disc 2/01.flac"), "Beatles/Abbey Road");
        assert_eq!(album_folder("Beatles/Abbey Road/01.flac"), "Beatles/Abbey Road");
        assert_eq!(album_folder("CD1/01.flac"), "");
        assert_eq!(album_folder("01.flac"), "");
    }

    #[test]
    fn a_run_over_the_most_is_left_out_whole() {
        let rows = |keys: &[(u8, i64)]| keys.iter().map(|&(k, t)| Ok((k, t))).collect::<Vec<_>>();
        let found = runs(
            rows(&[(1, 1), (1, 2), (2, 3), (3, 4), (3, 5), (3, 6), (4, 7), (4, 8)]).into_iter(),
            2,
        );
        assert_eq!(found.unwrap(), [vec![1, 2], vec![7, 8]]);
        let found = runs(rows(&[(3, 4), (3, 5), (3, 6)]).into_iter(), 3);
        assert_eq!(found.unwrap(), [vec![4, 5, 6]]);
    }
}
