//! The duplicate report as a background job: a library's groups of likely duplicates are
//! recomputed in the pool once the library has changed (`design/identity.md` §2, §5).

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use jewelcase_scanner::{Job, RunReport, Stop};
use tracing::warn;

use crate::db::{Database, duplicates, now_ms};

/// How long the job waits after a pass that backed off or found nothing due: an idle pass is
/// one indexed read, so it can come round often, as the backfill's does.
const IDLE: Duration = Duration::from_secs(5);

/// Recomputes the duplicate report of one library.
///
/// It runs only when [`duplicates::due`] says so, on the pool's threads, which are at the lowest
/// priority the pool gives any job. It never delays a scan: it does nothing while one of the
/// library is queued or running, writes in chunks of at most 500 rows behind the writer's FIFO,
/// and gives up between chunks when asked to stop.
pub(crate) struct Duplicates {
    db: Arc<Database>,
    /// Set while a pass is recomputing, since the pool may run one job's passes on several
    /// threads and two recomputes of one library would collide on their run number.
    running: AtomicBool,
}

/// Clears [`Duplicates::running`] when the pass holding it ends, even by a panic.
struct Flight<'a>(&'a AtomicBool);

impl Drop for Flight<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl Duplicates {
    pub(crate) fn new(db: Arc<Database>) -> Duplicates {
        Duplicates { db, running: AtomicBool::new(false) }
    }

    /// One pass over `library` at `now` (ms): recomputes its report if it is due, asking
    /// `stopped` before each read and write. A pass that starts while another is in flight, or
    /// finds the library not due, does nothing and reports idle; one that finished a report
    /// reports `done`, so the pool runs the job again at once and it ends with one idle read. A
    /// recompute that `stopped` cut short, or a database error, backs the job off.
    pub(crate) fn run_once(&self, library: i64, now: i64, stopped: &dyn Fn() -> bool) -> RunReport {
        if self.running.swap(true, Ordering::Acquire) {
            return RunReport::default();
        }
        let _flight = Flight(&self.running);
        let due = self.db.read_blocking(move |conn| duplicates::due(conn, library, now));
        match due {
            Ok(false) => return RunReport::default(),
            Ok(true) => {}
            Err(error) => return self.failed(library, error),
        }
        match duplicates::recompute(&self.db, library, stopped) {
            Ok(report) if report.stopped() => {
                RunReport { backed_off: true, ..RunReport::default() }
            }
            Ok(_) => RunReport { done: 1, ..RunReport::default() },
            Err(error) => self.failed(library, error),
        }
    }

    fn failed(&self, library: i64, error: crate::db::DbError) -> RunReport {
        warn!(library, %error, "duplicate report failed; backing off");
        RunReport { backed_off: true, ..RunReport::default() }
    }

    /// The pool job that recomputes `library`'s report, waiting [`IDLE`] when it has nothing to
    /// do or backed off.
    pub(crate) fn job(self: Arc<Self>, library: i64) -> Job {
        Job::new(library, IDLE, move |stop: &Stop| {
            self.run_once(library, now_ms(), &|| stop.asked())
        })
    }
}
