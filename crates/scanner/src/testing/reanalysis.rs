//! Scenarios for when a rescan keeps a track's analysis and when it queues the track again
//! (`design/scanning.md` §12).

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use super::{
    Factory, InspectStore, InspectTrack, ItemKey, PNG, library, live, make_album, scan_library,
    tag_wav, tag_wav_with_art, write_sine_wav,
};
use crate::analysis::{ANALYZER_VERSION, AnalysisResult};
use crate::audio_key::{AUDIO_KEY_VERSION, audio_key};
use crate::library::LibraryConfig;

/// An album of `n` tracks under `A/X`, scanned into a fresh store with every track analyzed and
/// its loudness measured, and the album's folder.
pub(super) fn analyzed_album<S: InspectStore>(
    make: Factory<S>,
    n: usize,
) -> (tempfile::TempDir, S, LibraryConfig, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    make_album(&root, "A", "X", n);
    let lib = library(&root);
    let store = make(&lib);
    scan_library(&store, &lib);
    for (track, _) in store.next_unanalyzed(lib.id, ANALYZER_VERSION, n).unwrap() {
        let measured = AnalysisResult {
            integrated_lufs: Some(-10.0),
            ..AnalysisResult::empty(ANALYZER_VERSION)
        };
        store.store_analysis(lib.id, track, measured).unwrap();
    }
    assert!(live(&store, &lib).iter().all(|t| t.measured));
    (tmp, store, lib, root.join("A/X"))
}

/// When `path` was last modified.
pub(super) fn modified(path: &Path) -> SystemTime {
    fs::metadata(path).unwrap().modified().unwrap()
}

/// Sets when `path` was last modified to `at`.
pub(super) fn set_modified(path: &Path, at: SystemTime) {
    fs::File::open(path).unwrap().set_modified(at).unwrap();
}

/// Replaces the audio of the track `make_album` made at `path`, titled `title`, with other audio
/// of the same length and tags, so only its modified time changes.
pub fn replace_audio(path: &Path, title: &str) {
    let at = modified(path) + Duration::from_secs(5);
    write_sine_wav(path, 880.0, 0.5, 0.2);
    tag_wav(path, title, "A", "X");
    set_modified(path, at);
}

/// A file whose size or modified time changed is queued for analysis again, since neither says
/// whether its audio or only its tags changed: replaced audio of the same length (the time
/// alone), tags rewritten with the time put back (the size alone), and a retag (both). An
/// untouched file keeps its result.
pub fn a_changed_file_is_analyzed_again<S: InspectStore>(make: Factory<S>) {
    let (_tmp, store, lib, dir) = analyzed_album(make, 4);
    let track = |i: usize| dir.join(format!("{i:02} - Track {i}.wav"));
    let size = |i: usize| fs::metadata(track(i)).unwrap().len();

    let size_1 = size(1);
    replace_audio(&track(1), "Track 1");
    assert_eq!(size(1), size_1, "the replaced audio is the same size");

    let (size_2, at_2) = (size(2), modified(&track(2)));
    tag_wav(&track(2), "Track Two", "A", "X");
    set_modified(&track(2), at_2);
    assert_ne!(size(2), size_2, "the retag changed the size");

    let at_3 = modified(&track(3)) + Duration::from_secs(5);
    tag_wav(&track(3), "Track Three", "A", "X");
    set_modified(&track(3), at_3);

    assert_eq!(scan_library(&store, &lib).progress.updated, 3);
    let analyzed: Vec<bool> = live(&store, &lib).iter().map(|t| t.analyzed).collect();
    assert_eq!(analyzed, [false, false, false, true]);
    let mut queued: Vec<PathBuf> = store
        .next_unanalyzed(lib.id, ANALYZER_VERSION, 10)
        .unwrap()
        .into_iter()
        .map(|(_, file)| file.path)
        .collect();
    queued.sort();
    assert_eq!(queued, [track(1), track(2), track(3)]);
}

