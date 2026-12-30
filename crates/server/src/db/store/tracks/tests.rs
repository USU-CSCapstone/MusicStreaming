//! Finding tracks by audio key against a real database: only the library's own, through its
//! index, at a cost a library's size does not change.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use jewelcase_scanner::*;
use rusqlite::{Connection, params};

use super::{SqliteStore, WITH_KEY, holders, with_key};
use crate::db::testing::{self, library, scale};
use crate::db::{Database, queue};

/// The key whose last eight bytes are `n`.
fn key(n: u64) -> AudioKey {
    let mut bytes = [0; 16];
    bytes[8..].copy_from_slice(&n.to_be_bytes());
    AudioKey::from_bytes(bytes)
}

/// A store holding a library at each of `roots`, numbered from 1, each root a folder of its own
/// under the directory everything lives in.
fn store(roots: &[&'static str]) -> (tempfile::TempDir, Vec<PathBuf>, SqliteStore) {
    let (dir, db) = testing::open();
    let roots: Vec<PathBuf> = roots.iter().map(|name| dir.path().join(name)).collect();
    let made = roots.clone();
    db.write_blocking(move |tx| {
        for (id, root) in (1..).zip(&made) {
            library(tx, id, &format!("Library {id}"), root)?;
        }
        Ok(())
    })
    .unwrap();
    for root in &roots {
        std::fs::create_dir_all(root).unwrap();
    }
    (dir, roots, SqliteStore::new(db).unwrap())
}

/// Generated records under `root` ([`scale::records`]), one for each of `keys`, holding it.
fn keyed(root: &Path, keys: &[AudioKey]) -> Vec<TrackRecord> {
    scale::records(root, keys.len())
        .zip(keys)
        .map(|(rec, &key)| TrackRecord {
            audio_key: Some(key),
            audio_key_version: AUDIO_KEY_VERSION,
            ..rec
        })
        .collect()
}

/// The IDs of `lib`'s tracks, in path order.
fn ids(store: &SqliteStore, lib: i64) -> Vec<TrackId> {
    store
        .db()
        .read_blocking(move |conn| {
            conn.prepare("SELECT id FROM tracks WHERE library_id = ?1 ORDER BY path")?
                .query_map([lib], |r| r.get(0))?
                .collect()
        })
        .unwrap()
}

/// A key's present and missing holders in the library are returned, each with its root, its path
/// relative to that root, its file as last seen and its tags, and none of another library's
/// holders of the same key; a key only another library holds finds nothing.
#[test]
fn with_key_stays_inside_its_library() {
    let (_dir, roots, store) = store(&["one", "two"]);
    let (shared, own, theirs) = (key(1), key(2), key(3));
    let ones = keyed(&roots[0], &[shared, shared, own]);
    store.apply(1, Batch { upserts: ones.clone(), ..Batch::default() }).unwrap();
    let twos = keyed(&roots[1], &[shared, theirs]);
    store.apply(2, Batch { upserts: twos, ..Batch::default() }).unwrap();
    let one_ids = ids(&store, 1);
    store.apply(1, Batch { missing: vec![one_ids[1]], ..Batch::default() }).unwrap();

    let mut found = with_key(&store, 1, shared).unwrap();
    found.sort_by_key(|t| t.track_id);
    let mut expected: Vec<KeyedTrack> = ones[..2]
        .iter()
        .zip(&one_ids)
        .map(|(rec, &track_id)| KeyedTrack {
            track_id,
            root: roots[0].clone(),
            path: rec.path.strip_prefix(&roots[0]).unwrap().to_path_buf(),
            size: rec.size,
            mtime_ms: rec.mtime_ms,
            missing: track_id == one_ids[1],
            album: rec.tags.album.clone(),
            disc: rec.tags.disc_number.unwrap_or(0),
            track_number: rec.tags.track_number,
            title: rec.display_title(),
        })
        .collect();
    expected.sort_by_key(|t| t.track_id);
    assert_eq!(found, expected);

    let two_ids = ids(&store, 2);
    let theirs_found = with_key(&store, 2, shared).unwrap();
    assert_eq!(theirs_found.len(), 1);
    assert_eq!((theirs_found[0].track_id, &theirs_found[0].root), (two_ids[0], &roots[1]));
    assert_eq!(with_key(&store, 1, theirs).unwrap(), []);
    assert_eq!(with_key(&store, 2, own).unwrap(), []);
    assert_eq!(with_key(&store, 3, shared).unwrap(), []);
}

/// A holder whose root is no longer one of the library's active roots is left out: the scanner
/// could not reach its file.
#[test]
fn with_key_leaves_out_a_removed_root() {
    let (_dir, roots, store) = store(&["one"]);
    store.apply(1, Batch { upserts: keyed(&roots[0], &[key(1)]), ..Batch::default() }).unwrap();
    assert_eq!(with_key(&store, 1, key(1)).unwrap().len(), 1);
    store
        .db()
        .write_blocking(|tx| tx.execute("UPDATE library_roots SET removed_at = 1", []))
        .unwrap();
    store.refresh_roots().unwrap();
    assert_eq!(with_key(&store, 1, key(1)).unwrap(), []);
}

/// A missing holder that an exact copy absorbed is left out, and comes back by its own path only;
/// one a fingerprint match absorbed is still a candidate, as is either once it names no survivor.
#[test]
fn with_key_leaves_out_a_track_an_exact_copy_absorbed() {
    let (_dir, roots, store) = store(&["one"]);
    store
        .apply(1, Batch { upserts: keyed(&roots[0], &[key(1), key(1)]), ..Batch::default() })
        .unwrap();
    let [absorbed, survivor] = ids(&store, 1)[..] else { panic!("two tracks") };
    store.apply(1, Batch { missing: vec![absorbed], ..Batch::default() }).unwrap();
    let holders = |exact: Option<bool>| {
        store
            .db()
            .write_blocking(move |tx| {
                tx.execute(
                    "UPDATE tracks SET replaced_by = iif(?2 IS NULL, NULL, ?3), \
                     replaced_exact = coalesce(?2, 0) WHERE id = ?1",
                    params![absorbed, exact, survivor],
                )
            })
            .unwrap();
        let mut found: Vec<TrackId> =
            with_key(&store, 1, key(1)).unwrap().into_iter().map(|t| t.track_id).collect();
        found.sort_unstable();
        found
    };
    let mut both = vec![absorbed, survivor];
    both.sort_unstable();
    assert_eq!(holders(Some(true)), [survivor]);
    assert_eq!(holders(Some(false)), both);
    assert_eq!(holders(None), both);
}

/// The steps of the plan for the key probe.
fn plan(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    conn.prepare(&format!("EXPLAIN QUERY PLAN {WITH_KEY}"))?
        .query_map(params![1, key(1).as_bytes().as_slice()], |row| row.get(3))?
        .collect()
}

/// The probe seeks `tracks_by_audio_key` on both columns, before the library is large enough for
/// statistics and after they are gathered: nothing is scanned and nothing sorted.
#[test]
fn with_key_uses_its_index() {
    let (_dir, roots, store) = store(&["one"]);
    let before = store.db().read_blocking(plan).unwrap();
    let keys: Vec<AudioKey> = (0..200).map(|n| key(n / 2)).collect();
    scale::fill(&store, 1, keyed(&roots[0], &keys).into_iter());
    let after = store
        .db()
        .write_blocking(|tx| {
            tx.execute_batch("ANALYZE")?;
            plan(tx)
        })
        .unwrap();
    for steps in [before, after] {
        assert_eq!(
            steps,
            ["SEARCH tracks USING INDEX tracks_by_audio_key (library_id=? AND audio_key=?)"]
        );
    }
}

/// How many tracks the probe's library holds: `BENCH_TRACKS`, as the benchmarks take it
/// ([`scale::size`]), or 5,000, which a probe reading the library would take some 25,000 steps
/// over.
fn probed_size() -> usize {
    std::env::var("BENCH_TRACKS").map_or(5_000, |_| scale::size())
}

/// The tracks of library 1 holding `key`, and how many virtual-machine steps SQLite took finding
/// them, counted by a progress handler called at every step on the writer, as the batch-cost tests
/// count them (`db/tests/store/growth.rs`). The probe runs once first, so the count leaves out
/// preparing it.
fn probe(store: &SqliteStore, key: AudioKey) -> (usize, u64) {
    let db = store.db();
    db.write_blocking(move |tx| holders(tx, 1, key).map(drop)).unwrap();
    let steps = Arc::new(AtomicU64::new(0));
    let counter = steps.clone();
    let count = move || {
        counter.fetch_add(1, Ordering::Relaxed);
        false
    };
    on_writer(db, move |conn| conn.progress_handler(1, Some(count)));
    let found = db.write_blocking(move |tx| holders(tx, 1, key)).unwrap();
    on_writer(db, |conn| conn.progress_handler(0, None::<fn() -> bool>));
    (found.len(), steps.load(Ordering::Relaxed))
}

/// Runs `f` on the writer's connection itself, outside a transaction, which setting a progress
/// handler needs.
fn on_writer(
    db: &Database,
    f: impl FnOnce(&mut Connection) -> rusqlite::Result<()> + Send + 'static,
) {
    queue(&db.writer, f).unwrap().blocking_recv().unwrap().unwrap();
}

/// A scan probes once per file it reads, so each of a batch's files, spread through a large
/// library, and a file whose key no track holds, costs under 150 steps, its transaction's
/// included, however large the library: a probe reading the library would take steps for every
/// track. Run it at scale with
/// `BENCH_TRACKS=500000 cargo test --release -p jewelcase-server the_key_probe_keeps_a_batch_cheap`.
#[test]
fn the_key_probe_keeps_a_batch_cheap() {
    const PER_FILE: u64 = 150;
    let tracks = probed_size();
    let (_dir, roots, store) = store(&["one"]);
    let keyed = scale::records(&roots[0], tracks).zip(0..).map(|(rec, n)| TrackRecord {
        audio_key: Some(key(n)),
        audio_key_version: AUDIO_KEY_VERSION,
        ..rec
    });
    scale::fill(&store, 1, keyed);

    let batch = ScanOptions::default().batch_size;
    for file in 0..batch {
        let held = ((tracks - 1) * file / (batch - 1)) as u64;
        let (found, steps) = probe(&store, key(held));
        assert_eq!(found, 1, "track {held}");
        assert!(steps <= PER_FILE, "track {held}: {steps} steps");
    }
    let (found, steps) = probe(&store, key(u64::MAX));
    assert_eq!(found, 0);
    assert!(steps <= PER_FILE, "a key no track holds: {steps} steps");
}
