//! A scanned track's identifier rows and match keys follow its tags and stay with its library
//! (`design/identity.md` §3).

use jewelcase_core::MATCH_KEY_VERSION;
use jewelcase_scanner::*;

use std::time::Duration;

use super::{count, libraries, make, record, scalar};
use crate::db::store::SqliteStore;

/// The track `rec` names when stored, with an ISRC and a recording ID as tagged.
fn tagged(mut rec: TrackRecord, isrc: Option<&str>, recording: Option<&str>) -> TrackRecord {
    rec.tags.isrc = isrc.map(str::to_owned);
    rec.tags.musicbrainz_recording_id = recording.map(str::to_owned);
    rec
}

/// Applies `rec` to library `lib` and returns its track's ID.
fn apply(store: &SqliteStore, lib: LibraryId, rec: TrackRecord) -> TrackId {
    store.apply(lib, Batch { upserts: vec![rec], ..Batch::default() }).unwrap();
    store
        .db()
        .read_blocking(move |conn| {
            conn.query_row("SELECT id FROM tracks WHERE library_id = ?1", [lib], |r| r.get(0))
        })
        .unwrap()
}

/// Every identifier row of library `lib`, as `kind scheme value source`, in key order.
fn rows(store: &SqliteStore, lib: LibraryId) -> Vec<String> {
    store
        .db()
        .read_blocking(move |conn| {
            conn.prepare(
                "SELECT entity_kind || ' ' || scheme || ' ' || value || ' [' || source || ']' \
                 FROM identifiers WHERE library_id = ?1 ORDER BY scheme, value",
            )?
            .query_map([lib], |r| r.get(0))?
            .collect()
        })
        .unwrap()
}

/// Library 2, with a root of its own.
fn add_second_library(store: &SqliteStore, root: &std::path::Path) {
    let other = root.join("other");
    store
        .db()
        .write_blocking(move |tx| libraries::create(tx, Some(2), "Other", &[&other], &[]))
        .unwrap();
    store.refresh_roots().unwrap();
}

const UUID: &str = "3A1B2C3D-0000-4abc-8DEF-0123456789AB";

#[test]
fn a_scan_asserts_tagged_identifiers() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    apply(&store, 1, tagged(record(&root, 0), Some(" us-abc-12-34567 "), Some(UUID)));
    assert_eq!(
        rows(&store, 1),
        [
            "track isrc USABC1234567 []",
            "track musicbrainz.recording 3a1b2c3d-0000-4abc-8def-0123456789ab []"
        ]
    );
}

#[test]
fn a_malformed_tagged_isrc_asserts_nothing() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    // A barcode in the ISRC tag, and a recording ID that is no UUID.
    apply(&store, 1, tagged(record(&root, 0), Some("0123456789012"), Some("not-a-uuid")));
    assert!(rows(&store, 1).is_empty());
    // The track is indexed as usual.
    assert_eq!(scalar::<String>(&store, "SELECT title FROM tracks").unwrap(), "Track 0");
    assert_eq!(scalar::<String>(&store, "SELECT match_key FROM tracks").unwrap(), "track0 artist0");
}

#[test]
fn a_retag_replaces_the_scanners_identifiers() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    let id = apply(&store, 1, tagged(record(&root, 0), Some("USABC1234567"), Some(UUID)));
    assert_eq!(rows(&store, 1).len(), 2);

    let retagged = TrackRecord { id: Some(id), ..tagged(record(&root, 0), None, Some(UUID)) };
    store.apply(1, Batch { upserts: vec![retagged], ..Batch::default() }).unwrap();
    assert_eq!(
        rows(&store, 1),
        ["track musicbrainz.recording 3a1b2c3d-0000-4abc-8def-0123456789ab []"]
    );

    let retagged =
        TrackRecord { id: Some(id), ..tagged(record(&root, 0), Some("GBXYZ9876543"), None) };
    store.apply(1, Batch { upserts: vec![retagged], ..Batch::default() }).unwrap();
    assert_eq!(rows(&store, 1), ["track isrc GBXYZ9876543 []"]);
}

