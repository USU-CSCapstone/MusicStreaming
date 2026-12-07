//! A library's downloads on the device ([`jewelcase_catalog::downloads`]): its sidecar database,
//! attached to the library's connection as `dl`, holding the user's pins and each track's
//! download. The sidecar outlives the catalog file, so a connection attaches it after every open
//! and every swap. None of these writes the catalog file, so none lets go of the counted totals.

use jewelcase_catalog::downloads::{self, ExtrasItem, Kind, Migrated, Touched, Undecodable};
use jewelcase_catalog::query::number;
use rusqlite::ErrorCode;
use wasm_bindgen::prelude::*;

use super::{Catalog, JOURNAL_LIMIT};

/// The sidecar's schema name, as the pragmas take it.
const DL: Option<&str> = Some("dl");

/// What attaching a sidecar answered.
#[wasm_bindgen]
pub enum Attached {
    /// Attached, at the version this build knows.
    Ok = "ok",
    /// Written by a newer build: left detached and untouched.
    Newer = "newer",
    /// SQLite found the file malformed or not a database: left detached, for the caller to replace.
    Damaged = "damaged",
    /// It would not attach or migrate for another reason: left detached and untouched.
    Failed = "failed",
}

/// Whether `error` says a database file is damaged (`SQLITE_CORRUPT`, `SQLITE_NOTADB`).
fn malformed(error: &rusqlite::Error) -> bool {
    matches!(error.sqlite_error_code(), Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase))
}

/// The kind of pin `name` spells, or an error.
fn pin_kind(name: &str) -> Result<Kind, JsError> {
    Kind::named(name).ok_or_else(|| JsError::new(&format!("{name} is not a kind of pin")))
}

impl Catalog {
    /// Whether a sidecar is attached as `dl`.
    fn downloads_attached(&self) -> rusqlite::Result<bool> {
        self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM pragma_database_list WHERE name = 'dl')",
            [],
            |row| row.get(0),
        )
    }

    /// Sets the sidecar just attached up as `tune` sets `main` (its journal settings and
    /// `synchronous` are not inherited), and creates or checks its schema.
    fn ready_downloads(&self) -> rusqlite::Result<Migrated> {
        self.conn.pragma_update(DL, "journal_mode", "PERSIST")?;
        self.conn.pragma_update(DL, "journal_size_limit", JOURNAL_LIMIT)?;
        self.conn.pragma_update(DL, "synchronous", "FULL")?;
        downloads::migrate(&self.conn)
    }

    /// Detaches a sidecar whose statements fail as malformed, and answers whether the damage was
    /// its own. SQLite loads every attached schema, `main`'s first, before any statement, so a
    /// malformed schema in either file fails every statement, a `DETACH` too: the sidecar is
    /// detached with schema errors ignored, and the damage was the sidecar's if `main` alone
    /// loads afterwards.
    fn detach_damaged(&self) -> bool {
        let detached = self.conn.execute_batch("PRAGMA writable_schema = ON; DETACH DATABASE dl");
        // Schema errors count again, and `main`'s schema is read again from its file.
        let reset = self.conn.execute_batch("PRAGMA writable_schema = RESET");
        detached.is_ok()
            && reset.is_ok()
            && self.conn.execute_batch("SELECT 1 FROM main.sqlite_schema LIMIT 1").is_ok()
    }
}

/// The lyrics and waveform bodies a track holds, sealed as they were stored.
#[wasm_bindgen(getter_with_clone)]
pub struct HeldExtras {
    /// The sealed lyrics body, empty where the server had none.
    pub lyrics: Vec<u8>,
    /// The sealed waveform body, empty where the server had none.
    pub waveform: Vec<u8>,
}

/// A page of held lyrics bodies: the tracks, the length of each body, and the bodies one after
/// another.
#[wasm_bindgen(getter_with_clone)]
pub struct LyricsPage {
    /// The tracks, as decimal IDs.
    pub tracks: Vec<String>,
    /// The length of each body, in bytes.
    pub lengths: Vec<u32>,
    /// The bodies, one after another.
    pub bodies: Vec<u8>,
}