/// A lyrics file written beside a track whose audio did not change, as a plugin does, keeps the
/// track's analysis: lyrics coming in must not queue the library for another decode.
pub fn a_lyrics_file_alone_keeps_the_analysis<S: InspectStore>(make: Factory<S>) {
    let (_tmp, store, lib, dir) = analyzed_album(make, 1);
    fs::write(dir.join("01 - Track 1.lrc"), "[00:01.00]hello\n").unwrap();

    assert_eq!(scan_library(&store, &lib).progress.updated, 1);
    let tracks = live(&store, &lib);
    assert!(tracks[0].has_lyrics && tracks[0].analyzed, "{tracks:?}");
    assert!(store.next_unanalyzed(lib.id, ANALYZER_VERSION, 10).unwrap().is_empty());
}

/// A result for a file changed and rescanned while it was being decoded is not stored, whether
/// its audio was replaced (the modified time alone) or its tags rewritten with the time put back
/// (the size alone): it measured the old file, so the track stays queued for the new.
pub fn a_result_for_replaced_audio_is_not_stored<S: InspectStore>(make: Factory<S>) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    make_album(&root, "A", "X", 2);
    let lib = library(&root);
    let store = make(&lib);
    scan_library(&store, &lib);
    let picked = store.next_unanalyzed(lib.id, ANALYZER_VERSION, 2).unwrap();
    let (one, two) = (root.join("A/X/01 - Track 1.wav"), root.join("A/X/02 - Track 2.wav"));

    replace_audio(&one, "Track 1");
    let at = modified(&two);
    tag_wav(&two, "Track Two", "A", "X");
    set_modified(&two, at);
    assert_eq!(scan_library(&store, &lib).progress.updated, 2);
    for (track, _) in picked {
        store.store_analysis(lib.id, track, AnalysisResult::empty(ANALYZER_VERSION)).unwrap();
    }
    assert!(live(&store, &lib).iter().all(|t| !t.analyzed));
    assert_eq!(store.next_unanalyzed(lib.id, ANALYZER_VERSION, 10).unwrap().len(), 2);
}

/// An unchanged file whose track holds no key, or one of an older version, is opened for its key
/// alone by the next scan: it writes no feed entry, and the track keeps its analysis and audio
/// revision. A file that cannot be read for a key stays as it was, at version 0, and is tried
/// again by the next scan; once every track holds the current version a scan writes nothing.
pub fn an_older_key_version_is_rekeyed_without_a_reread<S: InspectStore>(make: Factory<S>) {
    let (_tmp, store, lib, dir) = analyzed_album(make, 3);
    let before = live(&store, &lib);
    store.age_audio_keys(lib.id);
    assert!(live(&store, &lib).iter().all(|t| t.audio_key.is_none() && t.audio_key_version == 0));
    let head = store.feed_head(lib.id);

    // One of the files cannot be read for its key.
    let locked = dir.join("02 - Track 2.wav");
    let mode = |m| fs::set_permissions(&locked, fs::Permissions::from_mode(m)).unwrap();
    mode(0o000);
    let scan = scan_library(&store, &lib);
    assert_eq!((scan.progress.files_processed, scan.progress.updated), (2, 0));
    let tracks = live(&store, &lib);
    for track in &tracks {
        if track.path == locked {
            assert_eq!((track.audio_key, track.audio_key_version), (None, 0), "tried again later");
        } else {
            assert_eq!(track.audio_key, audio_key(&track.path).unwrap());
            assert_eq!(track.audio_key_version, AUDIO_KEY_VERSION);
        }
    }

    // It reads again: only that file is rekeyed, and then a scan opens nothing.
    mode(0o644);
    assert_eq!(scan_library(&store, &lib).progress.files_processed, 1);
    let tracks = live(&store, &lib);
    for track in &tracks {
        assert_eq!(track.audio_key, audio_key(&track.path).unwrap());
        assert_eq!(track.audio_key_version, AUDIO_KEY_VERSION);
    }
    assert_eq!(scan_library(&store, &lib).progress.files_processed, 0);

    // Nothing else changed.
    assert_eq!(store.feed_head(lib.id), head, "a rekey announces nothing");
    for (was, now) in before.iter().zip(&tracks) {
        let kept = |t: &crate::testing::InspectTrack| (t.analyzed, t.measured, t.audio_rev);
        assert_eq!(kept(was), kept(now), "{}", now.path.display());
        assert_eq!((&was.title, &was.tags), (&now.title, &now.tags));
    }
    assert!(store.next_unanalyzed(lib.id, ANALYZER_VERSION, 10).unwrap().is_empty());
}

