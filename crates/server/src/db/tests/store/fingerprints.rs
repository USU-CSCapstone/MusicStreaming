//! A track's fingerprint: stored by its analysis, kept while the track keeps its analysis, and
//! dropped with it (`design/identity.md` §1, §2).

use std::fs;
use std::path::Path;
use std::sync::Arc;

use jewelcase_ffmpeg::{Config, Ffmpeg};
use jewelcase_scanner::testing::{self, ItemKey};
use jewelcase_scanner::*;

use super::{make, retag, scalar};
use crate::db::store::SqliteStore;

/// The only track's fingerprint row: its library, analyzer version and blob.
fn stored(store: &SqliteStore) -> Option<(i64, i64, Vec<u8>)> {
    store
        .db()
        .read_blocking(|conn| {
            use rusqlite::OptionalExtension;
            conn.query_row(
                "SELECT library_id, analyzer_version, fingerprint FROM track_fingerprints",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
        })
        .unwrap()
}

/// The values a stored blob holds, read as little-endian.
fn values(blob: &[u8]) -> Vec<u32> {
    let (whole, rest) = blob.as_chunks::<4>();
    assert!(rest.is_empty(), "whole values");
    whole.iter().map(|&bytes| u32::from_le_bytes(bytes)).collect()
}

/// A result from analyzer `version` that measured a loudness, a waveform and an audio hash, with
/// `fingerprint`, as the analysis gives a track it decoded.
fn result(version: u32, fingerprint: &[u32]) -> AnalysisResult {
    AnalysisResult {
        integrated_lufs: Some(-10.0),
        true_peak_dbtp: Some(-1.0),
        waveform: vec![1, 1],
        audio_hash: Some([1; 32]),
        fingerprint: fingerprint.to_vec(),
        ..AnalysisResult::empty(version)
    }
}

/// An album of one track under `A/X` scanned into a fresh store, with the store, library and
/// the track's file.
fn scanned_track() -> (tempfile::TempDir, SqliteStore, LibraryConfig, std::path::PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    testing::make_album(&root, "A", "X", 1);
    let store = make(&root);
    let lib = testing::library(&root);
    testing::scan_library(&store, &lib);
    (tmp, store, lib, root.join("A/X/01 - Track 1.wav"))
}

/// Stores `result` on the only track, putting it back in the queue first.
fn store_result(store: &SqliteStore, lib: &LibraryConfig, result: AnalysisResult) {
    let requeue = "UPDATE tracks SET analyzer_version = 0";
    store.db().write_blocking(move |tx| tx.execute(requeue, [])).unwrap();
    let (track, _) = store.next_unanalyzed(lib.id, ANALYZER_VERSION, 1).unwrap().remove(0);
    store.store_analysis(lib.id, track, result).unwrap();
}

/// Whether the track at `path` is queued for analysis.
fn queued(store: &SqliteStore, lib: &LibraryConfig, path: &Path) -> bool {
    let queue = store.next_unanalyzed(lib.id, ANALYZER_VERSION, 10).unwrap();
    queue.iter().any(|(_, file)| file.path == path)
}

/// Library `lib`'s `identity_changed_at`, after which it is set to 0.
fn take_stamp(store: &SqliteStore, lib: LibraryId) -> i64 {
    store
        .db()
        .write_blocking(move |tx| {
            let at = tx.query_row(
                "SELECT identity_changed_at FROM libraries WHERE id = ?1",
                [lib],
                |r| r.get(0),
            )?;
            tx.execute("UPDATE libraries SET identity_changed_at = 0 WHERE id = ?1", [lib])?;
            Ok(at)
        })
        .unwrap()
}

/// Analysing 20 s of music stores its fingerprint beside the track, at the current analyzer
/// version, in its library: about 8 values a second, as little-endian values, the very ones the
/// analysis gave. The sink caps the span at 120 s, as the scanner's analysis tests show, and the
/// store keeps what it is given.
#[test]
fn analysis_stores_a_fingerprint() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let path = root.join("A/X/01.wav");
    testing::write_music_wav(&path, 1, 20.0);
    let store = Arc::new(make(&root));
    let lib = testing::library(&root);
    testing::scan_library(store.as_ref(), &lib);
    let analyzer = Analyzer::new(Ffmpeg::new(Config::default()).unwrap(), store.clone());
    assert_eq!(analyzer.run_once(lib.id, 10, &Stop::never()).done, 1);

    let (library_id, version, blob) = stored(&store).expect("a fingerprint");
    assert_eq!((library_id, version), (lib.id, i64::from(ANALYZER_VERSION)));
    let held = values(&blob);
    let per_second = held.len() as f32 / 20.0;
    assert!((7.0..=8.5).contains(&per_second), "{} values", held.len());
    let analysed = analyzer.analyze_file(&path, &Stop::never()).unwrap().fingerprint;
    assert_eq!(held, analysed, "the analysis's values, little-endian");
}

/// Audio under 3 s stores no fingerprint, and its analysis is stored as done all the same: it is
/// not picked again. The analysis half is `short_audio_has_no_fingerprint` in the scanner's
/// analysis tests.
#[test]
fn short_audio_stores_no_fingerprint_and_is_not_retried() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    testing::write_music_wav(&root.join("A/X/01.wav"), 1, 2.9);
    let store = Arc::new(make(&root));
    let lib = testing::library(&root);
    testing::scan_library(store.as_ref(), &lib);
    let analyzer = Analyzer::new(Ffmpeg::new(Config::default()).unwrap(), store.clone());
    assert_eq!(analyzer.run_once(lib.id, 10, &Stop::never()).done, 1);

    assert_eq!(stored(&store), None);
    assert_eq!(
        scalar::<i64>(&store, "SELECT analyzer_version FROM tracks"),
        Some(i64::from(ANALYZER_VERSION))
    );
    assert!(scalar::<Option<f64>>(&store, "SELECT loudness_lufs FROM tracks").flatten().is_some());
    assert!(store.next_unanalyzed(lib.id, ANALYZER_VERSION, 10).unwrap().is_empty());
    assert_eq!(analyzer.run_once(lib.id, 10, &Stop::never()).done, 0, "not retried");
}