impl From<Vec<(i64, Vec<u8>)>> for LyricsPage {
    /// The page of `rows`, each a track and its body, in their order.
    fn from(rows: Vec<(i64, Vec<u8>)>) -> Self {
        LyricsPage {
            tracks: rows.iter().map(|(track, _)| track.to_string()).collect(),
            lengths: rows.iter().map(|(_, body)| body.len() as u32).collect(),
            bodies: rows.into_iter().flat_map(|(_, body)| body).collect(),
        }
    }
}

/// A bounded read of the art keys: those found, and the last key read, for the next read to go on
/// after, or nothing once it reached the end.
#[wasm_bindgen(getter_with_clone)]
pub struct ArtPage {
    /// The keys found.
    pub keys: Vec<String>,
    /// The last key read, or nothing once the read reached the end.
    pub next: Option<String>,
}

impl From<downloads::ArtPage> for ArtPage {
    fn from(page: downloads::ArtPage) -> Self {
        ArtPage { keys: page.keys, next: page.next }
    }
}

#[wasm_bindgen]
impl Catalog {
    /// Attaches the library's sidecar, the pool file `name` (created if there is none), as `dl`.
    /// A sidecar a newer build wrote is detached again and left as it is; one SQLite finds
    /// malformed or not a database answers `damaged`, and any other that will not attach or
    /// migrate `failed`, both leaving the connection detached and answering as before. Free or
    /// detach any other connection holding `name` first: within one worker the pool's lock does
    /// not stop two.
    #[wasm_bindgen(js_name = attachDownloads)]
    pub fn attach_downloads(&self, name: &str) -> Attached {
        // A failed `ATTACH` leaves nothing attached.
        match self.conn.execute("ATTACH DATABASE ?1 AS dl", [name]) {
            Err(error) if malformed(&error) => return Attached::Damaged,
            Err(_) => return Attached::Failed,
            Ok(_) => {}
        }
        let attached = match self.ready_downloads() {
            Ok(Migrated::Ready) => return Attached::Ok,
            Ok(Migrated::Newer) => Attached::Newer,
            Err(error) if malformed(&error) => {
                return if self.detach_damaged() { Attached::Damaged } else { Attached::Failed };
            }
            Err(_) => Attached::Failed,
        };
        match self.conn.execute_batch("DETACH DATABASE dl") {
            Ok(()) => attached,
            Err(_) => Attached::Failed,
        }
    }

    /// Whether the attached sidecar is damaged: its quick check finds a fault, or fails as
    /// malformed with the damage the sidecar's own, which leaves it detached. False when none is
    /// attached.
    #[wasm_bindgen(js_name = downloadsDamaged)]
    pub fn downloads_damaged(&self) -> bool {
        match self.conn.query_row("PRAGMA dl.quick_check(1)", [], |row| row.get::<_, String>(0)) {
            Ok(result) => result != "ok",
            Err(error) if malformed(&error) => self.detach_damaged(),
            Err(_) => false,
        }
    }

    /// Detaches the sidecar, if one is attached, so its file can be deleted.
    #[wasm_bindgen(js_name = detachDownloads)]
    pub fn detach_downloads(&self) -> Result<(), JsError> {
        if self.downloads_attached()? {
            self.conn.execute_batch("DETACH DATABASE dl")?;
        }
        Ok(())
    }

    /// Pins the entity `id` (a decimal ID) of `kind` (`track`, `album`, `artist`, `playlist` or
    /// `library`) at `now`, milliseconds since the epoch, as [`downloads::pin`] does.
    pub fn pin(&self, kind: &str, id: &str, now: f64) -> Result<(), JsError> {
        Ok(downloads::pin(&self.conn, pin_kind(kind)?, number(id, "id")?, now as i64)?)
    }

