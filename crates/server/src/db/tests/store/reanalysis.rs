//! What a rescan leaves of a track's analysis: its loudness and peak, its waveform, and the
//! loudness of its album.

use std::fs;

use jewelcase_scanner::*;

use super::{make, scalar};
use crate::db::store::SqliteStore;

/// One track's stored analysis: its path, analyzer version, loudness, peak, and whether it has
/// a waveform.
type Stored = (String, i64, Option<f64>, Option<f64>, bool);

/// Every track's stored analysis, by path.
fn analysis(store: &SqliteStore) -> Vec<Stored> {
    store
        .db()
        .read_blocking(|conn| {
            conn.prepare(
                "SELECT path, analyzer_version, loudness_lufs, peak_dbtp, \
                 EXISTS (SELECT 1 FROM track_waveforms w WHERE w.track_id = t.id) \
                 FROM tracks t ORDER BY path",
            )?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?
            .collect()
        })
        .unwrap()
}

/// The album's loudness, rounded to a tenth of a LUFS.
fn album_lufs(store: &SqliteStore) -> Option<f64> {
    scalar::<Option<f64>>(store, "SELECT loudness_lufs FROM albums WHERE title = 'X'")
        .unwrap()
        .map(|l| (l * 10.0).round() / 10.0)
}

/// Every track's audio hash and audio revision, by path.
fn revisions(store: &SqliteStore) -> Vec<(Option<Vec<u8>>, i64)> {
    store
        .db()
        .read_blocking(|conn| {
            conn.prepare("SELECT audio_hash, audio_rev FROM tracks ORDER BY path")?
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect()
        })
        .unwrap()
}

/// A measured result whose audio hash is `byte` repeated.
fn hashed(byte: u8) -> AnalysisResult {
    AnalysisResult { audio_hash: Some([byte; 32]), ..measured(-10.0) }
}

/// Puts every track back at analyzer version 1, as a release with a newer analyzer finds them.
fn age_analysis(store: &SqliteStore) {
    let aged = "UPDATE tracks SET analyzer_version = 1";
    store.db().write_blocking(move |tx| tx.execute(aged, [])).unwrap();
}

/// A result that measured `lufs`, a peak of -1 dBTP, and a waveform.
fn measured(lufs: f64) -> AnalysisResult {
    AnalysisResult {
        integrated_lufs: Some(lufs),
        true_peak_dbtp: Some(-1.0),
        waveform: vec![1, 1],
        ..AnalysisResult::empty(ANALYZER_VERSION)
    }
}

#[test]
fn replaced_audio_loses_its_analysis_and_a_lyrics_file_keeps_it() {
    let (_tmp, store, lib, root) = scanned_album(2);
    let (one, two) = (root.join("A/X/01 - Track 1.wav"), root.join("A/X/02 - Track 2.wav"));
    for (track, file) in store.next_unanalyzed(lib.id, ANALYZER_VERSION, 2).unwrap() {
        let lufs = if file.path == one { -10.0 } else { -20.0 };
        store.store_analysis(lib.id, track, measured(lufs)).unwrap();
    }
    let version = i64::from(ANALYZER_VERSION);
    let analyzed = |path: &str, lufs| (path.to_owned(), version, Some(lufs), Some(-1.0), true);
    let first = analyzed("A/X/01 - Track 1.wav", -10.0);
    assert_eq!(analysis(&store), [first.clone(), analyzed("A/X/02 - Track 2.wav", -20.0)]);
    assert_eq!(album_lufs(&store), Some(-12.6));

    fs::write(one.with_extension("lrc"), "[00:01.00]hello\n").unwrap();
    assert_eq!(testing::scan_library(&store, &lib).progress.updated, 1);
    assert_eq!(analysis(&store), [first.clone(), analyzed("A/X/02 - Track 2.wav", -20.0)]);

    testing::replace_audio(&two, "Track 2");
    assert_eq!(testing::scan_library(&store, &lib).progress.updated, 1);
    let reset = ("A/X/02 - Track 2.wav".to_owned(), 0, None, None, false);
    assert_eq!(analysis(&store), [first, reset]);
    assert_eq!(album_lufs(&store), Some(-10.0), "the album is as loud as its analyzed track");
}

/// A result for audio replaced and rescanned during its decode measured the old audio: it
/// writes neither loudness nor waveform, and the track stays queued.
#[test]
fn a_result_for_replaced_audio_writes_nothing() {
    let (_tmp, store, lib, _) = scanned_album(1);
    let (picked, file) = store.next_unanalyzed(lib.id, ANALYZER_VERSION, 1).unwrap().remove(0);

    testing::replace_audio(&file.path, "Track 1");
    assert_eq!(testing::scan_library(&store, &lib).progress.updated, 1);
    assert_eq!(revisions(&store), [(None, 1)], "replaced before its first analysis");
    let before = extras_rev(&store);
    store.store_analysis(lib.id, picked, hashed(1)).unwrap();
    assert_eq!(extras_rev(&store), before, "no raise, no feed entry");
    assert_eq!(analysis(&store), [("A/X/01 - Track 1.wav".to_owned(), 0, None, None, false)]);
    assert_eq!(revisions(&store), [(None, 1)]);
    assert_eq!(store.next_unanalyzed(lib.id, ANALYZER_VERSION, 10).unwrap().len(), 1);
}