/// A file found with other audio loses its fingerprint with the rest of its analysis, and is
/// queued to be analysed again.
#[test]
fn changed_audio_drops_its_fingerprint() {
    let (_tmp, store, lib, path) = scanned_track();
    store_result(&store, &lib, result(ANALYZER_VERSION, &[1, 2, 3]));
    assert!(stored(&store).is_some());

    testing::replace_audio(&path, "Track 1");
    assert_eq!(testing::scan_library(&store, &lib).progress.updated, 1);
    assert_eq!(stored(&store), None);
    assert!(queued(&store, &lib, &path));
}

/// A retag, whose title changed with the audio key the same, keeps the fingerprint as it was, at
/// its version, and queues nothing.
#[test]
fn a_retag_keeps_its_fingerprint() {
    let (_tmp, store, lib, path) = scanned_track();
    store_result(&store, &lib, result(ANALYZER_VERSION, &[1, 2, 3]));
    let before = stored(&store).expect("a fingerprint");

    let root = lib.roots[0].clone();
    let items =
        [(ItemKey::TrackTitle, "Renamed"), (ItemKey::TrackArtist, "A"), (ItemKey::AlbumTitle, "X")];
    retag(&root, "A/X/01 - Track 1.wav", &items);
    assert_eq!(testing::scan_library(&store, &lib).progress.updated, 1);
    assert_eq!(scalar::<String>(&store, "SELECT title FROM tracks").unwrap(), "Renamed");
    assert_eq!(stored(&store), Some(before));
    assert!(!queued(&store, &lib, &path));
}

/// A track whose file goes missing keeps its fingerprint, and still holds it when the file is
/// back. The row goes with its track.
#[test]
fn a_missing_track_keeps_its_fingerprint() {
    let (tmp, store, lib, path) = scanned_track();
    store_result(&store, &lib, result(ANALYZER_VERSION, &[1, 2, 3]));
    let before = stored(&store).expect("a fingerprint");

    let away = tmp.path().join("away.wav");
    fs::rename(&path, &away).unwrap();
    testing::scan_library(&store, &lib);
    assert_eq!(scalar::<bool>(&store, "SELECT missing_since IS NOT NULL FROM tracks"), Some(true));
    assert_eq!(stored(&store), Some(before.clone()));

    fs::rename(&away, &path).unwrap();
    testing::scan_library(&store, &lib);
    assert_eq!(scalar::<bool>(&store, "SELECT missing_since IS NOT NULL FROM tracks"), Some(false));
    assert_eq!(stored(&store), Some(before));

    store.db().write_blocking(|tx| tx.execute("DELETE FROM tracks", [])).unwrap();
    assert_eq!(stored(&store), None, "the row cascades with its track");
}

/// A stored analysis stamps its library's `identity_changed_at` when the fingerprint row changed:
/// one stored where there was none, under another version, with other values, or removed. The
/// same fingerprint stored again, or none where there was none, leaves it alone, and so does an
/// analysis that changes everything else.
#[test]
fn a_changed_fingerprint_stamps_its_library_and_the_same_one_does_not() {
    let (_tmp, store, lib, _) = scanned_track();
    take_stamp(&store, lib.id);
    let older = ANALYZER_VERSION - 1;
    let stamps = |result: AnalysisResult, what: &str| {
        store_result(&store, &lib, result);
        (take_stamp(&store, lib.id) > 0, what.to_owned())
    };
    let steps = [
        stamps(AnalysisResult::empty(ANALYZER_VERSION), "none where there was none"),
        stamps(result(older, &[1, 2, 3]), "a first one"),
        stamps(result(ANALYZER_VERSION, &[1, 2, 3]), "another version"),
        stamps(result(ANALYZER_VERSION, &[1, 2, 3]), "the same again"),
        stamps(
            AnalysisResult { integrated_lufs: Some(-3.0), ..result(ANALYZER_VERSION, &[1, 2, 3]) },
            "the same with another loudness",
        ),
        stamps(result(ANALYZER_VERSION, &[1, 2, 4]), "other values"),
        stamps(AnalysisResult::empty(ANALYZER_VERSION), "removed"),
        stamps(AnalysisResult::empty(ANALYZER_VERSION), "none again"),
    ];
    let expected = [false, true, true, false, false, true, true, false];
    for ((stamped, what), want) in steps.iter().zip(expected) {
        assert_eq!(*stamped, want, "{what}");
    }
    assert_eq!(stored(&store), None);
}

/// A changed fingerprint raises a stamp that is ahead of the clock by one, so it always rises.
#[test]
fn a_changed_fingerprint_raises_a_stamp_ahead_of_the_clock() {
    let (_tmp, store, lib, _) = scanned_track();
    let future = i64::MAX / 2;
    let id = lib.id;
    store
        .db()
        .write_blocking(move |tx| {
            tx.execute("UPDATE libraries SET identity_changed_at = ?2 WHERE id = ?1", [id, future])
        })
        .unwrap();
    store_result(&store, &lib, result(ANALYZER_VERSION, &[1, 2, 3]));
    assert_eq!(take_stamp(&store, lib.id), future + 1);
}
