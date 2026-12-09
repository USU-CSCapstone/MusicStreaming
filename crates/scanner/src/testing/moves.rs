//! Scenarios for track identity across moves, copies and replacements (`design/scanning.md` §6,
//! `design/identity.md` §1).

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use super::casefold::Casefold;
use super::scan::{Stops, batches_of, new_scan, run};
use super::{
    Factory, Hooked, InspectStore, InspectTrack, encode, library, live, make_album, scan_library,
    scan_once, scan_through, tag_wav, write_sine_wav,
};
use crate::audio_key::{AudioKey, audio_key};
use crate::library::LibraryConfig;
use crate::scan::{Disk, Files, Scan, ScanContext, ScanState, Trigger, run_scan};
use crate::scope::{Depth, Scope};
use crate::store::{Batch, Store};
use crate::track::TrackId;

/// The one track [`rescan_after`] indexes, relative to the library root.
const TRACK: &str = "A/X/01 - Track 1.wav";
/// Where the move, copy and replace scenarios put a file.
const ELSEWHERE: &str = "B/Y/01 - Track 1.wav";
/// Where a scenario keeps a copy of [`TRACK`] beside it, walked after it.
const KEPT: &str = "A/X/01 - Track 1.zold.wav";
/// Where a scenario keeps a copy of [`TRACK`] beside it, walked before it.
const KEPT_FIRST: &str = "A/X/00 - Track 1.wav";

/// Index one track at [`TRACK`], apply `change` to the library root, and scan again.
/// Returns the track as first indexed, the second scan, every track after it, missing
/// ones included, and the tracks the second scan announced in the feed.
fn rescan_after<S: InspectStore>(
    make: Factory<S>,
    change: impl FnOnce(&Path),
) -> (InspectTrack, Scan, Vec<InspectTrack>, Vec<TrackId>) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    make_album(&root, "A", "X", 1);
    let lib = library(&root);
    let store = make(&lib);
    scan_library(&store, &lib);
    let before = live(&store, &lib)[0].clone();
    let head = store.feed_head(lib.id);
    change(&root);
    let scan = scan_library(&store, &lib);
    (before, scan, store.inspect_tracks(lib.id), store.feed_tracks_after(lib.id, head))
}

/// Move [`TRACK`] under `root` to [`ELSEWHERE`], returning its new path.
fn move_track(root: &Path) -> PathBuf {
    let moved = root.join(ELSEWHERE);
    fs::create_dir_all(moved.parent().unwrap()).unwrap();
    fs::rename(root.join(TRACK), &moved).unwrap();
    moved
}

/// Assert that `scan` found `before` again at [`ELSEWHERE`], adding and losing nothing,
/// and return it as it is now.
fn assert_found_moved<'a>(
    before: &InspectTrack,
    scan: &Scan,
    tracks: &'a [InspectTrack],
) -> &'a InspectTrack {
    assert_eq!(scan.progress.added, 0);
    assert_eq!(scan.progress.missing, 0);
    let [after] = tracks else { panic!("one track, not {tracks:?}") };
    assert!(!after.missing);
    assert!(after.path.ends_with(ELSEWHERE), "{:?}", after.path);
    assert_eq!(after.id, before.id);
    after
}

/// A file moved to another folder is the same track in its new place
/// (`requirements/scanning.md` §6).
pub fn move_keeps_identity<S: InspectStore>(make: Factory<S>) {
    let (before, scan, tracks, announced) = rescan_after(make, |root| {
        move_track(root);
    });
    assert_found_moved(&before, &scan, &tracks);
    assert!(announced.iter().all(|id| *id == before.id), "{announced:?}");
}

/// A file both moved and retagged before the next scan is still the same track, with
/// its new tags (`requirements/scanning.md` §6). The new title changes the file's size, so
/// matching on size alone does not pass.
pub fn move_and_retag_keeps_identity<S: InspectStore>(make: Factory<S>) {
    const TITLE: &str = "A title much longer than the one it replaces";
    let (before, scan, tracks, announced) = rescan_after(make, |root| {
        let moved = move_track(root);
        let size = fs::metadata(&moved).unwrap().len();
        tag_wav(&moved, TITLE, "B", "Y");
        assert_ne!(fs::metadata(&moved).unwrap().len(), size, "the retag changes the size");
        fs::File::open(&moved)
            .unwrap()
            .set_modified(std::time::SystemTime::now() + Duration::from_secs(5))
            .unwrap();
    });
    let after = assert_found_moved(&before, &scan, &tracks);
    assert_eq!(after.title, TITLE);
    assert_eq!(announced, vec![before.id]);
}