/// A first analysis stores its hash and raises nothing, and a newer analyzer's replaces the hash
/// and raises nothing either.
#[test]
fn a_first_analysis_and_a_newer_analyzers_raise_nothing() {
    let (_tmp, store, lib, _) = scanned_album(1);
    let pick = || store.next_unanalyzed(lib.id, ANALYZER_VERSION, 1).unwrap().remove(0).0;
    store.store_analysis(lib.id, pick(), hashed(1)).unwrap();
    assert_eq!(revisions(&store), [(Some(vec![1; 32]), 0)]);

    age_analysis(&store);
    store.store_analysis(lib.id, pick(), hashed(2)).unwrap();
    assert_eq!(revisions(&store), [(Some(vec![2; 32]), 0)]);
}

/// A file found changed keeps its hash, and the analysis that follows raises the revision once
/// when its hash differs (replaced audio) and not when it is the same (a retag). A newer
/// analyzer's result after that raises nothing more, and neither does an empty result for a file
/// judged broken after it changed, which drops the hash.
#[test]
fn a_changed_file_raises_the_revision_only_when_its_hash_differs() {
    let (_tmp, store, lib, root) = scanned_album(2);
    for (track, _) in store.next_unanalyzed(lib.id, ANALYZER_VERSION, 2).unwrap() {
        store.store_analysis(lib.id, track, hashed(1)).unwrap();
    }
    let (one, two) = (root.join("A/X/01 - Track 1.wav"), root.join("A/X/02 - Track 2.wav"));
    testing::replace_audio(&one, "Track 1");
    testing::tag_wav(&two, "Track Two", "A", "X");
    assert_eq!(testing::scan_library(&store, &lib).progress.updated, 2);
    let kept = Some(vec![1; 32]);
    assert_eq!(revisions(&store), [(kept.clone(), 0), (kept.clone(), 0)], "kept at the scan");

    for (track, file) in store.next_unanalyzed(lib.id, ANALYZER_VERSION, 2).unwrap() {
        let result = if file.path == one { hashed(2) } else { hashed(1) };
        store.store_analysis(lib.id, track, result).unwrap();
    }
    assert_eq!(revisions(&store), [(Some(vec![2; 32]), 1), (kept, 0)]);

    age_analysis(&store);
    for (track, _) in store.next_unanalyzed(lib.id, ANALYZER_VERSION, 2).unwrap() {
        store.store_analysis(lib.id, track, hashed(3)).unwrap();
    }
    assert_eq!(revisions(&store), [(Some(vec![3; 32]), 1), (Some(vec![3; 32]), 0)]);

    testing::replace_audio(&two, "Track Two");
    assert_eq!(testing::scan_library(&store, &lib).progress.updated, 1);
    let (track, _) = store.next_unanalyzed(lib.id, ANALYZER_VERSION, 1).unwrap().remove(0);
    store.store_analysis(lib.id, track, AnalysisResult::empty(ANALYZER_VERSION)).unwrap();
    assert_eq!(revisions(&store)[1], (None, 0), "a file judged broken raises nothing");
}

/// A file found changed with no hash to compare raises the revision at the scan: one never
/// analyzed, and one judged broken, whose result has no hash and raises nothing. The analysis
/// that follows raises nothing more.
#[test]
fn a_changed_file_without_a_hash_raises_the_revision_at_the_scan() {
    let (_tmp, store, lib, root) = scanned_album(2);
    let (one, two) = (root.join("A/X/01 - Track 1.wav"), root.join("A/X/02 - Track 2.wav"));
    for (track, file) in store.next_unanalyzed(lib.id, ANALYZER_VERSION, 2).unwrap() {
        if file.path == two {
            store.store_analysis(lib.id, track, AnalysisResult::empty(ANALYZER_VERSION)).unwrap();
        }
    }
    assert_eq!(revisions(&store), [(None, 0), (None, 0)]);

    testing::replace_audio(&one, "Track 1");
    testing::replace_audio(&two, "Track 2");
    assert_eq!(testing::scan_library(&store, &lib).progress.updated, 2);
    assert_eq!(revisions(&store), [(None, 1), (None, 1)]);

    for (track, _) in store.next_unanalyzed(lib.id, ANALYZER_VERSION, 2).unwrap() {
        store.store_analysis(lib.id, track, hashed(1)).unwrap();
    }
    assert_eq!(revisions(&store), [(Some(vec![1; 32]), 1), (Some(vec![1; 32]), 1)]);
}

