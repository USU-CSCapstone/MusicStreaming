//! Upserts written in the order the scan produced them: a track moved onto a path another present
//! track holds displaces it, and an upsert naming a track that is gone writes nothing
//! (`design/identity.md` §1).

use std::path::{Path, PathBuf};

use jewelcase_scanner::testing::InspectStore;
use jewelcase_scanner::*;

use super::{count, make, record};
use crate::db::catalog::{self, Touched};
use crate::db::store::SqliteStore;

/// A track's audio as the store holds it: its key, its audio hash, analyzer version, loudness,
/// peak and waveform.
type Audio = (Option<Vec<u8>>, Option<Vec<u8>>, i64, Option<f64>, Option<f64>, Option<Vec<u8>>);

/// Track `id`'s audio ([`Audio`]).
fn audio(store: &SqliteStore, id: TrackId) -> Audio {
    store
        .db()
        .read_blocking(move |conn| {
            conn.query_row(
                "SELECT t.audio_key, t.audio_hash, t.analyzer_version, t.loudness_lufs, \
                 t.peak_dbtp, w.data \
                 FROM tracks t LEFT JOIN track_waveforms w ON w.track_id = t.id WHERE t.id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
            )
        })
        .unwrap()
}

/// Each of library 1's tracks, by ID, with its file and whether it is missing.
fn places(store: &SqliteStore) -> Vec<(TrackId, PathBuf, bool)> {
    let mut places: Vec<_> =
        store.inspect_tracks(1).into_iter().map(|t| (t.id, t.path, t.missing)).collect();
    places.sort();
    places
}

/// Library 1 at `root` holding tracks 0 and 1 of [`record`], each with an audio key, an audio
/// hash, loudness and a waveform of its own, and their records, with their IDs, as a rescan of
/// their unchanged files would make them.
fn analysed_pair(root: &Path) -> (SqliteStore, [TrackRecord; 2]) {
    let store = make(root);
    let records = [0u8, 1].map(|i| TrackRecord {
        audio_key: Some(AudioKey::from_bytes([i + 1; 16])),
        audio_key_version: AUDIO_KEY_VERSION,
        ..record(root, i.into())
    });
    store.apply(1, Batch { upserts: records.to_vec(), ..Batch::default() }).unwrap();
    store
        .db()
        .write_blocking(|tx| {
            tx.execute_batch(
                "UPDATE tracks SET analyzer_version = 3, loudness_lufs = -8.0 - (id % 5), \
                 peak_dbtp = -1.0, audio_hash = randomblob(32);
                 INSERT INTO track_waveforms (library_id, track_id, data)
                 SELECT library_id, id, randomblob(8) FROM tracks;",
            )
        })
        .unwrap();
    let tracks = store.inspect_tracks(1);
    let id = |rec: &TrackRecord| tracks.iter().find(|t| t.path == rec.path).map(|t| t.id);
    let records = records.map(|rec| TrackRecord { id: id(&rec), ..rec });
    (store, records)
}

/// `rec`'s track, its file unchanged, found at `path`.
fn moved(rec: &TrackRecord, path: &Path) -> TrackRecord {
    TrackRecord { path: path.to_path_buf(), ..rec.clone() }
}

/// One batch moving B onto A's path and then A onto B's old path, a swap, leaves both present,
/// each where the other was, each ID with its own audio and analysis, one feed entry each, and
/// nothing counted missing.
#[test]
fn a_swap_applies_in_one_batch() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let (store, [a, b]) = analysed_pair(&root);
    let (a_id, b_id) = (a.id.unwrap(), b.id.unwrap());
    let before = (audio(&store, a_id), audio(&store, b_id));
    assert_ne!(before.0, before.1);
    let head = store.feed_head(1);

    let upserts = vec![moved(&b, &a.path), moved(&a, &b.path)];
    let applied = store.apply(1, Batch { upserts, ..Batch::default() });

    assert_eq!(applied.unwrap(), Applied::default());
    let mut expected = vec![(a_id, b.path.clone(), false), (b_id, a.path.clone(), false)];
    expected.sort();
    assert_eq!(places(&store), expected);
    assert_eq!((audio(&store, a_id), audio(&store, b_id)), before);
    let mut fed = store.feed_tracks_after(1, head);
    fed.sort();
    let mut both = vec![a_id, b_id];
    both.sort();
    assert_eq!(fed, both);
}