/// A copy of a file is a second track, and the original keeps its identity
/// (`requirements/scanning.md` §9).
pub fn copy_is_a_second_track<S: InspectStore>(make: Factory<S>) {
    let (before, scan, tracks, _) = rescan_after(make, |root| {
        let copy = root.join(ELSEWHERE);
        fs::create_dir_all(copy.parent().unwrap()).unwrap();
        fs::copy(root.join(TRACK), copy).unwrap();
    });
    assert_eq!(scan.progress.added, 1);
    assert_eq!(scan.progress.missing, 0);
    assert!(tracks.iter().all(|t| !t.missing), "{tracks:?}");
    assert_eq!(tracks.len(), 2, "{tracks:?}");
    let at = |place: &str| tracks.iter().find(|t| t.path.ends_with(place)).unwrap();
    let (original, copy) = (at(TRACK), at(ELSEWHERE));
    assert_eq!(original.id, before.id);
    assert_ne!(copy.id, before.id);
}

/// A file deleted while different audio appears elsewhere is a loss and a new track, not a
/// move: the vanished track's identity does not pass to a file with other content
/// (`requirements/scanning.md` §6).
pub fn replaced_is_not_a_move<S: InspectStore>(make: Factory<S>) {
    let (before, scan, tracks, _) = rescan_after(make, |root| {
        fs::remove_file(root.join(TRACK)).unwrap();
        write_sine_wav(&root.join(ELSEWHERE), 880.0, 0.3, 0.5);
    });
    assert_eq!(scan.progress.added, 1);
    assert_eq!(scan.progress.missing, 1);
    let missing: Vec<&InspectTrack> = tracks.iter().filter(|t| t.missing).collect();
    assert_eq!(missing.len(), 1, "{tracks:?}");
    assert_eq!(missing[0].id, before.id);
}

/// A file appearing while the root of a track with its audio does not answer is a new track: an
/// unmounted share is not a move, so the track keeps its place and its ID.
pub fn an_unavailable_root_is_not_a_move<S: InspectStore>(make: Factory<S>) {
    let tmp = tempfile::tempdir().unwrap();
    let (nas, local) = (tmp.path().join("nas"), tmp.path().join("local"));
    make_album(&nas, "A", "X", 1);
    make_album(&local, "B", "Y", 1);
    let lib =
        LibraryConfig { id: 1, roots: vec![nas.clone(), local.clone()], excludes: Vec::new() };
    let store = make(&lib);
    scan_library(&store, &lib);
    let original = nas.join(TRACK);
    let before = id_at(&store.inspect_tracks(lib.id), &original);

    // "Unmount" the share, leaving its mount point empty, and copy its track in elsewhere.
    let stash = tmp.path().join("stash");
    fs::rename(&nas, &stash).unwrap();
    fs::create_dir(&nas).unwrap();
    let twin = local.join("C/Z/twin.wav");
    fs::create_dir_all(twin.parent().unwrap()).unwrap();
    fs::copy(stash.join(TRACK), &twin).unwrap();

    let scan = scan_library(&store, &lib);
    assert_eq!(scan.state, ScanState::Suspended);
    assert_eq!((scan.progress.added, scan.progress.missing), (1, 0), "{:?}", scan.progress);
    let tracks = store.inspect_tracks(lib.id);
    assert_eq!(tracks.len(), 3, "{tracks:?}");
    assert!(tracks.iter().all(|t| !t.missing), "{tracks:?}");
    assert_eq!(id_at(&tracks, &original), before);
    assert_ne!(id_at(&tracks, &twin), before);
}

/// A copy of a file left as it was costs the scan one stat of the original, which finds it as the
/// index has it, and no read of it for its key: only the copy is keyed.
pub fn a_copy_costs_one_stat<S: InspectStore>(make: Factory<S>) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    make_album(&root, "A", "X", 1);
    let lib = library(&root);
    let store = make(&lib);
    scan_library(&store, &lib);
    let copy = root.join(ELSEWHERE);
    fs::create_dir_all(copy.parent().unwrap()).unwrap();
    fs::copy(root.join(TRACK), &copy).unwrap();

    let counted = Counted::default();
    let scopes = vec![Scope::root(&root)];
    let scan = scan_through(&store, &lib, Trigger::Manual, scopes, &counted);
    assert_eq!(scan.progress.added, 1, "{:?}", scan.progress);
    // The original is stat'ed at its real path, once no link is found on the way to it.
    assert_eq!(*counted.stats.lock().unwrap(), [root.canonicalize().unwrap().join(TRACK)]);
    assert_eq!(*counted.keys.lock().unwrap(), [copy]);
}

