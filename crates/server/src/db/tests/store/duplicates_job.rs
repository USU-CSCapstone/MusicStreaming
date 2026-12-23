//! The duplicates job: when a library's report is due, and a pass that recomputes it
//! (`design/identity.md` §5).

use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use jewelcase_scanner::*;
use rusqlite::hooks::{AuthAction, Authorization};

use super::duplicates::{
    add_second_library, copies, of_kind, recompute as recompute_now, status as status_of,
};
use super::make;
use crate::db::duplicates::{self, BUSY_INTERVAL_MS};
use crate::db::store::SqliteStore;
use crate::scanning::Duplicates;

/// Library 1's stamp raised, as a stamping write does.
fn stamp(store: &SqliteStore, lib: LibraryId) {
    store
        .db()
        .write_blocking(move |tx| {
            tx.execute(
                "UPDATE libraries SET identity_changed_at = identity_changed_at + 1 WHERE id = ?1",
                [lib],
            )
        })
        .unwrap();
}

/// Library `lib`'s analysis queue emptied: every track at the current analyzer version.
fn analyzed(store: &SqliteStore, lib: LibraryId) {
    store
        .db()
        .write_blocking(move |tx| {
            tx.execute(
                "UPDATE tracks SET analyzer_version = ?2 WHERE library_id = ?1",
                [lib, i64::from(ANALYZER_VERSION)],
            )
        })
        .unwrap();
}

/// Whether library `lib`'s report is due at `now`.
fn due(store: &SqliteStore, lib: LibraryId, now: i64) -> bool {
    store.db().read_blocking(move |conn| duplicates::due(conn, lib, now)).unwrap()
}

/// A scan of library `lib` in `state`, as a row.
fn scan(store: &SqliteStore, lib: LibraryId, state: &'static str) -> i64 {
    store
        .db()
        .write_blocking(move |tx| {
            tx.execute(
                "INSERT INTO scans (id, library_id, trigger, state, scopes, created_at) \
                 VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM scans), ?1, 'manual', ?2, '[]', 0)",
                rusqlite::params![lib, state],
            )?;
            Ok(tx.last_insert_rowid())
        })
        .unwrap()
}

/// Sets scan `id`'s state.
fn finish(store: &SqliteStore, id: i64, state: &'static str) {
    store
        .db()
        .write_blocking(move |tx| {
            tx.execute("UPDATE scans SET state = ?2 WHERE id = ?1", rusqlite::params![id, state])
        })
        .unwrap();
}

/// A library of two exact copies, its analysis queue empty, as a recompute has just reported it.
fn reported() -> (tempfile::TempDir, SqliteStore, std::path::PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    copies(&store, &root, 0, 1);
    analyzed(&store, 1);
    recompute_now(&store, 1);
    (tmp, store, root)
}

/// A library changed by a scan is recomputed once the scan ends, by the running server, with
/// nothing else to prompt it.
#[test]
fn a_scan_makes_the_report_due() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    std::fs::create_dir_all(&root).unwrap();
    testing::write_music_wav(&root.join("a.wav"), 1, 2.0);
    std::fs::copy(root.join("a.wav"), root.join("b.wav")).unwrap();

    let ffmpeg = jewelcase_ffmpeg::Ffmpeg::new(jewelcase_ffmpeg::Config::default()).unwrap();
    let scanning = crate::scanning::Scanning::start(store.db(), &ffmpeg).unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut found = Vec::new();
    while found.is_empty() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
        found = of_kind(&store, 1, duplicates::Kind::SameAudio);
    }
    scanning.stop();
    assert_eq!(found, [["a.wav", "b.wav"]]);

    // The report was read after the scan that found the copies had ended.
    let finished: i64 = store
        .db()
        .read_blocking(|conn| {
            conn.query_row(
                "SELECT MAX(finished_at) FROM scans WHERE state = 'completed'",
                [],
                |r| r.get(0),
            )
        })
        .unwrap();
    assert!(status_of(&store, 1).computed_at.unwrap() >= finished);
}