/// An unchanged file that needs both its tags and its key read again has both done in one scan,
/// and one that cannot be opened is reported as it was before keys: a problem, with its key left
/// for the scan that reads it.
pub fn an_unchanged_file_is_reread_and_rekeyed_in_one_visit<S: InspectStore>(make: Factory<S>) {
    let (_tmp, store, lib, dir) = analyzed_album(make, 3);
    store.age_tag_reads(lib.id);
    store.age_audio_keys(lib.id);
    let locked = dir.join("02 - Track 2.wav");
    let mode = |m| fs::set_permissions(&locked, fs::Permissions::from_mode(m)).unwrap();
    mode(0o000);

    let scan = scan_library(&store, &lib);
    assert_eq!((scan.progress.files_processed, scan.progress.problems), (3, 1));
    let problems = store.inspect_problems(lib.id);
    assert_eq!(problems.iter().map(|p| &p.path).collect::<Vec<_>>(), [&locked]);
    for track in live(&store, &lib) {
        let keyed = track.path != locked;
        assert_eq!(track.audio_key.is_some(), keyed, "{}", track.path.display());
        assert_eq!(track.audio_key_version, if keyed { AUDIO_KEY_VERSION } else { 0 });
    }

    mode(0o644);
    assert_eq!(scan_library(&store, &lib).progress.files_processed, 1);
    assert!(store.inspect_problems(lib.id).is_empty());
    assert!(live(&store, &lib).iter().all(|t| t.audio_key_version == AUDIO_KEY_VERSION));
    assert_eq!(scan_library(&store, &lib).progress.files_processed, 0);
}

/// An album of three tracks under `A/X`, scanned, and every track given a measured result with
/// an audio hash, a loudness, a peak and a waveform, as the analysis queue leaves it.
fn measured_album<S: InspectStore>(
    make: Factory<S>,
) -> (tempfile::TempDir, S, LibraryConfig, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    make_album(&root, "A", "X", 3);
    let lib = library(&root);
    let store = make(&lib);
    scan_library(&store, &lib);
    measure_all(&store, &lib);
    let tracks = live(&store, &lib);
    assert!(tracks.iter().all(|t| t.measured && t.has_waveform && t.peak.is_some()));
    (tmp, store, lib, root.join("A/X"))
}

/// Gives every track of `lib` waiting for analysis a measured result with an audio hash, a
/// loudness, a peak and a waveform.
fn measure_all(store: &dyn InspectStore, lib: &LibraryConfig) {
    for (i, (track, _)) in
        store.next_unanalyzed(lib.id, ANALYZER_VERSION, 10).unwrap().into_iter().enumerate()
    {
        let result = AnalysisResult {
            integrated_lufs: Some(-10.0),
            true_peak_dbtp: Some(-1.5),
            waveform: vec![30; 16],
            audio_hash: Some([u8::try_from(i).unwrap() + 1; 32]),
            ..AnalysisResult::empty(ANALYZER_VERSION)
        };
        store.store_analysis(lib.id, track, result).unwrap();
    }
}

/// What a track keeps of its analysis: its analyzer version (whether it has one), loudness, peak
/// and waveform, and its album's loudness.
fn analysis_of(t: &InspectTrack) -> (bool, Option<f64>, Option<f64>, bool, Option<f64>) {
    (t.analyzed, t.loudness, t.peak, t.has_waveform, t.album_loudness)
}

