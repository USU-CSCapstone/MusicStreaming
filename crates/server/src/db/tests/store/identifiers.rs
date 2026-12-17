//! A scanned track's identifier rows and match keys follow its tags and stay with its library
//! (`design/identity.md` §3).

use jewelcase_core::MATCH_KEY_VERSION;
use jewelcase_scanner::*;

use super::{libraries, make, record, scalar};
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

#[test]
fn a_stamp_never_goes_back() {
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
    assert_eq!(stamp(&store, 1), future);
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