#[test]
fn a_deleted_track_leaves_no_identifiers() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    let id = apply(&store, 1, tagged(record(&root, 0), Some("USABC1234567"), Some(UUID)));
    assert_eq!(rows(&store, 1).len(), 2);
    store
        .db()
        .write_blocking(move |tx| tx.execute("DELETE FROM tracks WHERE id = ?1", [id]))
        .unwrap();
    assert!(rows(&store, 1).is_empty());
}

#[test]
fn identifier_rows_stay_with_their_library() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    add_second_library(&store, tmp.path());
    let other = tmp.path().join("other");
    apply(&store, 1, tagged(record(&root, 0), Some("USABC1234567"), None));
    apply(&store, 2, tagged(record(&other, 0), Some("USABC1234567"), None));
    assert_eq!(rows(&store, 1), ["track isrc USABC1234567 []"]);
    assert_eq!(rows(&store, 2), ["track isrc USABC1234567 []"]);

    store.db().write_blocking(|tx| tx.execute("DELETE FROM libraries WHERE id = 1", [])).unwrap();
    assert!(rows(&store, 1).is_empty());
    assert_eq!(rows(&store, 2), ["track isrc USABC1234567 []"]);
    assert_eq!(scalar::<i64>(&store, "SELECT count(*) FROM tracks").unwrap(), 1);
}

#[test]
fn match_keys_follow_the_tags() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    let id = apply(&store, 1, record(&root, 0));
    let keys = |store: &SqliteStore| -> (Option<String>, Option<String>, u32) {
        store
            .db()
            .read_blocking(|conn| {
                conn.query_row(
                    "SELECT match_key, match_key_first, match_key_version FROM tracks",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
            })
            .unwrap()
    };
    assert_eq!(
        keys(&store),
        (Some("track0 artist0".into()), Some("track0 artist0".into()), MATCH_KEY_VERSION)
    );

    let mut retagged = TrackRecord { id: Some(id), ..record(&root, 0) };
    retagged.tags.title = Some("Other Song".into());
    retagged.tags.artists = vec!["Zed".into(), "Amy".into()];
    store.apply(1, Batch { upserts: vec![retagged.clone()], ..Batch::default() }).unwrap();
    assert_eq!(
        keys(&store),
        (Some("othersong amy zed".into()), Some("othersong zed".into()), MATCH_KEY_VERSION)
    );

    // No artist tag leaves the unknown artist, which no key names.
    retagged.tags.artists = Vec::new();
    store.apply(1, Batch { upserts: vec![retagged], ..Batch::default() }).unwrap();
    assert_eq!(keys(&store), (None, None, MATCH_KEY_VERSION));
}

/// Library `lib`'s `identity_changed_at`.
fn stamp(store: &SqliteStore, lib: LibraryId) -> i64 {
    store
        .db()
        .read_blocking(move |conn| {
            conn.query_row("SELECT identity_changed_at FROM libraries WHERE id = ?1", [lib], |r| {
                r.get(0)
            })
        })
        .unwrap()
}

#[test]
fn a_batch_that_writes_a_track_stamps_its_library() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    assert_eq!(stamp(&store, 1), 0);
    apply(&store, 1, record(&root, 0));
    assert!(stamp(&store, 1) > 0);
}

#[test]
fn a_batch_that_only_marks_a_track_missing_stamps_its_library() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    let id = apply(&store, 1, record(&root, 0));
    store
        .db()
        .write_blocking(|tx| tx.execute("UPDATE libraries SET identity_changed_at = 0", []))
        .unwrap();
    store.apply(1, Batch { missing: vec![id], ..Batch::default() }).unwrap();
    assert!(stamp(&store, 1) > 0);
}

/// Each stamping batch raises the stamp, never lowers it, even with the stamp ahead of the clock
/// (or two batches in one millisecond): one more than it was, when its time is not later.
#[test]
fn a_stamp_rises_with_each_stamping_batch_and_never_goes_back() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    let id = apply(&store, 1, record(&root, 0));
    let future = i64::MAX / 2;
    store
        .db()
        .write_blocking(move |tx| {
            tx.execute("UPDATE libraries SET identity_changed_at = ?1", [future])
        })
        .unwrap();
    store.apply(1, Batch { missing: vec![id], ..Batch::default() }).unwrap();
    assert_eq!(stamp(&store, 1), future + 1);
    store.apply(1, Batch { returned: vec![id], ..Batch::default() }).unwrap();
    assert_eq!(stamp(&store, 1), future + 2);
    // A batch that changes nothing the report reads leaves it where it is.
    store.apply(1, Batch::default()).unwrap();
    assert_eq!(stamp(&store, 1), future + 2);

    // Behind the clock, a stamping batch takes the clock's time.
    store
        .db()
        .write_blocking(|tx| tx.execute("UPDATE libraries SET identity_changed_at = 5", []))
        .unwrap();
    store.apply(1, Batch { missing: vec![id], ..Batch::default() }).unwrap();
    assert!(stamp(&store, 1) > 1_000_000_000_000, "{}", stamp(&store, 1));
}