/// A move onto a held path whose holder's own move arrives in a later batch leaves the holder
/// missing where it stood in between, counted missing in the batch and the scan row and in the
/// feed, and present again at its new path after, with its ID and its audio.
#[test]
fn a_displaced_track_is_missing_until_its_own_move() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let (store, [a, b]) = analysed_pair(&root);
    let (a_id, b_id) = (a.id.unwrap(), b.id.unwrap());
    let a_audio = audio(&store, a_id);
    let scan = store.create_scan(1, Trigger::Manual, &[Scope::root(&root)]).unwrap();
    let head = store.feed_head(1);

    let batch =
        Batch { upserts: vec![moved(&b, &a.path)], scan: Some(scan.clone()), ..Batch::default() };
    assert_eq!(
        store.apply(1, batch).unwrap(),
        Applied { missing: vec![a_id], refused: Vec::new() }
    );
    let mut expected = vec![(a_id, a.path.clone(), true), (b_id, a.path.clone(), false)];
    expected.sort();
    assert_eq!(places(&store), expected);
    assert_eq!(store.feed_tracks_after(1, head), [a_id, b_id], "A displaced, then B written");
    assert_eq!(store.inspect_scans(1)[0].progress.missing, 1);

    let elsewhere = root.join("Elsewhere/A.flac");
    let head = store.feed_head(1);
    let batch = Batch { upserts: vec![moved(&a, &elsewhere)], ..Batch::default() };
    assert_eq!(store.apply(1, batch).unwrap(), Applied::default());
    let mut expected = vec![(a_id, elsewhere, false), (b_id, a.path.clone(), false)];
    expected.sort();
    assert_eq!(places(&store), expected);
    assert_eq!(audio(&store, a_id), a_audio);
    assert_eq!(store.feed_tracks_after(1, head), [a_id]);
}

/// An upsert naming a track deleted while the scan held it inserts nothing, makes no album or
/// artist, displaces nothing, announces nothing, and is reported as refused.
#[test]
fn a_gone_id_is_not_recreated() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let (store, [a, _]) = analysed_pair(&root);
    let a_id = a.id.unwrap();
    store
        .db()
        .write_blocking(move |tx| {
            let mut touched = Touched::default();
            touched.track(tx, 1, a_id)?;
            tx.execute("DELETE FROM tracks WHERE id = ?1", [a_id])?;
            catalog::recompute(tx, 1, &touched, 0)
        })
        .unwrap();
    // A new track at the path the deleted one held, which the refused upsert must not displace.
    let new = TrackRecord { id: None, audio_key: None, ..a.clone() };
    store.apply(1, Batch { upserts: vec![new], ..Batch::default() }).unwrap();
    let held = places(&store);
    let made = "SELECT (SELECT COUNT(*) FROM albums) + (SELECT COUNT(*) FROM artists)";
    let entities = count(&store, made);
    let head = store.feed_head(1);

    let mut renamed = a.clone();
    renamed.tags.album = Some("An album nothing else is on".into());
    renamed.tags.artists = vec!["An artist nothing else credits".into()];
    let applied = store.apply(1, Batch { upserts: vec![renamed], ..Batch::default() });

    assert_eq!(applied.unwrap(), Applied { missing: Vec::new(), refused: vec![a_id] });
    assert!(held.iter().all(|&(id, _, missing)| id != a_id && !missing), "{held:?}");
    assert_eq!(places(&store), held);
    assert_eq!(count(&store, made), entities);
    assert_eq!(store.feed_head(1), head);
}