/// Two copies of one audio, tagged apart, moved together under each other's names, each land on
/// the track tagged as they are, though the path would say otherwise.
pub fn moved_copies_are_told_apart_by_their_tags<S: InspectStore>(make: Factory<S>) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let (one, two) = (root.join("P/one.wav"), root.join("P/two.wav"));
    write_sine_wav(&one, 523.0, 0.1, 0.2);
    fs::copy(&one, &two).unwrap();
    tag_wav(&one, "One", "A", "X");
    tag_wav(&two, "Two", "A", "X");
    assert_eq!(key(&one), key(&two), "the copies share their audio");
    let lib = library(&root);
    let store = make(&lib);
    scan_library(&store, &lib);
    let tracks = store.inspect_tracks(lib.id);
    let (id_one, id_two) = (id_at(&tracks, &one), id_at(&tracks, &two));

    let (one_now, two_now) = (root.join("Q/two.wav"), root.join("Q/one.wav"));
    fs::create_dir(root.join("Q")).unwrap();
    fs::rename(&one, &one_now).unwrap();
    fs::rename(&two, &two_now).unwrap();
    let scan = scan_library(&store, &lib);
    assert_eq!((scan.progress.added, scan.progress.missing), (0, 0), "{:?}", scan.progress);
    let tracks = store.inspect_tracks(lib.id);
    assert_eq!(tracks.len(), 2, "{tracks:?}");
    assert_eq!(id_at(&tracks, &one_now), id_one);
    assert_eq!(id_at(&tracks, &two_now), id_two);
}

/// Two copies of one audio, tagged alike, in two folders of a folder that is renamed, each land on
/// the track of their own folder. The folder holding the higher ID is scanned first, so the lowest
/// ID alone would bind it to the other's.
pub fn identical_copies_follow_their_folders<S: InspectStore>(make: Factory<S>) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let lib = library(&root);
    let store = make(&lib);
    let tracks = scan_identical_copies(&store, &lib, &root);
    let ids =
        [id_at(&tracks, &root.join("P/A/song.wav")), id_at(&tracks, &root.join("P/B/song.wav"))];

    fs::rename(root.join("P"), root.join("Q")).unwrap();
    let first = if ids[0] > ids[1] { "A" } else { "B" };
    let scopes =
        vec![Scope::folder(&root, root.join("Q").join(first), Depth::Subtree), Scope::root(&root)];
    let scan = scan_once(&store, &lib, Trigger::Manual, scopes);
    assert_eq!((scan.progress.added, scan.progress.missing), (0, 0), "{:?}", scan.progress);
    let tracks = store.inspect_tracks(lib.id);
    assert_eq!(tracks.len(), 2, "{tracks:?}");
    assert!(tracks.iter().all(|t| !t.missing), "{tracks:?}");
    assert_eq!(id_at(&tracks, &root.join("Q/A/song.wav")), ids[0]);
    assert_eq!(id_at(&tracks, &root.join("Q/B/song.wav")), ids[1]);
}

/// Two copies of one audio, tagged alike, moved to folders that share no more of their path with
/// one than the other, are bound in ID order, the lowest to the file met first.
pub fn a_tied_copy_takes_the_lowest_id<S: InspectStore>(make: Factory<S>) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let lib = library(&root);
    let store = make(&lib);
    let tracks = scan_identical_copies(&store, &lib, &root);
    let ids =
        [id_at(&tracks, &root.join("P/A/song.wav")), id_at(&tracks, &root.join("P/B/song.wav"))];

    let (c, d) = (root.join("Q/C/song.wav"), root.join("Q/D/song.wav"));
    for (from, to) in [("P/A/song.wav", &c), ("P/B/song.wav", &d)] {
        fs::create_dir_all(to.parent().unwrap()).unwrap();
        fs::rename(root.join(from), to).unwrap();
    }
    fs::remove_dir_all(root.join("P")).unwrap();
    let scan = scan_library(&store, &lib);
    assert_eq!((scan.progress.added, scan.progress.missing), (0, 0), "{:?}", scan.progress);
    let tracks = store.inspect_tracks(lib.id);
    assert_eq!(tracks.len(), 2, "{tracks:?}");
    assert_eq!(id_at(&tracks, &c), ids[0].min(ids[1]));
    assert_eq!(id_at(&tracks, &d), ids[0].max(ids[1]));
}