    /// Removes the pin on the entity `id` of `kind`, as [`downloads::unpin`] does.
    pub fn unpin(&self, kind: &str, id: &str) -> Result<(), JsError> {
        Ok(downloads::unpin(&self.conn, pin_kind(kind)?, number(id, "id")?)?)
    }

    /// Recomputes the tracks of `library` from the track ID `from` up to `limit` of them, as
    /// [`downloads::sweep`] does, stamping a track it un-wants `unwanted_at` (milliseconds since
    /// the epoch, or 0 after an unpin), and answers where the next slice starts, or nothing after
    /// the last.
    pub fn sweep(
        &self,
        library: &str,
        from: i64,
        limit: u32,
        unwanted_at: f64,
    ) -> Result<Option<i64>, JsError> {
        let library = number(library, "library")?;
        Ok(downloads::sweep(&self.conn, library, from, limit, unwanted_at as i64)?)
    }

    /// Whether the sidecar holds no pin, no download and no art.
    pub fn idle(&self) -> Result<bool, JsError> {
        Ok(downloads::idle(&self.conn)?)
    }

    /// Recomputes, as [`downloads::reconcile`] does, what at most `limit` (at least 1) of the IDs
    /// the last `commit` touched reach, and answers whether none is left for another call. Each ID
    /// counts as one, an album's or an artist's too. A track it un-wants is stamped `now`,
    /// milliseconds since the epoch.
    pub fn reconcile(&self, limit: u32, now: f64) -> Result<bool, JsError> {
        let (part, done) = {
            let mut held = self.touched.borrow_mut();
            let mut left = limit.max(1) as usize;
            let mut take = |ids: &mut Vec<i64>| {
                let taken = ids.split_off(ids.len().saturating_sub(left));
                left -= taken.len();
                taken
            };
            let part = Touched {
                tracks: take(&mut held.tracks),
                albums: take(&mut held.albums),
                artists: take(&mut held.artists),
            };
            (part, held.tracks.is_empty() && held.albums.is_empty() && held.artists.is_empty())
        };
        downloads::reconcile(&self.conn, &part, now as i64)?;
        Ok(done)
    }

    /// Recomputes `tracks` (decimal IDs, a few hundred at most), those a write of the device's own
    /// names, as [`downloads::reconcile`] does, a track it un-wants stamped 0 as an account-side
    /// change (D51).
    #[wasm_bindgen(js_name = reconcileTracks)]
    pub fn reconcile_tracks(&self, tracks: Vec<String>) -> Result<(), JsError> {
        let tracks =
            tracks.iter().map(|track| number(track, "track")).collect::<Result<Vec<_>, _>>()?;
        Ok(downloads::reconcile(&self.conn, &Touched { tracks, ..Touched::default() }, 0)?)
    }

    /// Marks, before a change to the playlists or the hidden tracks, the tracks it may change the
    /// wants of, as [`downloads::scope_mark`] does.
    #[wasm_bindgen(js_name = scopeMark)]
    pub fn scope_mark(&self) -> Result<(), JsError> {
        Ok(downloads::scope_mark(&self.conn)?)
    }

    /// Recomputes at most `limit` of the tracks the change since `scopeMark` moved into or out of
    /// the marked sets, as [`downloads::scope_reconcile`] does, and answers how many remain.
    #[wasm_bindgen(js_name = scopeReconcile)]
    pub fn scope_reconcile(&self, limit: u32) -> Result<u32, JsError> {
        let remaining = downloads::scope_reconcile(&self.conn, limit)?;
        Ok(u32::try_from(remaining).unwrap_or(u32::MAX))
    }

    /// Keeps the pins on their entities as [`downloads::follow_pins`] does, marking one gone only
    /// when `settled`, a track a re-pointed pin un-wants stamped `now`, and answers JSON text of
    /// those marked gone now: `[{"kind", "id"}]`.
    #[wasm_bindgen(js_name = followPins)]
    pub fn follow_pins(&self, settled: bool, now: f64) -> Result<String, JsError> {
        let gone: Vec<_> = downloads::follow_pins(&self.conn, settled, now as i64)?
            .into_iter()
            .map(|(kind, id)| serde_json::json!({ "kind": kind.name(), "id": id.to_string() }))
            .collect();
        Ok(serde_json::to_string(&gone)?)
    }