#[test]
fn an_empty_batch_and_a_batch_of_tag_rereads_leave_the_stamp_alone() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    let id = apply(&store, 1, record(&root, 0));
    store
        .db()
        .write_blocking(|tx| tx.execute("UPDATE libraries SET identity_changed_at = 0", []))
        .unwrap();
    store.apply(1, Batch::default()).unwrap();
    assert_eq!(stamp(&store, 1), 0);

    let reread = TagsReread { track_id: id, tag_values: Default::default(), tags_generation: 1 };
    store.apply(1, Batch { rereads: vec![reread], ..Batch::default() }).unwrap();
    assert_eq!(stamp(&store, 1), 0);
}

#[test]
fn a_batch_stamps_only_its_own_library() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    add_second_library(&store, tmp.path());
    apply(&store, 2, record(&tmp.path().join("other"), 0));
    assert!(stamp(&store, 2) > 0);
    assert_eq!(stamp(&store, 1), 0);
}

// The backfill (`design/identity.md` §3).

/// `n` tracks in library `lib`, each with an ISRC and a recording ID of its own, written as a scan
/// does.
fn seed(store: &SqliteStore, lib: LibraryId, root: &std::path::Path, n: usize) {
    for start in (0..n).step_by(250) {
        let upserts = (start..n.min(start + 250))
            .map(|i| {
                let isrc = format!("USABC{i:07}");
                let recording = format!("3a1b2c3d-0000-4abc-8def-{i:012}");
                tagged(record(root, i), Some(&isrc), Some(&recording))
            })
            .collect();
        store.apply(lib, Batch { upserts, ..Batch::default() }).unwrap();
    }
}

/// Library `lib`'s tracks as a database from before identity existed holds them: no rows, no
/// keys, version 0, and the report not due.
fn age(store: &SqliteStore, lib: LibraryId) {
    store
        .db()
        .write_blocking(move |tx| {
            tx.execute("DELETE FROM identifiers WHERE library_id = ?1", [lib])?;
            tx.execute(
                "UPDATE tracks SET match_key = NULL, match_key_first = NULL, match_key_version = 0 \
                 WHERE library_id = ?1",
                [lib],
            )?;
            tx.execute("UPDATE libraries SET identity_changed_at = 0 WHERE id = ?1", [lib])
        })
        .unwrap();
}

/// A backfill of library `lib` that is never asked to stop.
fn backfill(store: &SqliteStore, lib: LibraryId, limit: usize) -> usize {
    crate::db::identifiers::backfill(store.db(), lib, limit, &Stop::never()).unwrap()
}

/// The tracks of library `lib` at the current match-key version.
fn keyed(store: &SqliteStore, lib: LibraryId) -> i64 {
    store
        .db()
        .read_blocking(move |conn| {
            conn.query_row(
                "SELECT count(*) FROM tracks WHERE library_id = ?1 AND match_key_version = ?2",
                rusqlite::params![lib, MATCH_KEY_VERSION],
                |r| r.get(0),
            )
        })
        .unwrap()
}

/// Logs into `chunk_log` the tracks at the current version each time a transaction stamps a
/// library, which each chunk that changed a track does once, and into `version_log` each track
/// moved to it.
fn log_chunks(store: &SqliteStore) {
    store
        .db()
        .write_blocking(|tx| {
            tx.execute_batch(&format!(
                "CREATE TABLE chunk_log (done INTEGER); CREATE TABLE version_log (track INTEGER); \
                 CREATE TRIGGER log_chunk AFTER UPDATE OF identity_changed_at ON libraries BEGIN \
                   INSERT INTO chunk_log SELECT count(*) FROM tracks \
                     WHERE match_key_version = {MATCH_KEY_VERSION}; END; \
                 CREATE TRIGGER log_version AFTER UPDATE OF match_key_version ON tracks BEGIN \
                   INSERT INTO version_log VALUES (new.id); END;"
            ))
        })
        .unwrap();
}