/// A file with no audio key, a fragmented MP4, is bound by its path alone: touched, it is the
/// same track, and moved, it is a new one and the old one is missing, since it is never matched
/// by content.
pub fn a_file_without_a_key_is_bound_by_path<S: InspectStore>(make: Factory<S>) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let wav = tmp.path().join("source.wav");
    write_sine_wav(&wav, 659.0, 0.1, 1.0);
    let file = root.join("A/X/keyless.m4a");
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    let fragmented = ["-movflags", "+frag_keyframe+empty_moov+default_base_moof"];
    encode(&wav, &file, &[&["-c:a", "aac", "-b:a", "128k"][..], &fragmented].concat());
    assert_eq!(audio_key(&file).unwrap(), None, "a fragmented MP4 has no key");
    let lib = library(&root);
    let store = make(&lib);
    scan_library(&store, &lib);
    let before = id_at(&store.inspect_tracks(lib.id), &file);

    let later = SystemTime::now() + Duration::from_secs(5);
    fs::File::options().write(true).open(&file).unwrap().set_modified(later).unwrap();
    let scan = scan_library(&store, &lib);
    assert_eq!((scan.progress.added, scan.progress.updated), (0, 1), "{:?}", scan.progress);
    assert_eq!(id_at(&store.inspect_tracks(lib.id), &file), before);

    let moved = root.join("B/Y/keyless.m4a");
    fs::create_dir_all(moved.parent().unwrap()).unwrap();
    fs::rename(&file, &moved).unwrap();
    let scan = scan_library(&store, &lib);
    assert_eq!((scan.progress.added, scan.progress.missing), (1, 1), "{:?}", scan.progress);
    let tracks = store.inspect_tracks(lib.id);
    let old = tracks.iter().find(|t| t.id == before).unwrap();
    assert!(old.missing && old.path == file, "{old:?}");
    assert_ne!(id_at(&tracks, &moved), before);
}

/// A file whose audio is replaced in place, its old audio kept beside it under another name in
/// the same folder, keeps its track by its path, and the old audio is a new track: the track bound
/// by its path is not bound again by its old key, though the store still holds it with that key
/// until the batch is flushed.
pub fn a_track_updated_in_place_is_not_moved_too<S: InspectStore>(make: Factory<S>) {
    let (before, scan, tracks, _) = rescan_after(make, |root| {
        fs::copy(root.join(TRACK), root.join(KEPT)).unwrap();
        write_sine_wav(&root.join(TRACK), 880.0, 0.1, 0.3);
    });
    assert_eq!((scan.progress.added, scan.progress.updated), (1, 1), "{:?}", scan.progress);
    assert_eq!(tracks.len(), 2, "{tracks:?}");
    let root = before.path.ancestors().nth(3).unwrap();
    assert_eq!(id_at(&tracks, &root.join(TRACK)), before.id);
    assert_ne!(id_at(&tracks, &root.join(KEPT)), before.id);
}

/// [`a_track_updated_in_place_is_not_moved_too`] with the old audio kept under a name walked
/// before the track's: met first, it binds the track by its key, since the file at the track's
/// path no longer holds it, and the file at that path, met after, is a new track. The read of the
/// folder, made before either, still shows the track at its old path, which the file there does
/// not take again.
pub fn an_old_audio_met_first_takes_its_track<S: InspectStore>(make: Factory<S>) {
    let (before, scan, tracks, _) = rescan_after(make, |root| {
        fs::copy(root.join(TRACK), root.join(KEPT_FIRST)).unwrap();
        write_sine_wav(&root.join(TRACK), 880.0, 0.1, 0.3);
    });
    let counts = (scan.progress.added, scan.progress.updated, scan.progress.moved);
    assert_eq!(counts, (1, 0, 1), "{:?}", scan.progress);
    assert_eq!(scan.progress.missing, 0, "{:?}", scan.progress);
    assert_eq!(tracks.len(), 2, "{tracks:?}");
    let root = before.path.ancestors().nth(3).unwrap();
    // The files are gone with the scenario's folder, so the keys compared are those stored.
    let at = |place: &str| tracks.iter().find(|t| t.path == root.join(place) && !t.missing);
    let (kept, replaced) = (at(KEPT_FIRST).unwrap(), at(TRACK).unwrap());
    assert_eq!((kept.id, kept.audio_key), (before.id, before.audio_key));
    assert_ne!(replaced.id, before.id);
    assert_ne!(replaced.audio_key, before.audio_key);
}

/// A chain of renames walked from the old names, `b` to `c` and then `a` to `b`, keeps each track:
/// `a`'s audio, met first at `b`, takes `b`'s path from its track, which its own file then binds
/// at `c`. Scanned in batches of one, the track displaced from `b` is missing between the two
/// batches and is not counted missing at the end; in one batch it never goes missing.
pub fn a_rename_chain_keeps_each_track<S: InspectStore>(make: Factory<S>) {
    let names = ["P/a.wav", "P/b.wav"];
    renames_keep_each_track(make, &names, &[("P/b.wav", "P/c.wav"), ("P/a.wav", "P/b.wav")]);
}

/// A chain of renames walked from the new names, `b` to `a` and then `c` to `b`, keeps each track:
/// the file at `b` does not take the track the read of its folder shows there, which the file at
/// `a`, met first, has moved.
pub fn a_chain_walked_from_its_new_name_keeps_each_track<S: InspectStore>(make: Factory<S>) {
    let names = ["P/b.wav", "P/c.wav"];
    renames_keep_each_track(make, &names, &[("P/b.wav", "P/a.wav"), ("P/c.wav", "P/b.wav")]);
}