/// The track at `path` among the library's live ones.
fn at(store: &dyn InspectStore, lib: &LibraryConfig, path: &Path) -> InspectTrack {
    live(store, lib).into_iter().find(|t| t.path == path).unwrap()
}

/// Whether `path` is queued for analysis.
fn queued(store: &dyn InspectStore, lib: &LibraryConfig, path: &Path) -> bool {
    let queue = store.next_unanalyzed(lib.id, ANALYZER_VERSION, 10).unwrap();
    queue.iter().any(|(_, file)| file.path == path)
}

/// Retags the track at `path` as `title`, leaving its audio: its size and mtime change.
fn retitle(path: &Path, title: &str) {
    let at = modified(path) + Duration::from_secs(5);
    tag_wav(path, title, "A", "X");
    set_modified(path, at);
}

/// A retag, whose title changed with the audio key the same, keeps the track's analyzer version,
/// loudness, peak and waveform, and its album its loudness; it is not queued for analysis.
pub fn a_retag_keeps_its_analysis<S: InspectStore>(make: Factory<S>) {
    let (_tmp, store, lib, dir) = measured_album(make);
    let path = dir.join("01 - Track 1.wav");
    let before = at(&store, &lib, &path);
    assert!(before.album_loudness.is_some());

    retitle(&path, "Renamed");
    assert_eq!(scan_library(&store, &lib).progress.updated, 1);
    let after = at(&store, &lib, &path);
    assert_eq!(after.title, "Renamed");
    assert_eq!(analysis_of(&after), analysis_of(&before));
    assert!(store.next_unanalyzed(lib.id, ANALYZER_VERSION, 10).unwrap().is_empty());
}

/// That retag leaves the track's audio and extras revisions alone, so no device fetches the file
/// again.
pub fn a_retag_does_not_raise_the_audio_revision<S: InspectStore>(make: Factory<S>) {
    let (_tmp, store, lib, dir) = measured_album(make);
    let path = dir.join("01 - Track 1.wav");
    let before = at(&store, &lib, &path);

    retitle(&path, "Renamed");
    scan_library(&store, &lib);
    let after = at(&store, &lib, &path);
    assert_eq!(after.title, "Renamed");
    assert_eq!((after.audio_rev, after.extras_rev), (before.audio_rev, before.extras_rev));
}

/// Asserts that the track at `path` has lost its analysis and is queued for another.
fn assert_analysed_again(store: &dyn InspectStore, lib: &LibraryConfig, path: &Path, case: &str) {
    let track = at(store, lib, path);
    assert!(
        !track.analyzed && track.loudness.is_none() && track.peak.is_none() && !track.has_waveform,
        "{case}: {track:?}"
    );
    assert!(queued(store, lib, path), "{case}: queued");
}