    /// The downloads in numbers, as [`downloads::summary`] reads them, as JSON text.
    pub fn summary(&self) -> Result<String, JsError> {
        Ok(serde_json::to_string(&downloads::summary(&self.conn)?)?)
    }

    /// The download state of each of `ids` (decimal IDs, a few hundred at most) of `kind`, as
    /// [`downloads::status`] reads it, as JSON text: `[{"id", "pinned", "total", "wanted", "done",
    /// "active", "unplayable"}]`, one per ID in the order asked, each ID a decimal string.
    pub fn status(&self, kind: &str, ids: Vec<String>) -> Result<String, JsError> {
        let ids = ids.iter().map(|id| number(id, "id")).collect::<Result<Vec<_>, _>>()?;
        let found: Vec<_> = downloads::status(&self.conn, pin_kind(kind)?, &ids)?
            .into_iter()
            .map(|status| {
                serde_json::json!({
                    "id": status.id.to_string(),
                    "pinned": status.pinned,
                    "total": status.total,
                    "wanted": status.wanted,
                    "done": status.done,
                    "active": status.active,
                    "unplayable": status.unplayable,
                })
            })
            .collect();
        Ok(serde_json::to_string(&found)?)
    }

    /// What the device holds for each pin, as [`downloads::usage`] reads it, as JSON text:
    /// `[{"kind", "id", "tracks", "bytes", "gone"}]`, each ID a decimal string.
    pub fn usage(&self) -> Result<String, JsError> {
        let found: Vec<_> = downloads::usage(&self.conn)?
            .into_iter()
            .map(|usage| {
                serde_json::json!({
                    "kind": usage.kind.name(),
                    "id": usage.id.to_string(),
                    "tracks": usage.tracks,
                    "bytes": usage.bytes,
                    "gone": usage.gone,
                })
            })
            .collect();
        Ok(serde_json::to_string(&found)?)
    }

    /// The ETag of the file the track's row holds whole, as [`downloads::held`] reads it, or
    /// nothing if the row is not `done`.
    pub fn held(&self, track: &str) -> Result<Option<String>, JsError> {
        Ok(downloads::held(&self.conn, number(track, "track")?)?)
    }

    /// Queues the track's row again if it is still `done` with `etag`, as [`downloads::repair`]
    /// does, and answers whether it did.
    pub fn repair(&self, track: &str, etag: &str) -> Result<bool, JsError> {
        Ok(downloads::repair(&self.conn, number(track, "track")?, etag)?)
    }

    /// Records that the file of `etag` held for the track would not decode, as
    /// [`downloads::undecodable`] does, and answers `repaired` (queued again), `unplayable` or
    /// `stale` (the row is no longer `done` with that ETag, and is untouched).
    pub fn undecodable(&self, track: &str, etag: &str) -> Result<String, JsError> {
        let answer = match downloads::undecodable(&self.conn, number(track, "track")?, etag)? {
            Undecodable::Repair => "repaired",
            Undecodable::Unplayable => "unplayable",
            Undecodable::Stale => "stale",
        };
        Ok(answer.to_owned())
    }

    /// The tracks of up to `n` wanted rows due at `now` (milliseconds since the epoch), soonest
    /// first, as [`downloads::next`] reads them.
    pub fn next(&self, now: f64, n: u32) -> Result<Vec<String>, JsError> {
        let tracks = downloads::next(&self.conn, now as i64, n)?;
        Ok(tracks.into_iter().map(|track| track.to_string()).collect())
    }

    /// When the first row `next` leaves for later becomes due, in milliseconds since the epoch, as
    /// [`downloads::next_due`] reads it, or nothing with no row to fetch.
    #[wasm_bindgen(js_name = nextDue)]
    pub fn next_due(&self) -> Result<Option<f64>, JsError> {
        Ok(downloads::next_due(&self.conn)?.map(|at| at as f64))
    }