/// Two files that trade names keep their tracks, each displacing the other in turn.
pub fn a_swap_keeps_each_track<S: InspectStore>(make: Factory<S>) {
    let swap = [("P/a.wav", "P/t.wav"), ("P/b.wav", "P/a.wav"), ("P/t.wav", "P/b.wav")];
    renames_keep_each_track(make, &["P/a.wav", "P/b.wav"], &swap);
}

/// Writes a tone of its own at each of `names` under `root`, scans it, renames the files as
/// `renames` says, in order, and scans it again, in batches of one and of 32: every track moved,
/// none added, updated or missing, and each ID with its audio.
fn renames_keep_each_track<S: InspectStore>(
    make: Factory<S>,
    names: &[&str],
    renames: &[(&str, &str)],
) {
    for batch_size in [1, 32] {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("lib");
        tones(&root, names);
        let lib = library(&root);
        let store = make(&lib);
        scan_library(&store, &lib);
        let before = store.inspect_tracks(lib.id);
        for (from, to) in renames {
            fs::rename(root.join(from), root.join(to)).unwrap();
        }

        let mut scan = new_scan(&store, &lib);
        run(&store, &lib, &mut scan, &batches_of(batch_size), &Stops::default());
        let p = &scan.progress;
        let counts = (p.added, p.updated, p.moved, p.missing);
        let moved = i64::try_from(names.len()).unwrap();
        assert_eq!(counts, (0, 0, moved, 0), "batches of {batch_size}: {p:?}");
        let tracks = store.inspect_tracks(lib.id);
        assert_eq!(tracks.len(), names.len(), "{tracks:?}");
        assert_ids_with_their_audio(&tracks, &before);
    }
}

/// Files moved to a folder walked before their old ones are moves, and the old folders' reconcile,
/// in the same batch, marks nothing, though the index still shows the tracks there, the moves not
/// yet flushed: one from a folder that still lists another file, whose listing lacks it, and one
/// from a folder gone from that folder's listing, whose tracks are read from the index.
pub fn a_move_is_recognised_before_its_old_folder_is_walked<S: InspectStore + 'static>(
    make: Factory<S>,
) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    tones(&root, &["B/x.wav", "B/y.wav", "B/Gone/z.wav"]);
    let lib = library(&root);
    let store = Arc::new(make(&lib));
    scan_library(store.as_ref(), &lib);
    let before = store.inspect_tracks(lib.id);
    fs::create_dir(root.join("A")).unwrap();
    fs::rename(root.join("B/x.wav"), root.join("A/x.wav")).unwrap();
    fs::rename(root.join("B/Gone/z.wav"), root.join("A/z.wav")).unwrap();
    fs::remove_dir(root.join("B/Gone")).unwrap();

    let batches = Mutex::new(Vec::new());
    let hooked = Hooked::new(store.clone()).on_apply(|batch: &Batch| {
        batches.lock().unwrap().push(batch.clone());
        Ok(())
    });
    let mut scan = new_scan(&hooked, &lib);
    run(&hooked, &lib, &mut scan, &batches_of(1000), &Stops::default());
    let p = &scan.progress;
    assert_eq!((p.added, p.moved, p.missing), (0, 2, 0), "{p:?}");
    let batches = batches.lock().unwrap();
    let [moves] = batches.iter().filter(|b| !b.upserts.is_empty()).collect::<Vec<_>>()[..] else {
        panic!("one batch writes the moves: {batches:?}")
    };
    let written: Vec<&Path> = moves.upserts.iter().map(|t| t.path.as_path()).collect();
    assert_eq!(written, [root.join("A/x.wav"), root.join("A/z.wav")]);
    assert!(batches.iter().all(|b| b.missing.is_empty()), "{batches:?}");
    assert_ids_with_their_audio(&store.inspect_tracks(lib.id), &before);
}

/// Files renamed inside a folder holding more files than a batch stay present, the move flushed
/// before the folder is reconciled: one renamed to a name walked last, whose old name the
/// reconcile finds unlisted, and one renamed to a name walked first.
pub fn a_rename_inside_a_folder_larger_than_a_batch_stays_present<S: InspectStore>(
    make: Factory<S>,
) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    make_album(&root, "A", "X", 5);
    let lib = library(&root);
    let store = make(&lib);
    scan_library(&store, &lib);
    let before = store.inspect_tracks(lib.id);
    let folder = root.join("A/X");
    fs::rename(folder.join("01 - Track 1.wav"), folder.join("zz - Renamed.wav")).unwrap();
    fs::rename(folder.join("05 - Track 5.wav"), folder.join("00 - Renamed.wav")).unwrap();

    let mut scan = new_scan(&store, &lib);
    run(&store, &lib, &mut scan, &batches_of(1), &Stops::default());
    let p = &scan.progress;
    assert_eq!((p.added, p.moved, p.missing), (0, 2, 0), "{p:?}");
    let tracks = store.inspect_tracks(lib.id);
    assert_eq!(tracks.len(), 5, "{tracks:?}");
    assert_ids_with_their_audio(&tracks, &before);
}