/// A fingerprint stored by the analysis, which the report reads, makes the library due again.
#[test]
fn a_stored_analysis_makes_it_due() {
    let (_tmp, store, _root) = reported();
    let now = status_of(&store, 1).computed_at.unwrap() + 1;
    assert!(!due(&store, 1, now));

    store
        .db()
        .write_blocking(|tx| tx.execute("UPDATE tracks SET analyzer_version = 0", []))
        .unwrap();
    let (track, _) = store.next_unanalyzed(1, ANALYZER_VERSION, 1).unwrap().remove(0);
    let result = AnalysisResult { fingerprint: vec![1, 2, 3, 4], ..AnalysisResult::empty(1) };
    store.store_analysis(1, track, result).unwrap();
    analyzed(&store, 1);
    assert!(status_of(&store, 1).dirty());
    assert!(due(&store, 1, now));
}

/// A scan that found nothing changed leaves the report as it is: not due, and a pass recomputes
/// nothing.
#[test]
fn an_unchanged_scan_recomputes_nothing() {
    let (_tmp, store, _root) = reported();
    let before = status_of(&store, 1);
    assert!(!before.dirty());

    // What a rescan of unchanged files sends: nothing to write.
    store.apply(1, Batch::default()).unwrap();
    assert_eq!(status_of(&store, 1), before);
    let job = Duplicates::new(store.db().clone());
    let pass = job.run_once(1, before.computed_at.unwrap() + 2 * BUSY_INTERVAL_MS, &|| false);
    assert!(pass.idle());
    assert_eq!(status_of(&store, 1), before);
}

/// Nothing runs while a scan of the library is queued or running; another library's scan is no
/// reason to wait.
#[test]
fn the_job_waits_for_the_scan() {
    let (tmp, store, _root) = reported();
    add_second_library(&store, tmp.path());
    let now = status_of(&store, 1).computed_at.unwrap() + 1;
    stamp(&store, 1);
    let job = Duplicates::new(store.db().clone());

    let other = scan(&store, 2, "running");
    assert!(due(&store, 1, now), "another library's scan");
    finish(&store, other, "completed");

    for state in ["queued", "running"] {
        let id = scan(&store, 1, state);
        assert!(!due(&store, 1, now), "{state}");
        let pass = job.run_once(1, now, &|| false);
        assert!(pass.idle(), "{state}");
        assert_eq!(status_of(&store, 1).run, 1, "{state}: nothing was recomputed");
        finish(&store, id, "completed");
    }
    let pass = job.run_once(1, now, &|| false);
    assert!(!pass.idle());
    assert_eq!(status_of(&store, 1).run, 2);
    assert!(!status_of(&store, 1).dirty());
}

/// While the analysis queue is not empty a library is recomputed at most once an hour; with the
/// queue empty, at once. A library with no report yet is not held back.
#[test]
fn a_busy_library_recomputes_hourly() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    copies(&store, &root, 0, 1);
    let first = status_of(&store, 1);
    assert!(first.computed_at.is_none());
    assert!(due(&store, 1, 0), "no report yet, with the queue not empty");
    recompute_now(&store, 1);
    let at = status_of(&store, 1).computed_at.unwrap();

    stamp(&store, 1);
    assert!(!due(&store, 1, at + 1));
    assert!(!due(&store, 1, at + BUSY_INTERVAL_MS - 1));
    assert!(due(&store, 1, at + BUSY_INTERVAL_MS));
    analyzed(&store, 1);
    assert!(due(&store, 1, at + 1), "an empty queue is not waited on");
    // Only another library's queue being busy changes nothing.
    add_second_library(&store, tmp.path());
    assert!(due(&store, 1, at + 1));
}