    /// Marks the track's row as being fetched, as [`downloads::begin`] does.
    pub fn begin(&self, track: &str) -> Result<(), JsError> {
        Ok(downloads::begin(&self.conn, number(track, "track")?)?)
    }

    /// What a fetch of the track's file goes on from, as [`downloads::recorded`] reads it, as JSON
    /// text: `{"etag", "total", "audioRev", "fileSize"}`, or `null` where the row or the track is
    /// gone.
    pub fn recorded(&self, track: &str) -> Result<String, JsError> {
        Ok(serde_json::to_string(&downloads::recorded(&self.conn, number(track, "track")?)?)?)
    }

    /// Records the ETag and length of the file the track's fetch started from byte 0, as
    /// [`downloads::began`] does.
    pub fn began(&self, track: &str, etag: &str, total: f64) -> Result<(), JsError> {
        Ok(downloads::began(&self.conn, number(track, "track")?, etag, total as i64)?)
    }

    /// Marks the track's row `done` with its whole file, as [`downloads::complete`] does.
    pub fn complete(
        &self,
        track: &str,
        size: f64,
        etag: &str,
        audio_rev: f64,
    ) -> Result<(), JsError> {
        let track = number(track, "track")?;
        Ok(downloads::complete(&self.conn, track, size as i64, etag, audio_rev as i64)?)
    }

    /// Marks the track's row `failed` with `error` at `now`, milliseconds since the epoch, as
    /// [`downloads::fail`] does.
    pub fn fail(&self, track: &str, error: &str, now: f64) -> Result<(), JsError> {
        Ok(downloads::fail(&self.conn, number(track, "track")?, error, now as i64)?)
    }

    /// Queues again the rows left `downloading`, as [`downloads::requeue_on_start`] does.
    #[wasm_bindgen(js_name = requeueOnStart)]
    pub fn requeue_on_start(&self) -> Result<(), JsError> {
        Ok(downloads::requeue_on_start(&self.conn)?)
    }

    /// The check value of the key the library's files were written under, if one was set.
    #[wasm_bindgen(js_name = keyCheck)]
    pub fn key_check(&self) -> Result<Option<Vec<u8>>, JsError> {
        Ok(downloads::key_check(&self.conn)?)
    }

    /// Sets the check value of the key the library's files are written under.
    #[wasm_bindgen(js_name = setKeyCheck)]
    pub fn set_key_check(&self, value: &[u8]) -> Result<(), JsError> {
        Ok(downloads::set_key_check(&self.conn, value)?)
    }

    /// Whether the attached sidecar is marked just created, as [`downloads::just_created`] reads.
    #[wasm_bindgen(js_name = justCreated)]
    pub fn just_created(&self) -> Result<bool, JsError> {
        Ok(downloads::just_created(&self.conn)?)
    }

    /// Marks the attached sidecar just created, or with `created` false lifts the mark.
    #[wasm_bindgen(js_name = setJustCreated)]
    pub fn set_just_created(&self, created: bool) -> Result<(), JsError> {
        Ok(downloads::set_just_created(&self.conn, created)?)
    }

    /// The tracks of up to `n` rows no longer wanted whose files are to be deleted, as
    /// [`downloads::unwanted`] reads them: those un-wanted at or before `before` and those stamped
    /// later than `now`, both milliseconds since the epoch.
    pub fn unwanted(&self, n: u32, before: f64, now: f64) -> Result<Vec<String>, JsError> {
        let tracks = downloads::unwanted(&self.conn, n, before as i64, now as i64)?;
        Ok(tracks.into_iter().map(|track| track.to_string()).collect())
    }

    /// Removes the rows of `tracks` (decimal IDs) and their lyrics and waveforms in one
    /// transaction, as [`downloads::forget`] does.
    pub fn forget(&self, tracks: Vec<String>) -> Result<(), JsError> {
        let tracks =
            tracks.iter().map(|track| number(track, "track")).collect::<Result<Vec<_>, _>>()?;
        Ok(downloads::forget(&self.conn, &tracks)?)
    }