/// A scan counts each file it binds to a track at a new path as moved, and a track it marked
/// missing that a file binds again is not missing: here a folder of 40 renamed, whose tracks its
/// parent's reconcile marks missing, a batch of 32 flushed, before the walk reaches them.
pub fn a_scan_counts_its_moves<S: InspectStore>(make: Factory<S>) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    make_album(&root, "A", "X", 40);
    let lib = library(&root);
    let store = make(&lib);
    scan_library(&store, &lib);
    let before = store.inspect_tracks(lib.id);
    fs::rename(root.join("A/X"), root.join("A/Y")).unwrap();

    let scan = scan_library(&store, &lib);
    let p = &scan.progress;
    assert_eq!((p.added, p.updated, p.moved, p.missing), (0, 0, 40, 0), "{p:?}");
    assert_ids_with_their_audio(&store.inspect_tracks(lib.id), &before);
}

/// A scan stopped between a rename chain's displacement and the displaced track's own move, in
/// batches of one, resumes to the result it would have reached: the stop comes as the batch
/// moving `a`'s audio onto `b` is stored, leaving `b`'s track missing, and the resume, which
/// remembers nothing of the moves made before it, binds that track at `c`. Its missing count is
/// left as the scan's counts are after a resume (`design/scanning.md` §13).
pub fn a_scan_stopped_mid_chain_resumes<S: InspectStore + 'static>(make: Factory<S>) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let [a, b] = tones(&root, &["P/a.wav", "P/b.wav"]).try_into().unwrap();
    let lib = library(&root);
    let store = Arc::new(make(&lib));
    scan_library(store.as_ref(), &lib);
    let before = store.inspect_tracks(lib.id);
    let displaced = before.iter().find(|t| t.path == b).unwrap().id;
    fs::rename(&b, root.join("P/c.wav")).unwrap();
    fs::rename(&a, &b).unwrap();

    let stops = Stops::default();
    let hooked = Hooked::new(store.clone()).on_apply(|batch: &Batch| {
        if batch.upserts.iter().any(|t| t.path == b) {
            stops.shutdown.store(true, Ordering::SeqCst);
        }
        Ok(())
    });
    let mut scan = new_scan(&hooked, &lib);
    run(&hooked, &lib, &mut scan, &batches_of(1), &stops);
    let row = |store: &S| store.inspect_scans(lib.id).into_iter().find(|r| r.id == scan.id);
    let mut stopped = row(store.as_ref()).unwrap();
    assert_eq!(stopped.state, ScanState::Running);
    let between = store.inspect_tracks(lib.id);
    assert!(between.iter().any(|t| t.id == displaced && t.missing), "{between:?}");

    run(store.as_ref(), &lib, &mut stopped, &batches_of(1), &Stops::default());
    let resumed = row(store.as_ref()).unwrap();
    assert_eq!(resumed.state, ScanState::Completed);
    let p = &resumed.progress;
    assert_eq!((p.added, p.updated, p.moved), (0, 0, 2), "{p:?}");
    let tracks = store.inspect_tracks(lib.id);
    assert_eq!(tracks.len(), 2, "{tracks:?}");
    assert_ids_with_their_audio(&tracks, &before);
}

/// A missing track whose file comes back as it was is that track again, and a copy of the file
/// appearing in the same scan is a new one: the track bound by its path is not bound again by its
/// key, though the store still holds it missing until the batch is flushed.
pub fn a_returned_track_is_not_moved_too<S: InspectStore>(make: Factory<S>) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    make_album(&root, "A", "X", 1);
    let lib = library(&root);
    let store = make(&lib);
    scan_library(&store, &lib);
    let original = root.join(TRACK);
    let before = id_at(&store.inspect_tracks(lib.id), &original);
    let (bytes, modified) = (fs::read(&original).unwrap(), original.metadata().unwrap().modified());
    fs::remove_file(&original).unwrap();
    assert_eq!(scan_library(&store, &lib).progress.missing, 1);

    fs::write(&original, &bytes).unwrap();
    fs::File::options()
        .write(true)
        .open(&original)
        .unwrap()
        .set_modified(modified.unwrap())
        .unwrap();
    let copy = root.join(ELSEWHERE);
    fs::create_dir_all(copy.parent().unwrap()).unwrap();
    fs::copy(&original, &copy).unwrap();
    let scan = scan_library(&store, &lib);
    assert_eq!((scan.progress.added, scan.progress.missing), (1, 0), "{:?}", scan.progress);
    let tracks = store.inspect_tracks(lib.id);
    assert_eq!(tracks.len(), 2, "{tracks:?}");
    assert_eq!(id_at(&tracks, &original), before);
    assert_ne!(id_at(&tracks, &copy), before);
}