/// The tracks at the current version at each stamp that [`log_chunks`] logged, in order.
fn chunk_log(store: &SqliteStore) -> Vec<i64> {
    store
        .db()
        .read_blocking(|conn| {
            conn.prepare("SELECT done FROM chunk_log ORDER BY rowid")?
                .query_map([], |r| r.get(0))?
                .collect()
        })
        .unwrap()
}

#[test]
fn old_tracks_are_backfilled() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    seed(&store, 1, &root, 3);
    // Track 1 went missing before identity existed: a file may yet take over from it, so it is
    // keyed too.
    let gone = scalar::<TrackId>(&store, "SELECT id FROM tracks WHERE title = 'Track 1'").unwrap();
    store.apply(1, Batch { missing: vec![gone], ..Batch::default() }).unwrap();
    let expected = rows(&store, 1);
    assert_eq!(expected.len(), 6);
    age(&store, 1);
    assert!(rows(&store, 1).is_empty());
    assert_eq!(keyed(&store, 1), 0);

    assert_eq!(backfill(&store, 1, 100), 3);
    assert_eq!(rows(&store, 1), expected);
    assert_eq!(keyed(&store, 1), 3);
    assert_eq!(
        scalar::<String>(&store, "SELECT match_key FROM tracks WHERE title = 'Track 0'").unwrap(),
        "track0 artist0"
    );
    assert_eq!(
        scalar::<String>(
            &store,
            "SELECT match_key FROM tracks WHERE title = 'Track 1' AND missing_since IS NOT NULL"
        )
        .unwrap(),
        "track1 artist0"
    );
    assert_eq!(backfill(&store, 1, 100), 0);

    // Chunks of at most 500 tracks, each its own transaction, observed as the tracks at the
    // current version when each chunk stamped the library: a limit of 700 ends the second chunk
    // at 200.
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    seed(&store, 1, &root, 1_100);
    age(&store, 1);
    log_chunks(&store);
    assert_eq!(backfill(&store, 1, 700), 700);
    assert_eq!(backfill(&store, 1, 10_000), 400);
    assert_eq!(chunk_log(&store), [500, 700, 1_100]);
    assert_eq!(rows(&store, 1).len(), 2_200);
}

#[test]
fn an_idle_backfill_pass_is_cheap() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    add_second_library(&store, tmp.path());
    let other = tmp.path().join("other");
    seed(&store, 1, &root, 2_000);
    seed(&store, 2, &other, 5);
    age(&store, 2);

    // Library 1 is finished: its pass reads the head of one index range and writes nothing, and
    // library 2's old tracks, another library's, are not its to refresh.
    let stamped = stamp(&store, 1);
    assert_eq!(backfill(&store, 1, 100), 0);
    assert_eq!(stamp(&store, 1), stamped);
    assert_eq!(keyed(&store, 2), 0);
    let (plan, vm_steps) = store
        .db()
        .read_blocking(|conn| {
            let sql = crate::db::identifiers::NEXT_UNKEYED;
            let plan = conn
                .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?
                .query_map(rusqlite::params![1, MATCH_KEY_VERSION, 500], |r| r.get::<_, String>(3))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let mut stmt = conn.prepare(sql)?;
            let found = stmt
                .query_map(rusqlite::params![1, MATCH_KEY_VERSION, 500], |r| r.get::<_, i64>(0))?
                .count();
            assert_eq!(found, 0);
            Ok((plan, stmt.get_status(rusqlite::StatementStatus::VmStep)))
        })
        .unwrap();
    assert_eq!(plan.len(), 1, "{plan:?}");
    assert!(plan[0].contains("USING COVERING INDEX tracks_unkeyed"), "{plan:?}");
    // A scan of the 2,000 tracks takes thousands of steps.
    assert!(vm_steps < 50, "{vm_steps} steps");
}

