//! The batch a scan fills, and the checkpoint before each directory, file and missing mark where
//! the batch is flushed and the scan stops if asked (`design/scanning.md` §7, §9).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Instant;

use super::{Cursor, Scan, ScanContext, ScanProgress, ScanState};
use crate::clock::now_ms;
use crate::store::{Batch, StoreError};
use crate::track::TrackId;

/// Why a scan leaves its walk early.
pub(super) enum Halt {
    /// The queue asked it to stop for a shutdown. `checkpoint` does not flush the
    /// batch in hand; the caller does.
    Stop,
    /// The store failed, and the scan has ended at its last persisted cursor.
    Ended,
    /// The scope's root stopped answering. The caller flushes the batch in hand and leaves the
    /// rest of the scope for a retry.
    Unanswered,
}

/// The cursor and progress the store holds for a scan.
type Persisted = (Option<Cursor>, ScanProgress);

/// The batch a scan fills, when it was last flushed, the cursor and progress the store holds,
/// where the scan ends if a batch fails or it panics, the tracks the scan has moved, and those its
/// flushed batches marked missing.
pub(super) struct Writer {
    pub batch: Batch,
    /// The tracks this scan has bound to a file at a new path, flushed or not, each with that
    /// file's path, so no other file takes one again while the store may still show it at its old
    /// path, and that old path neither binds it nor marks it missing ([`Writer::moved_away`];
    /// `design/identity.md` §1, "What the scan remembers"). It grows with the scan's moves, not
    /// with the library. In memory only: a scan resumed reads the store afresh, which holds every
    /// flushed move.
    pub moved: HashMap<TrackId, PathBuf>,
    /// The tracks this scan's flushed batches marked missing that were not already, counted in
    /// its missing count, until a file binds one at a new path ([`Writer::unmark`]). It grows with
    /// the scan's marks, not with the library. In memory only, as `moved` is: a scan resumed
    /// counts a track it marked before it stopped, and binds after, as missing still
    /// (`design/scanning.md` §13).
    marked: HashSet<TrackId>,
    last_flush: Instant,
    persisted: Persisted,
}

impl Writer {
    /// A writer for `scan`, whose cursor and progress the store already holds.
    pub fn new(scan: &Scan) -> Writer {
        Writer {
            batch: Batch::default(),
            moved: HashMap::new(),
            marked: HashSet::new(),
            last_flush: Instant::now(),
            persisted: (scan.cursor.clone(), scan.progress.clone()),
        }
    }

    /// Called before each directory, file and missing mark. Flushes the batch once it holds
    /// `batch_size` outcomes or has waited `batch_interval`, and then stops the scan if
    /// the queue has asked. Short of those it costs a few atomic loads and a clock read.
    pub fn checkpoint(&mut self, ctx: &ScanContext<'_>, scan: &mut Scan) -> Result<(), Halt> {
        if self.batch.size() >= ctx.options.batch_size
            || self.last_flush.elapsed() >= ctx.options.batch_interval
        {
            self.flush(ctx, scan)?;
        }
        if ctx.stopping() { Err(Halt::Stop) } else { Ok(()) }
    }

    /// Persists the batch, even an empty one, and the scan row in one transaction, the row's
    /// missing count raised by what the batch marked missing, which the writer remembers so a
    /// move of one of those tracks takes it off the count again. An upsert the store refused, its
    /// track gone, needs nothing more: no row holds its file, so the next scan reads it as new.
    /// On a store failure nothing is persisted, and the scan ends through [`Writer::fail`] and
    /// the error is [`Halt::Ended`].
    pub fn flush(&mut self, ctx: &ScanContext<'_>, scan: &mut Scan) -> Result<(), Halt> {
        let full = Batch { scan: Some(scan.clone()), ..std::mem::take(&mut self.batch) };
        let applied = ctx.store.apply(ctx.library.id, full);
        let marked = applied.map_err(|e| self.fail(ctx, scan, &e))?.missing;
        scan.progress.missing += i64::try_from(marked.len()).unwrap_or(i64::MAX);
        self.marked.extend(marked);
        self.persisted = (scan.cursor.clone(), scan.progress.clone());
        self.last_flush = Instant::now();
        Ok(())
    }

    /// Whether this scan has moved track `id`, which the index holds at the file `name` in the
    /// folder `dir`, to a file at another path: then that row is stale, a read of the folder made
    /// before the move or before its flush, and the track is no longer there. A row at the path
    /// the track moved to is not stale. `name` is as the store keeps it, any sequence that was not
    /// UTF-8 replaced ([`crate::IndexedFolder`]).
    pub fn moved_away(&self, id: TrackId, dir: &Path, name: &str) -> bool {
        self.moved.get(&id).is_some_and(|to| {
            to.parent() != Some(dir) || to.file_name().is_none_or(|n| n.to_string_lossy() != name)
        })
    }

    /// Whether track `id`, which a file of this scan has just bound at a new path, is one this
    /// scan's flushed batches marked missing, and is counted missing: then it is no longer. A
    /// track the batch in hand marks is not counted yet, and a move takes its mark back
    /// (`design/scanning.md` §6).
    pub fn unmark(&mut self, id: TrackId) -> bool {
        self.marked.remove(&id)
    }

    /// Saves the scan row. On a store failure the scan ends through [`Writer::fail`] and the
    /// error is [`Halt::Ended`].
    pub fn save(&self, ctx: &ScanContext<'_>, scan: &mut Scan) -> Result<(), Halt> {
        ctx.store.update_scan(scan).map_err(|e| self.fail(ctx, scan, &e))
    }

    /// Ends `scan` after the store failed with `error`: logs it and ends the scan at its last
    /// persisted cursor through [`Writer::suspend`] rather than reporting success over lost work
    /// (`requirements/scanning.md` §10: problems are honest). Returns [`Halt::Ended`] for the
    /// caller to stop with.
    pub fn fail(&self, ctx: &ScanContext<'_>, scan: &mut Scan, error: &StoreError) -> Halt {
        tracing::error!(scan = scan.id, %error, "store failed; suspending scan");
        self.suspend(ctx, scan);
        Halt::Ended
    }

    /// Ends `scan` at the cursor and progress the store holds and saves its row, suspended.
    /// [`super::run_scan`] says what of a suspended scan's work is retried. A row that cannot be
    /// saved is logged and stays as the store last held it, queued or running, so the next start
    /// resumes the scan from there.
    pub fn suspend(&self, ctx: &ScanContext<'_>, scan: &mut Scan) {
        scan.cursor = self.persisted.0.clone();
        scan.progress = self.persisted.1.clone();
        scan.progress.current_path = None;
        scan.state = ScanState::Suspended;
        scan.finished_at = Some(now_ms());
        if let Err(error) = ctx.store.update_scan(scan) {
            tracing::error!(scan = scan.id, %error, "scan row not saved as it ended");
        }
    }
}
