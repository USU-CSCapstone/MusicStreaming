//! Lyrics are stored in one form: timed lines when any line carried a timestamp, the text
//! otherwise, never both (`requirements/tracks.md` §5).

use jewelcase_scanner::testing::{self, ItemKey};

use super::{make, retag, scalar, tagged};
use crate::db::store::SqliteStore;

/// Each track's title, lyrics kind, plain text and timed lines as stored, by title.
fn stored(store: &SqliteStore) -> Vec<(String, String, Option<String>, Option<String>)> {
    store
        .db()
        .read_blocking(|conn| {
            conn.prepare(
                "SELECT t.title, t.lyrics_kind, l.plain, l.synced \
                 FROM tracks t LEFT JOIN track_lyrics l ON l.track_id = t.id ORDER BY t.title",
            )?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
            .collect()
        })
        .unwrap()
}

#[test]
fn timed_lyrics_store_their_lines_only() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let lrc = "[ti:Song]\n[00:01.00]first\n[00:02.50]second";
    tagged(&root, "a/1.wav", &[(ItemKey::TrackTitle, "1"), (ItemKey::UnsyncLyrics, lrc)]);
    tagged(&root, "a/2.wav", &[(ItemKey::TrackTitle, "2")]);
    std::fs::write(root.join("a/2.lrc"), lrc).unwrap();
    // A stamp `[00:60.00]` looks like, but is not, a time: the text stays plain.
    tagged(&root, "a/3.wav", &[(ItemKey::TrackTitle, "3")]);
    std::fs::write(root.join("a/3.lrc"), "[00:60.00]never").unwrap();
    let store = make(&root);
    testing::scan_library(&store, &testing::library(&root));

    let lines = r#"[{"startMs":1000,"text":"first"},{"startMs":2500,"text":"second"}]"#;
    let synced = |title: &str| (title.into(), "synced".into(), None, Some(lines.into()));
    assert_eq!(
        stored(&store),
        [
            synced("1"),
            synced("2"),
            ("3".into(), "plain".into(), Some("[00:60.00]never".into()), None)
        ]
    );
}

#[test]
fn plain_lyrics_store_without_a_byte_order_mark() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let text = "\u{FEFF}Hello\nworld\n";
    tagged(&root, "a/1.wav", &[(ItemKey::TrackTitle, "1"), (ItemKey::UnsyncLyrics, text)]);
    tagged(&root, "a/2.wav", &[(ItemKey::TrackTitle, "2")]);
    std::fs::write(root.join("a/2.txt"), text).unwrap();
    let store = make(&root);
    testing::scan_library(&store, &testing::library(&root));

    let plain = |title: &str| (title.into(), "plain".into(), Some("Hello\nworld".into()), None);
    assert_eq!(stored(&store), [plain("1"), plain("2")]);
}

#[test]
fn a_track_cannot_store_both_forms() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    tagged(&root, "a/1.wav", &[(ItemKey::TrackTitle, "1")]);
    std::fs::write(root.join("a/1.lrc"), "[00:01.00]first").unwrap();
    let store = make(&root);
    testing::scan_library(&store, &testing::library(&root));

    let error = store
        .db()
        .write_blocking(|tx| tx.execute("UPDATE track_lyrics SET plain = 'first'", []))
        .unwrap_err();
    assert!(error.to_string().contains("CHECK constraint failed"), "{error}");
}

#[test]
fn an_embedded_tag_holding_only_a_byte_order_mark_leaves_the_lyrics_file() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    tagged(&root, "a/1.wav", &[(ItemKey::TrackTitle, "1"), (ItemKey::UnsyncLyrics, "\u{FEFF}")]);
    std::fs::write(root.join("a/1.lrc"), "[00:01.00]x").unwrap();
    let store = make(&root);
    testing::scan_library(&store, &testing::library(&root));

    let lines = r#"[{"startMs":1000,"text":"x"}]"#;
    assert_eq!(stored(&store), [("1".into(), "synced".into(), None, Some(lines.into()))]);
}