#[test]
fn backfill_makes_the_report_due() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    seed(&store, 1, &root, 3);
    age(&store, 1);
    assert_eq!(stamp(&store, 1), 0);
    assert_eq!(backfill(&store, 1, 100), 3);
    assert!(stamp(&store, 1) > 0);

    // A stamp already ahead of the clock rises by one, once for the chunk.
    let future = i64::MAX / 2;
    store
        .db()
        .write_blocking(move |tx| {
            tx.execute("UPDATE libraries SET identity_changed_at = ?1", [future])?;
            tx.execute("UPDATE tracks SET match_key = NULL, match_key_version = 0", [])
        })
        .unwrap();
    assert_eq!(backfill(&store, 1, 100), 3);
    assert_eq!(stamp(&store, 1), future + 1);
}

/// A track whose rows and keys are right and only its version is old changes nothing the report
/// reads, so refreshing it does not make the report due.
#[test]
fn a_version_only_backfill_leaves_the_report_alone() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    seed(&store, 1, &root, 3);
    store
        .db()
        .write_blocking(|tx| {
            tx.execute("UPDATE tracks SET match_key_version = 0", [])?;
            tx.execute("UPDATE libraries SET identity_changed_at = 0", [])
        })
        .unwrap();
    assert_eq!(backfill(&store, 1, 100), 3);
    assert_eq!(keyed(&store, 1), 3);
    assert_eq!(stamp(&store, 1), 0);
}

#[test]
fn a_stopped_backfill_resumes() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    seed(&store, 1, &root, 1_100);
    age(&store, 1);
    log_chunks(&store);

    // Asked to stop before its third chunk, it has done two and returns what it did.
    let checks = std::cell::Cell::new(0);
    let stopped = || {
        checks.set(checks.get() + 1);
        checks.get() > 2
    };
    let done = crate::db::identifiers::backfill_until(store.db(), 1, 10_000, &stopped).unwrap();
    assert_eq!(done, 1_000);
    assert_eq!(keyed(&store, 1), 1_000);

    // A real stop, asked before the pass starts, does nothing at all.
    let db = store.db().clone();
    let (sender, receiver) = std::sync::mpsc::channel();
    let worker = Worker::spawn("test-backfill", move |stop| {
        stop.wait(Duration::from_secs(60));
        sender.send(crate::db::identifiers::backfill(&db, 1, 10_000, &stop)).unwrap();
    })
    .unwrap();
    drop(worker);
    assert_eq!(receiver.recv().unwrap().unwrap(), 0);
    assert_eq!(keyed(&store, 1), 1_000);

    // The next pass takes only what is left, and no track is refreshed twice.
    assert_eq!(backfill(&store, 1, 10_000), 100);
    assert_eq!(keyed(&store, 1), 1_100);
    assert_eq!(chunk_log(&store), [500, 1_000, 1_100]);
    assert_eq!(count(&store, "SELECT count(*) FROM version_log"), 1_100);
    assert_eq!(count(&store, "SELECT count(DISTINCT track) FROM version_log"), 1_100);
}

#[test]
fn backfill_is_silent() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    seed(&store, 1, &root, 5);
    age(&store, 1);
    let entries = || count(&store, "SELECT count(*) FROM library_changes");
    let before = entries();
    assert!(before > 0);
    assert_eq!(backfill(&store, 1, 100), 5);
    assert_eq!(entries(), before);
}

/// The plan of the backfill's read: one seek of `tracks_unkeyed`, which returns the tracks in
/// order, with no scan and no sort.
fn read_plan(store: &SqliteStore) -> Vec<String> {
    store
        .db()
        .read_blocking(|conn| {
            conn.prepare(&format!("EXPLAIN QUERY PLAN {}", crate::db::identifiers::NEXT_UNKEYED))?
                .query_map(rusqlite::params![1, MATCH_KEY_VERSION, 500], |r| r.get(3))?
                .collect()
        })
        .unwrap()
}

