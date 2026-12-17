//! The identity backfill as a background job: tracks indexed before identifiers and match keys
//! existed, or under an older match-key recipe, are keyed in the pool (`design/identity.md` §3, §5).

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use jewelcase_scanner::{Job, RunReport, Stop};
use tracing::warn;

use crate::db::{Database, identifiers};

/// The tracks one pass refreshes: one chunk, so a pass is one short write transaction and the
/// pool thread, a decode slot, is back within moments.
pub(crate) const PASS_LIMIT: usize = 500;

/// How long the job waits after a pass that backed off or found nothing to do: an idle pass is
/// one indexed read, so it can come round often, a constant like the placeholder job's.
const IDLE: Duration = Duration::from_secs(5);

/// Backfills the match keys and identifier rows of one library.
///
/// Unlike the duplicates and takeover jobs, it does not wait for a scan of the library to end. It
/// writes only `match_key*` and `identifiers` rows of tracks below the current version, in short
/// transactions behind the writer's FIFO, and a scan batch refreshes the tracks it writes to the
/// current version itself, so the two never contend over a row's content.
pub(crate) struct Backfill {
    db: Arc<Database>,
    /// Set while a pass is working, since the pool may run one job's passes on several threads.
    running: AtomicBool,
}

/// Clears [`Backfill::running`] when the pass holding it ends, even by a panic.
struct Flight<'a>(&'a AtomicBool);

impl Drop for Flight<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl Backfill {
    pub(crate) fn new(db: Arc<Database>) -> Backfill {
        Backfill { db, running: AtomicBool::new(false) }
    }

    /// One pass over `library`: refreshes up to [`PASS_LIMIT`] tracks, asking `stopped` before
    /// each chunk. A pass that starts while another is in flight does nothing and reports idle.
    /// A database error is logged and backs the job off, and never reaches the pool.
    pub(crate) fn run_once(&self, library: i64, stopped: &dyn Fn() -> bool) -> RunReport {
        if self.running.swap(true, Ordering::Acquire) {
            return RunReport::default();
        }
        let _flight = Flight(&self.running);
        match identifiers::backfill_until(&self.db, library, PASS_LIMIT, stopped) {
            Ok(done) => RunReport { done, ..RunReport::default() },
            Err(error) => {
                warn!(library, %error, "identity backfill failed; backing off");
                RunReport { backed_off: true, ..RunReport::default() }
            }
        }
    }

    /// The pool job that backfills `library`, waiting [`IDLE`] when it has nothing to do or
    /// backed off.
    pub(crate) fn job(self: Arc<Self>, library: i64) -> Job {
        Job::new(library, IDLE, move |stop: &Stop| self.run_once(library, &|| stop.asked()))
    }
}