/// A track whose folder is replaced by a symlink to a folder holding a copy of its file, at the
/// same name, is gone from there: the scan reads nothing behind the link, neither a stat nor a
/// key, so the file it finds moved elsewhere is that track (`requirements/scanning.md` §5).
pub fn a_holder_behind_a_link_is_not_read<S: InspectStore>(make: Factory<S>) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    make_album(&root, "A", "X", 1);
    let lib = library(&root);
    let store = make(&lib);
    scan_library(&store, &lib);
    let before = id_at(&store.inspect_tracks(lib.id), &root.join(TRACK));

    let outside = tmp.path().join("outside");
    fs::create_dir(&outside).unwrap();
    fs::copy(root.join(TRACK), outside.join("01 - Track 1.wav")).unwrap();
    let moved = move_track(&root);
    fs::remove_dir(root.join("A/X")).unwrap();
    std::os::unix::fs::symlink(&outside, root.join("A/X")).unwrap();

    let counted = Counted::default();
    let scan = scan_through(&store, &lib, Trigger::Manual, vec![Scope::root(&root)], &counted);
    assert_eq!((scan.progress.added, scan.progress.missing), (0, 0), "{:?}", scan.progress);
    assert_eq!(id_at(&store.inspect_tracks(lib.id), &moved), before);
    let stats = counted.stats.lock().unwrap();
    assert!(stats.is_empty(), "nothing behind the link is stat'ed: {stats:?}");
    assert_eq!(*counted.keys.lock().unwrap(), [moved]);
}

/// A folder renamed by case alone, on a filesystem that ignores case and keeps it, moves its
/// tracks, though a stat of each old path still finds its file there as the row has it: 40 of
/// them, which the reconcile of the folder above marks missing across a flush of 32, so the walk
/// reaches the folder with some marks stored and the rest in the batch in hand.
pub fn a_case_only_folder_rename_moves_its_tracks<S: InspectStore>(make: Factory<S>) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    make_album(&root, "A", "X", 40);
    let lib = library(&root);
    let store = make(&lib);
    scan_library(&store, &lib);
    let before = store.inspect_tracks(lib.id);
    fs::rename(root.join("A/X"), root.join("A/x")).unwrap();

    let scan = scan_ignoring_case(&store, &lib);
    let p = &scan.progress;
    assert_eq!((p.added, p.updated, p.moved, p.missing), (0, 0, 40, 0), "{p:?}");
    let tracks = store.inspect_tracks(lib.id);
    assert_eq!(tracks.len(), 40, "{tracks:?}");
    assert!(tracks.iter().all(|t| t.path.starts_with(root.join("A/x"))), "{tracks:?}");
    assert_ids_with_their_audio(&tracks, &before);
}

/// A file renamed by case alone in its folder, on a filesystem that ignores case and keeps it,
/// moves its track, though a stat of its old path still finds it there as the row has it: its
/// folder's listing names it in its new case alone.
pub fn a_case_only_file_rename_moves_its_track<S: InspectStore>(make: Factory<S>) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let [song] = tones(&root, &["P/Song.wav"]).try_into().unwrap();
    let lib = library(&root);
    let store = make(&lib);
    scan_library(&store, &lib);
    let before = id_at(&store.inspect_tracks(lib.id), &song);
    let renamed = root.join("P/song.wav");
    fs::rename(&song, &renamed).unwrap();

    let scan = scan_ignoring_case(&store, &lib);
    let p = &scan.progress;
    assert_eq!((p.added, p.updated, p.moved, p.missing), (0, 0, 1, 0), "{p:?}");
    let tracks = store.inspect_tracks(lib.id);
    assert_eq!(tracks.len(), 1, "{tracks:?}");
    assert_eq!(id_at(&tracks, &renamed), before);
}