/// Holds with no statistics, with those of a few rows, and with those of a library of 500,000
/// tracks, written into `sqlite_stat1` rather than built: the planner's choice depends on the
/// statistics and not on the rows.
#[test]
fn backfill_reads_by_its_index() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    seed(&store, 1, &root, 50);
    age(&store, 1);
    for statistics in ["none", "household", "at scale"] {
        match statistics {
            "household" => store.db().write_blocking(|tx| tx.execute_batch("ANALYZE")).unwrap(),
            "at scale" => store
                .db()
                .write_blocking(|tx| {
                    tx.execute_batch("ANALYZE")?;
                    // One library, all of it at one version, the ID unique.
                    tx.execute(
                        "UPDATE sqlite_stat1 SET stat = '500000 500000 500000 1' \
                         WHERE idx = 'tracks_unkeyed'",
                        [],
                    )?;
                    tx.execute("UPDATE sqlite_stat1 SET stat = '500000' WHERE idx IS NULL AND tbl = 'tracks'", [])?;
                    tx.execute_batch("ANALYZE sqlite_schema")
                })
                .unwrap(),
            _ => {}
        }
        let plan = read_plan(&store);
        assert_eq!(
            plan,
            [
                "SEARCH tracks USING COVERING INDEX tracks_unkeyed (library_id=? AND match_key_version<?)"
            ],
            "{statistics}"
        );
    }
}

// The backfill job (`design/identity.md` §5).

/// Two passes of a library's backfill job at once do not both work: the second, started while
/// the first is inside its guarded section, does nothing and reports idle. The first is held at
/// its first check of `stop`, which comes after it took the guard, until the test has seen the
/// second report, so nothing here waits on a clock.
#[test]
fn one_backfill_at_a_time() {
    use crate::scanning::Backfill;
    use std::sync::mpsc::channel;

    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    seed(&store, 1, &root, 5);
    age(&store, 1);
    let backfill = Backfill::new(store.db().clone());

    let (inside, entered) = channel();
    let (release, released) = channel();
    let released = std::sync::Mutex::new(released);
    std::thread::scope(|scope| {
        let first = scope.spawn(|| {
            let held = std::cell::Cell::new(false);
            backfill.run_once(1, &|| {
                if !held.replace(true) {
                    inside.send(()).unwrap();
                    released.lock().unwrap().recv().unwrap();
                }
                false
            })
        });
        entered.recv().unwrap();

        let second = backfill.run_once(1, &|| false);
        assert!(second.idle());
        assert_eq!(second.done, 0);
        assert_eq!(keyed(&store, 1), 0, "the second pass keyed nothing");

        release.send(()).unwrap();
        let first = first.join().unwrap();
        assert_eq!(first.done, 5);
        assert!(!first.idle());
    });
    assert_eq!(keyed(&store, 1), 5);

    // The guard is let go: a pass after both finds the library done, and idles.
    assert!(backfill.run_once(1, &|| false).idle());
}

/// A pass does at most one pass's worth, and a pass that fails backs off rather than spinning.
#[test]
fn a_backfill_pass_is_one_bounded_chunk_and_a_failed_one_backs_off() {
    use crate::scanning::{Backfill, PASS_LIMIT};

    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    seed(&store, 1, &root, PASS_LIMIT + 20);
    age(&store, 1);
    let backfill = Backfill::new(store.db().clone());

    assert_eq!(backfill.run_once(1, &|| false).done, PASS_LIMIT);
    assert_eq!(backfill.run_once(1, &|| false).done, 20);
    assert!(backfill.run_once(1, &|| false).idle());

    // A failing write backs the job off, and leaves the guard free for the next pass.
    age(&store, 1);
    store
        .db()
        .write_blocking(|tx| {
            tx.execute_batch(
                "CREATE TRIGGER backfill_fails BEFORE UPDATE OF match_key_version ON tracks \
                 BEGIN SELECT RAISE(ABORT, 'refused'); END",
            )
        })
        .unwrap();
    let failed = backfill.run_once(1, &|| false);
    assert!(failed.backed_off && failed.idle());
    store.db().write_blocking(|tx| tx.execute_batch("DROP TRIGGER backfill_fails")).unwrap();
    assert_eq!(backfill.run_once(1, &|| false).done, PASS_LIMIT);
}

/// A server started over tracks from before identity existed keys them all, over several passes,
/// with no scan or request to prompt it.
#[test]
fn a_started_server_backfills_old_tracks() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    seed(&store, 1, &root, 1_100);
    age(&store, 1);

    let ffmpeg = jewelcase_ffmpeg::Ffmpeg::new(jewelcase_ffmpeg::Config::default()).unwrap();
    let scanning = crate::scanning::Scanning::start(store.db(), &ffmpeg).unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(4);
    while keyed(&store, 1) < 1_100 && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    scanning.stop();
    assert_eq!(keyed(&store, 1), 1_100);
}