/// Two passes of a library's job at once do not both recompute: the second, started while the
/// first is inside its guarded section, does nothing and reports idle. The first is held at its
/// first check of `stop`, which comes after it took the guard, until the test has seen the
/// second report. Every wait is bounded, so a broken guard fails the test rather than hang it.
#[test]
fn one_recompute_at_a_time() {
    const WAIT: Duration = Duration::from_secs(10);
    let (_tmp, store, _root) = reported();
    stamp(&store, 1);
    let job = Duplicates::new(store.db().clone());
    let now = status_of(&store, 1).computed_at.unwrap() + 1;

    let (inside, entered) = channel();
    let (release, released) = channel::<()>();
    let released = Mutex::new(released);
    let (second, first) = std::thread::scope(|scope| {
        let first = scope.spawn(|| {
            let held = std::cell::Cell::new(false);
            job.run_once(1, now, &|| {
                if !held.replace(true) {
                    inside.send(()).unwrap();
                    let _ = released.lock().unwrap().recv_timeout(WAIT);
                }
                false
            })
        });
        let entered = entered.recv_timeout(WAIT);
        let second = job.run_once(1, now, &|| false);
        let status = status_of(&store, 1);
        let _ = release.send(());
        assert_eq!(entered, Ok(()), "the first pass reached its guarded section");
        assert!(second.idle(), "the second pass recomputed: {second:?}");
        assert_eq!(status.run, 1, "the second pass swapped a report in");
        (second, first.join().unwrap())
    });
    assert_eq!(second.done, 0);
    assert_eq!(first.done, 1);
    assert_eq!(status_of(&store, 1).run, 2);

    // The guard is let go: a pass after both finds the library clean, and idles.
    assert!(job.run_once(1, now, &|| false).idle());
}

/// The statements an idle pass reads of a clean library: its row by primary key alone, and for
/// a dirty one a seek each of the partial indexes the scan and queue questions are built on, with
/// no statistics, with a household's and with a large library's.
#[test]
fn an_idle_pass_is_cheap() {
    let (tmp, store, _root) = reported();
    add_second_library(&store, tmp.path());
    let now = status_of(&store, 1).computed_at.unwrap() + 2 * BUSY_INTERVAL_MS;

    // A clean library's pass reads the `libraries` table and nothing else.
    let read = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen = read.clone();
    let before = status_of(&store, 1);
    let mut conn = rusqlite::Connection::open_with_flags(
        tmp.path().join("state/jewelcase.db"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    conn.authorizer(Some(move |ctx: rusqlite::hooks::AuthContext<'_>| {
        if let AuthAction::Read { table_name, .. } = ctx.action {
            seen.lock().unwrap().push(table_name.to_owned());
        }
        Authorization::Allow
    }))
    .unwrap();
    let idle = duplicates::due(&conn, 1, now).unwrap();
    assert!(!idle);
    let mut tables = read.lock().unwrap().clone();
    tables.dedup();
    assert_eq!(tables, ["libraries"]);
    let job = Duplicates::new(store.db().clone());
    assert!(job.run_once(1, now, &|| false).idle());
    assert_eq!(status_of(&store, 1), before, "an idle pass writes nothing");

    let plan = |sql: &'static str, args: Vec<i64>| -> Vec<String> {
        store
            .db()
            .read_blocking(move |conn| {
                conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?
                    .query_map(rusqlite::params_from_iter(args), |r| r.get::<_, String>(3))?
                    .collect::<rusqlite::Result<Vec<_>>>()
            })
            .unwrap()
    };
    let version = i64::from(ANALYZER_VERSION);
    for statistics in ["none", "household", "at scale"] {
        match statistics {
            "household" => store.db().write_blocking(|tx| tx.execute_batch("ANALYZE")).unwrap(),
            "at scale" => store
                .db()
                .write_blocking(|tx| {
                    tx.execute_batch("ANALYZE")?;
                    tx.execute(
                        "UPDATE sqlite_stat1 SET stat = '500000 500000 500000 1' \
                         WHERE idx = 'tracks_unanalyzed'",
                        [],
                    )?;
                    tx.execute(
                        "UPDATE sqlite_stat1 SET stat = '500000' \
                         WHERE idx IS NULL AND tbl = 'tracks'",
                        [],
                    )?;
                    tx.execute_batch("ANALYZE sqlite_schema")
                })
                .unwrap(),
            _ => {}
        }
        let scans = plan(duplicates::SCAN_UNFINISHED, vec![1]);
        assert!(
            scans.iter().any(|s| s == "SEARCH scans USING INDEX scans_unfinished (library_id=?)"),
            "{statistics}: {scans:?}"
        );
        let queue = plan(duplicates::ANALYSIS_QUEUED, vec![1, version]);
        assert!(
            queue.iter().any(|s| s.starts_with("SEARCH tracks USING")
                && s.contains("tracks_unanalyzed (library_id=? AND analyzer_version<?)")),
            "{statistics}: {queue:?}"
        );
        assert!(
            !queue.iter().chain(&scans).any(|s| s.starts_with("SCAN ") && !s.contains("CONSTANT")),
            "{statistics}"
        );
    }
}