    /// Up to `n` of the rows held whole whose track is after `after` (a decimal ID), by track, as
    /// [`downloads::done_after`] reads them, as JSON text: `[{"track", "etag"}]`.
    #[wasm_bindgen(js_name = doneAfter)]
    pub fn done_after(&self, after: &str, n: u32) -> Result<String, JsError> {
        let rows: Vec<_> = downloads::done_after(&self.conn, number(after, "after")?, n)?
            .into_iter()
            .map(|row| {
                let track = row.track.to_string();
                serde_json::json!({ "track": track, "etag": row.etag })
            })
            .collect();
        Ok(serde_json::to_string(&rows)?)
    }

    /// Those of `tracks` (decimal IDs) that have no row, as [`downloads::untracked`] finds them.
    pub fn untracked(&self, tracks: Vec<String>) -> Result<Vec<String>, JsError> {
        let ids =
            tracks.iter().map(|track| number(track, "track")).collect::<Result<Vec<_>, _>>()?;
        let found = downloads::untracked(&self.conn, &ids)?;
        Ok(found.into_iter().map(|track| track.to_string()).collect())
    }

    /// Queues at most `limit` of the library's downloads again after a re-key, as
    /// [`downloads::requeue_all`] does, and answers how many are still to do.
    #[wasm_bindgen(js_name = requeueAll)]
    pub fn requeue_all(&self, limit: u32) -> Result<u32, JsError> {
        Ok(downloads::requeue_all(&self.conn, limit)?)
    }

    /// The tracks of up to `n` wanted rows whose lyrics and waveform are to be fetched, as
    /// [`downloads::needs_extras`] names them.
    #[wasm_bindgen(js_name = needsExtras)]
    pub fn needs_extras(&self, n: u32) -> Result<Vec<String>, JsError> {
        let tracks = downloads::needs_extras(&self.conn, n)?;
        Ok(tracks.into_iter().map(|track| track.to_string()).collect())
    }

    /// Stores the sealed bodies of a request's tracks in one transaction, as [`downloads::put_extras`]
    /// does: `revs[i]` is track `i`'s revision, NaN for the catalog's own, and `bodies` holds each
    /// track's lyrics body, of `lyric_lengths[i]` bytes, then its waveform body, of
    /// `waveform_lengths[i]`.
    #[wasm_bindgen(js_name = putExtras)]
    pub fn put_extras(
        &self,
        tracks: Vec<String>,
        revs: Vec<f64>,
        lyric_lengths: Vec<u32>,
        waveform_lengths: Vec<u32>,
        bodies: &[u8],
    ) -> Result<(), JsError> {
        if [revs.len(), lyric_lengths.len(), waveform_lengths.len()] != [tracks.len(); 3] {
            return Err(JsError::new("the extras lists differ in length"));
        }
        let mut rest = bodies;
        let mut take = |length: u32| {
            let (body, tail) = rest.split_at_checked(length as usize)?;
            rest = tail;
            Some(body.to_vec())
        };
        let mut items = Vec::with_capacity(tracks.len());
        for (i, track) in tracks.iter().enumerate() {
            let short = || JsError::new("the extras bodies are shorter than their lengths");
            items.push(ExtrasItem {
                track: number(track, "track")?,
                rev: (!revs[i].is_nan()).then_some(revs[i] as i64),
                lyrics: take(lyric_lengths[i]).ok_or_else(short)?,
                waveform: take(waveform_lengths[i]).ok_or_else(short)?,
            });
        }
        Ok(downloads::put_extras(&self.conn, &items)?)
    }

    /// Marks wanted the artwork of the track (a decimal ID), if given, whose file is complete and
    /// of the pinned playlists, as [`downloads::want_art`] does, and answers the keys this made
    /// wanted that are not held.
    #[wasm_bindgen(js_name = wantArt)]
    pub fn want_art(&self, track: Option<String>) -> Result<Vec<String>, JsError> {
        let track = track.map(|track| number(&track, "track")).transpose()?;
        Ok(downloads::want_art(&self.conn, track)?)
    }