/// A file whose audio changed, or whose key is absent on either side, or whose stored result
/// holds a loudness and no audio hash, loses its analysis when its file changes with its title.
pub fn changed_audio_is_analysed_again<S: InspectStore>(make: Factory<S>) {
    let file = |dir: &Path| dir.join("01 - Track 1.wav");

    // The key changed.
    let (_tmp, store, lib, dir) = measured_album(make);
    super::reanalysis::replace_audio(&file(&dir), "Renamed");
    scan_library(&store, &lib);
    assert_analysed_again(&store, &lib, &file(&dir), "the key changed");

    // The key is absent on the old side.
    let (_tmp, store, lib, dir) = measured_album(make);
    store.age_audio_keys(lib.id);
    retitle(&file(&dir), "Renamed");
    scan_library(&store, &lib);
    assert_analysed_again(&store, &lib, &file(&dir), "the key is absent on the old side");

    // The key is absent on the new side: a WAV whose first `data` chunk is empty, which the key
    // takes for no audio, though the file reads.
    let (_tmp, store, lib, dir) = measured_album(make);
    retitle(&file(&dir), "Renamed");
    let bytes = fs::read(file(&dir)).unwrap();
    let (head, rest) = bytes.split_at(36);
    let mut bytes = [head, b"data\0\0\0\0", rest].concat();
    let riff = u32::try_from(bytes.len() - 8).unwrap().to_le_bytes();
    bytes[4..8].copy_from_slice(&riff);
    let at_time = modified(&file(&dir)) + Duration::from_secs(5);
    fs::write(file(&dir), bytes).unwrap();
    set_modified(&file(&dir), at_time);
    let scan = scan_library(&store, &lib);
    assert_eq!(scan.progress.updated, 1, "{:?}", store.inspect_problems(lib.id));
    assert!(at(&store, &lib, &file(&dir)).audio_key.is_none(), "the new key is absent");
    assert_analysed_again(&store, &lib, &file(&dir), "the key is absent on the new side");

    // The row holds a loudness and no audio hash, as one analysed before audio hashes does.
    let (_tmp, store, lib, dir) = analyzed_album(make, 1);
    retitle(&file(&dir), "Renamed");
    scan_library(&store, &lib);
    assert_analysed_again(&store, &lib, &file(&dir), "a loudness and no audio hash");
}

/// A track whose stored analysis failed, an empty result with no audio hash, is queued again when
/// its file changes, though its key is the same.
pub fn a_failed_analysis_is_retried_on_change<S: InspectStore>(make: Factory<S>) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    make_album(&root, "A", "X", 1);
    let lib = library(&root);
    let store = make(&lib);
    scan_library(&store, &lib);
    for (track, _) in store.next_unanalyzed(lib.id, ANALYZER_VERSION, 1).unwrap() {
        store.store_analysis(lib.id, track, AnalysisResult::empty(ANALYZER_VERSION)).unwrap();
    }
    let path = root.join("A/X/01 - Track 1.wav");
    assert!(at(&store, &lib, &path).analyzed);
    assert!(!queued(&store, &lib, &path));

    retitle(&path, "Renamed");
    scan_library(&store, &lib);
    assert!(at(&store, &lib, &path).audio_key.is_some());
    assert!(queued(&store, &lib, &path), "queued again");
    assert!(!at(&store, &lib, &path).analyzed);
}

/// A file whose size or mtime changed with its key and its tags the same, or with only its cover
/// or a sidecar changed, was not retagged, so it is analysed again.
pub fn a_change_that_is_not_a_retag_is_analysed_again<S: InspectStore>(make: Factory<S>) {
    let file = |dir: &Path| dir.join("01 - Track 1.wav");
    let items =
        [(ItemKey::TrackTitle, "Track 1"), (ItemKey::TrackArtist, "A"), (ItemKey::AlbumTitle, "X")];

    // Its mtime alone.
    let (_tmp, store, lib, dir) = measured_album(make);
    set_modified(&file(&dir), modified(&file(&dir)) + Duration::from_secs(5));
    scan_library(&store, &lib);
    assert_analysed_again(&store, &lib, &file(&dir), "the mtime alone");

    // Only its cover, which changes its size.
    let (_tmp, store, lib, dir) = measured_album(make);
    let at_time = modified(&file(&dir)) + Duration::from_secs(5);
    tag_wav_with_art(&file(&dir), &items, PNG);
    set_modified(&file(&dir), at_time);
    scan_library(&store, &lib);
    assert_analysed_again(&store, &lib, &file(&dir), "only the cover");

    // Only a sidecar, written as the file's mtime moves.
    let (_tmp, store, lib, dir) = measured_album(make);
    fs::write(dir.join("cover.png"), PNG).unwrap();
    set_modified(&file(&dir), modified(&file(&dir)) + Duration::from_secs(5));
    scan_library(&store, &lib);
    assert_analysed_again(&store, &lib, &file(&dir), "only a sidecar");
}