/// A file rescanned with its lyrics as they were leaves the library's lyrics version, so the lyric
/// index is not rebuilt; lyrics changed or removed move it (`0007_catalog_counts.sql`).
#[test]
fn only_lyrics_that_change_move_the_lyrics_version() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    tagged(&root, "a/1.wav", &[(ItemKey::TrackTitle, "1"), (ItemKey::UnsyncLyrics, "Hello")]);
    let store = make(&root);
    let lib = testing::library(&root);
    let read = || {
        (
            scalar::<i64>(&store, "SELECT lyrics_version FROM libraries").unwrap(),
            scalar::<String>(&store, "SELECT plain FROM track_lyrics"),
        )
    };
    testing::scan_library(&store, &lib);
    let (first, _) = read();
    assert!(first > 0, "lyrics added");
    let scan = |items: &[(ItemKey, &str)]| {
        retag(&root, "a/1.wav", items);
        assert_eq!(testing::scan_library(&store, &lib).progress.updated, 1);
        read()
    };
    let (version, plain) = scan(&[(ItemKey::TrackTitle, "One"), (ItemKey::UnsyncLyrics, "Hello")]);
    assert_eq!(
        (version, plain.as_deref()),
        (first, Some("Hello")),
        "retitled, lyrics as they were"
    );
    let (changed, plain) =
        scan(&[(ItemKey::TrackTitle, "One"), (ItemKey::UnsyncLyrics, "Goodbye")]);
    assert!(changed > first, "lyrics changed");
    assert_eq!(plain.as_deref(), Some("Goodbye"));
    let (removed, plain) = scan(&[(ItemKey::TrackTitle, "One"), (ItemKey::UnsyncLyrics, "")]);
    assert!(removed > changed, "lyrics removed");
    assert_eq!(plain, None);
}

/// The track's `extras_rev` and its position in the library feed.
fn extras_rev(store: &SqliteStore) -> (i64, i64) {
    let sql = "SELECT t.extras_rev, c.seq FROM tracks t JOIN library_changes c \
               ON c.entity_type = 'track' AND c.entity_id = t.id";
    store
        .db()
        .read_blocking(|conn| conn.query_row(sql, [], |r| Ok((r.get(0)?, r.get(1)?))))
        .unwrap()
}

/// Lyrics scanned again unchanged raise the track's `extras_rev` nothing; lyrics added, changed
/// and removed each raise it once, as a change to the track on the feed.
#[test]
fn lyrics_raise_the_extras_revision_only_when_they_change() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let lrc = root.join("a/1.lrc");
    tagged(&root, "a/1.wav", &[(ItemKey::TrackTitle, "1")]);
    let store = make(&root);
    let lib = testing::library(&root);
    testing::scan_library(&store, &lib);
    assert_eq!(extras_rev(&store).0, 0, "no lyrics stored");

    let mut before = extras_rev(&store);
    let mut rescan = |what: &str, raised: i64| {
        assert_eq!(testing::scan_library(&store, &lib).progress.updated, 1, "{what}");
        let after = extras_rev(&store);
        assert_eq!(after.0, before.0 + raised, "{what}");
        assert!(after.1 > before.1, "{what}: on the feed");
        before = after;
    };
    std::fs::write(&lrc, "first").unwrap();
    rescan("added", 1);
    tagged(&root, "a/1.wav", &[(ItemKey::TrackTitle, "retitled")]);
    rescan("the file changed, the lyrics did not", 0);
    std::fs::write(&lrc, "second line").unwrap();
    rescan("changed", 1);
    std::fs::write(&lrc, "[00:01.00]x").unwrap();
    rescan("changed to timed", 1);
    std::fs::write(&lrc, "[00:02.00]x").unwrap();
    rescan("timing changed", 1);
    std::fs::remove_file(&lrc).unwrap();
    rescan("removed", 1);
}