/// A copy of a file under its name in another case, the original still listed, is a second track,
/// and the original keeps its own: a copy in another folder, whose listing says nothing of the
/// original's, and, where the filesystem tells the two names apart, one beside it.
pub fn a_copy_under_another_case_is_a_second_track<S: InspectStore>(make: Factory<S>) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let [song] = tones(&root, &["P/Song.wav"]).try_into().unwrap();
    let lib = library(&root);
    let store = make(&lib);
    scan_library(&store, &lib);
    let before = id_at(&store.inspect_tracks(lib.id), &song);
    let mut copies = vec![root.join("Q/song.wav")];
    let beside = root.join("P/song.wav");
    if fs::symlink_metadata(&beside).is_err() {
        copies.push(beside);
    }
    for copy in &copies {
        fs::create_dir_all(copy.parent().unwrap()).unwrap();
        fs::copy(&song, copy).unwrap();
    }

    let scan = scan_ignoring_case(&store, &lib);
    let p = &scan.progress;
    let added = i64::try_from(copies.len()).unwrap();
    assert_eq!((p.added, p.moved, p.missing), (added, 0, 0), "{p:?}");
    let tracks = store.inspect_tracks(lib.id);
    assert_eq!(tracks.len(), 1 + copies.len(), "{tracks:?}");
    assert_eq!(id_at(&tracks, &song), before);
    for copy in &copies {
        assert_ne!(id_at(&tracks, copy), before);
    }
}

/// Runs a new scan of `lib`'s one root against `store` on a filesystem that ignores case and keeps
/// it ([`Casefold`]), in batches of 32, never flushed on a timer.
fn scan_ignoring_case(store: &dyn Store, lib: &LibraryConfig) -> Scan {
    let mut scan = new_scan(store, lib);
    let (options, shutdown) = (batches_of(32), AtomicBool::new(false));
    let files = &Casefold;
    let ctx = ScanContext { store, library: lib, shutdown: &shutdown, options: &options, files };
    run_scan(&ctx, &mut scan);
    scan
}

/// The ID of the present track at `path` among `tracks`.
fn id_at(tracks: &[InspectTrack], path: &Path) -> TrackId {
    let found = tracks.iter().find(|t| t.path == path && !t.missing);
    found.unwrap_or_else(|| panic!("no present track at {}: {tracks:?}", path.display())).id
}

/// The audio key of the file at `path`.
fn key(path: &Path) -> Option<AudioKey> {
    audio_key(path).unwrap()
}

/// Asserts that each track of `before` is present among `tracks` at a file holding the audio key
/// it held: each ID went where its audio went.
fn assert_ids_with_their_audio(tracks: &[InspectTrack], before: &[InspectTrack]) {
    for was in before {
        let now = tracks.iter().find(|t| t.id == was.id);
        let now = now.unwrap_or_else(|| panic!("track {} is gone: {tracks:?}", was.id));
        assert!(!now.missing, "track {} is missing: {tracks:?}", was.id);
        assert!(was.audio_key.is_some(), "{was:?} has a key");
        assert_eq!(key(&now.path), was.audio_key, "track {} left its audio: {tracks:?}", was.id);
    }
}

/// Writes a tone of its own at each of `names`, relative to `root`, each with an mtime of its own,
/// so files that trade names differ from the rows they meet by more than their content. Returns
/// their paths.
fn tones(root: &Path, names: &[&str]) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    for (i, name) in (0u16..).zip(names) {
        let path = root.join(name);
        write_sine_wav(&path, 300.0 + 100.0 * f32::from(i), 0.1, 0.2);
        let at = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000 + u64::from(i));
        fs::File::options().write(true).open(&path).unwrap().set_modified(at).unwrap();
        paths.push(path);
    }
    paths
}

/// Writes one audio, tagged alike, to `P/A/song.wav` and `P/B/song.wav` under `root`, scans `lib`
/// into `store`, and returns its tracks.
fn scan_identical_copies(
    store: &dyn InspectStore,
    lib: &LibraryConfig,
    root: &Path,
) -> Vec<InspectTrack> {
    let (a, b) = (root.join("P/A/song.wav"), root.join("P/B/song.wav"));
    write_sine_wav(&a, 587.0, 0.1, 0.2);
    tag_wav(&a, "Song", "A", "X");
    fs::create_dir_all(b.parent().unwrap()).unwrap();
    fs::copy(&a, &b).unwrap();
    scan_library(store, lib);
    store.inspect_tracks(lib.id)
}

/// [`Disk`], recording each path a scan stats or reads for its audio key through it, in order.
#[derive(Default)]
struct Counted {
    stats: Mutex<Vec<PathBuf>>,
    keys: Mutex<Vec<PathBuf>>,
}

impl Files for Counted {
    fn stat(&self, path: &Path) -> io::Result<fs::Metadata> {
        self.stats.lock().unwrap().push(path.to_path_buf());
        Disk.stat(path)
    }

    fn canonicalize(&self, path: &Path) -> io::Result<PathBuf> {
        Disk.canonicalize(path)
    }

    fn audio_key(&self, path: &Path) -> io::Result<Option<AudioKey>> {
        self.keys.lock().unwrap().push(path.to_path_buf());
        Disk.audio_key(path)
    }
}