/// Tracks analyzed by versions 1 and 2, whose waveforms this server does not read (linear values
/// in version 1, peaks beside RMS in version 2), and by version 3, which took no fingerprint, are
/// analyzed again.
#[test]
fn tracks_analyzed_by_versions_1_to_3_are_analyzed_again() {
    let (_tmp, store, lib, _) = scanned_album(3);
    let picked = store.next_unanalyzed(lib.id, ANALYZER_VERSION, 3).unwrap();
    assert_eq!(picked.len(), 3);
    for ((track, _), version) in picked.into_iter().zip([1, 2, 3]) {
        store.store_analysis(lib.id, track, AnalysisResult::empty(version)).unwrap();
    }
    assert_eq!(store.next_unanalyzed(lib.id, ANALYZER_VERSION, 10).unwrap().len(), 3);
}

/// A result with no waveform, as a file judged broken gets, deletes the waveform its track had.
#[test]
fn a_result_without_a_waveform_deletes_the_old_one() {
    let (_tmp, store, lib, _) = scanned_album(1);
    let pick = || store.next_unanalyzed(lib.id, ANALYZER_VERSION, 1).unwrap().remove(0).0;
    store.store_analysis(lib.id, pick(), measured(-9.0)).unwrap();
    assert!(analysis(&store)[0].4, "measured with a waveform");

    let requeue = "UPDATE tracks SET analyzer_version = 0";
    store.db().write_blocking(move |tx| tx.execute(requeue, [])).unwrap();
    store.store_analysis(lib.id, pick(), AnalysisResult::empty(ANALYZER_VERSION)).unwrap();
    let version = i64::from(ANALYZER_VERSION);
    assert_eq!(analysis(&store), [("A/X/01 - Track 1.wav".to_owned(), version, None, None, false)]);
}

/// An album of `n` tracks under `A/X` scanned into a fresh store, with the store, library and
/// root.
fn scanned_album(n: usize) -> (tempfile::TempDir, SqliteStore, LibraryConfig, std::path::PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    testing::make_album(&root, "A", "X", n);
    let store = make(&root);
    let lib = testing::library(&root);
    testing::scan_library(&store, &lib);
    (tmp, store, lib, root)
}

/// The only track's `extras_rev` and its position in the library feed.
fn extras_rev(store: &SqliteStore) -> (i64, i64) {
    let sql = "SELECT t.extras_rev, c.seq FROM tracks t JOIN library_changes c \
               ON c.entity_type = 'track' AND c.entity_id = t.id";
    store
        .db()
        .read_blocking(|conn| conn.query_row(sql, [], |r| Ok((r.get(0)?, r.get(1)?))))
        .unwrap()
}

/// A waveform stored where there was none raises the track's `extras_rev` once, the same bytes
/// stored again raise nothing, other bytes raise it, and an empty result removing the waveform
/// raises it again, each as a change to the track on the feed.
#[test]
fn a_waveform_raises_the_extras_revision_only_when_it_changes() {
    let (_tmp, store, lib, _) = scanned_album(1);
    let requeue = "UPDATE tracks SET analyzer_version = 0";
    let mut before = extras_rev(&store);
    let mut store_result = |result: AnalysisResult, raised: i64, what: &str| {
        store.db().write_blocking(move |tx| tx.execute(requeue, [])).unwrap();
        let (track, _) = store.next_unanalyzed(lib.id, ANALYZER_VERSION, 1).unwrap().remove(0);
        store.store_analysis(lib.id, track, result).unwrap();
        let after = extras_rev(&store);
        assert_eq!(after.0, before.0 + raised, "{what}");
        assert!(after.1 > before.1, "{what}: on the feed");
        before = after;
    };
    store_result(measured(-10.0), 1, "first analysis");
    store_result(measured(-9.0), 0, "the same waveform");
    store_result(AnalysisResult { waveform: vec![2, 3], ..measured(-9.0) }, 1, "other bytes");
    store_result(AnalysisResult::empty(ANALYZER_VERSION), 1, "removed");
    store_result(AnalysisResult::empty(ANALYZER_VERSION), 0, "none, none held");
}

/// A file change drops the waveform without raising `extras_rev`; the analysis after it does,
/// once.
#[test]
fn a_changed_file_raises_the_extras_revision_at_its_analysis_not_its_scan() {
    let (_tmp, store, lib, root) = scanned_album(1);
    let pick = || store.next_unanalyzed(lib.id, ANALYZER_VERSION, 1).unwrap().remove(0).0;
    store.store_analysis(lib.id, pick(), measured(-10.0)).unwrap();
    assert_eq!(extras_rev(&store).0, 1);

    testing::replace_audio(&root.join("A/X/01 - Track 1.wav"), "Track 1");
    assert_eq!(testing::scan_library(&store, &lib).progress.updated, 1);
    assert!(!analysis(&store)[0].4, "the waveform is gone");
    assert_eq!(extras_rev(&store).0, 1, "nothing at the scan");

    store.store_analysis(lib.id, pick(), measured(-10.0)).unwrap();
    assert_eq!(extras_rev(&store).0, 2, "once at the analysis");
}