    /// Adds to the art recompute's set what the rows from the track ID `from` up to `limit` of them
    /// reach, as [`downloads::gather_art`] does, `from` 0 beginning it anew, and answers where the
    /// next slice starts, or nothing after the last.
    #[wasm_bindgen(js_name = gatherArt)]
    pub fn gather_art(&self, from: i64, limit: u32) -> Result<Option<i64>, JsError> {
        Ok(downloads::gather_art(&self.conn, from, limit)?)
    }

    /// Un-wants, of the next `limit` art keys after `after`, those the art recompute's set leaves
    /// out, as [`downloads::settle_art`] does, and answers the last key read, or nothing after the
    /// last slice.
    #[wasm_bindgen(js_name = settleArt)]
    pub fn settle_art(&self, after: &str, limit: u32) -> Result<Option<String>, JsError> {
        Ok(downloads::settle_art(&self.conn, after, limit)?)
    }

    /// Up to `n` keys of art wanted and not held after the key `after`, read from at most `scan`
    /// rows, as [`downloads::art_due`] reads them.
    #[wasm_bindgen(js_name = artDue)]
    pub fn art_due(&self, after: &str, n: u32, scan: u32) -> Result<ArtPage, JsError> {
        Ok(downloads::art_due(&self.conn, after, n, scan)?.into())
    }

    /// Marks the art of `key` held with its files' `bytes`, if still wanted, as
    /// [`downloads::art_done`] does, and answers whether it did.
    #[wasm_bindgen(js_name = artDone)]
    pub fn art_done(&self, key: &str, bytes: f64) -> Result<bool, JsError> {
        Ok(downloads::art_done(&self.conn, key, bytes as i64)?)
    }

    /// Up to `n` keys of art no longer wanted after the key `after`, read from at most `scan` rows,
    /// as [`downloads::art_unwanted`] reads them.
    #[wasm_bindgen(js_name = artUnwanted)]
    pub fn art_unwanted(&self, after: &str, n: u32, scan: u32) -> Result<ArtPage, JsError> {
        Ok(downloads::art_unwanted(&self.conn, after, n, scan)?.into())
    }

    /// Records that the files of `keys` are gone, in one transaction, as
    /// [`downloads::forget_art`] does.
    #[wasm_bindgen(js_name = forgetArt)]
    pub fn forget_art(&self, keys: Vec<String>) -> Result<(), JsError> {
        Ok(downloads::forget_art(&self.conn, &keys)?)
    }

    /// The bodies held for the track, as [`downloads::extras`] reads them, or nothing.
    pub fn extras(&self, track: &str) -> Result<Option<HeldExtras>, JsError> {
        Ok(downloads::extras(&self.conn, number(track, "track")?)?
            .map(|(lyrics, waveform)| HeldExtras { lyrics, waveform }))
    }

    /// Up to `n` held lyrics bodies of the tracks after `after` (a decimal ID), as
    /// [`downloads::lyrics`] pages them.
    pub fn lyrics(&self, after: &str, n: u32) -> Result<LyricsPage, JsError> {
        let rows = downloads::lyrics(&self.conn, number(after, "after")?, n)?;
        Ok(LyricsPage::from(rows))
    }

    /// The held lyrics bodies of the tracks `ids` names (decimal IDs), as
    /// [`downloads::lyrics_by_ids`] reads them: a track with none, or an empty one, is left out.
    #[wasm_bindgen(js_name = lyricsByIds)]
    pub fn lyrics_by_ids(&self, ids: Vec<String>) -> Result<LyricsPage, JsError> {
        let ids = ids.iter().map(|id| number(id, "track")).collect::<Result<Vec<_>, _>>()?;
        Ok(LyricsPage::from(downloads::lyrics_by_ids(&self.conn, &ids)?))
    }
}
