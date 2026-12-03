use super::*;
use crate::downloads::tests::{assert_totals, device, pinned, unpinned};
use crate::downloads::{Count, Kind, complete, forget, summary};

/// The device of `downloads::tests::device` with artwork: track 1's own image 1, album 10's image
/// 10, track artist 20's image 20, album 11's artist 22's image 22, artist 21 with none, track 4's
/// album 12's image 12, and playlist 30's mosaic `m1-2-3-4`.
fn device_with_art() -> Connection {
    let conn = device();
    conn.execute_batch(
        "UPDATE tracks SET image_id = 1 WHERE id = 1;
         INSERT INTO albums (id, library_id, sort_key, artist_sort_key, added_at, image_id)
         VALUES (10, 1, x'61', x'', 0, 10), (11, 1, x'61', x'', 0, NULL), (12, 1, x'61', x'', 0, 12);
         INSERT INTO artists (id, library_id, sort_key, added_at, image_id)
         VALUES (20, 1, x'61', 0, 20), (21, 1, x'61', 0, NULL), (22, 1, x'61', 0, 22),
             (23, 1, x'61', 0, NULL);
         UPDATE playlists SET image_key = 'm1-2-3-4' WHERE id = 30;",
    )
    .unwrap();
    conn
}

/// Every art row as `(key, wanted, done, bytes)`, by key.
fn art(conn: &Connection) -> Vec<(String, bool, bool, i64)> {
    conn.prepare("SELECT image_key, wanted, done, bytes FROM dl.art ORDER BY 1")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

/// The keys of the art rows that are wanted, by key.
fn wanted_art(conn: &Connection) -> Vec<String> {
    art(conn).into_iter().filter(|(_, wanted, ..)| *wanted).map(|(key, ..)| key).collect()
}

/// A whole recompute in slices of `limit` rows and keys, as the engine runs one.
fn recompute(conn: &Connection, limit: u32) {
    let mut from = Some(0);
    while let Some(start) = from {
        from = gather_art(conn, start, limit).unwrap();
    }
    let mut after = Some(String::new());
    while let Some(key) = after {
        after = settle_art(conn, &key, limit).unwrap();
    }
}

#[test]
fn a_completed_file_wants_its_tracks_artwork_and_the_pinned_playlists_once() {
    let conn = device_with_art();
    pinned(&conn, Kind::Album, 10);
    pinned(&conn, Kind::Track, 3);
    pin(&conn, Kind::Playlist, 30);

    let mut added = want_art(&conn, Some(1)).unwrap();
    added.sort();
    assert_eq!(added, ["1", "10", "20", "m1-2-3-4"]);
    assert_eq!(want_art(&conn, Some(1)).unwrap(), Vec::<String>::new(), "a key already wanted");
    // Track 3's album artist 22 has an image, its track artist 21 none.
    assert_eq!(want_art(&conn, Some(3)).unwrap(), ["22"]);
    assert_eq!(wanted_art(&conn), ["1", "10", "20", "22", "m1-2-3-4"]);
    assert_totals(&conn);

    // A key held and wanted again is not one to fetch.
    conn.execute_batch("UPDATE dl.art SET wanted = 0, done = 1, bytes = 9 WHERE image_key = '10'")
        .unwrap();
    assert_eq!(want_art(&conn, Some(2)).unwrap(), Vec::<String>::new());
    assert!(art(&conn).contains(&("10".into(), true, true, 9)));
}

#[test]
fn without_a_track_only_the_pinned_playlists_artwork_is_wanted() {
    let conn = device_with_art();
    pinned(&conn, Kind::Album, 10);
    assert_eq!(want_art(&conn, None).unwrap(), Vec::<String>::new());
    pin(&conn, Kind::Playlist, 30);
    assert_eq!(want_art(&conn, None).unwrap(), ["m1-2-3-4"]);
    assert_eq!(want_art(&conn, None).unwrap(), Vec::<String>::new(), "a key already wanted");
    assert_eq!(wanted_art(&conn), ["m1-2-3-4"]);
}

#[test]
fn a_track_no_longer_wanted_wants_no_artwork() {
    let conn = device_with_art();
    pinned(&conn, Kind::Album, 10);
    unpin(&conn, Kind::Album, 10);
    conn.execute_batch("UPDATE dl.downloads SET wanted = 0").unwrap();
    assert_eq!(want_art(&conn, Some(1)).unwrap(), Vec::<String>::new());
    assert!(art(&conn).is_empty());
}

/// Pins the entity `id` of `kind` and leaves the sweep to the caller, as a playlist's pin needs
/// none for its artwork.
fn pin(conn: &Connection, kind: Kind, id: i64) {
    crate::downloads::pin(conn, kind, id, 100).unwrap();
}

/// Removes the pin on the entity `id` of `kind` without sweeping.
fn unpin(conn: &Connection, kind: Kind, id: i64) {
    crate::downloads::unpin(conn, kind, id).unwrap();
}

#[test]
fn a_recompute_wants_the_artwork_of_every_row_and_un_wants_the_rest_keeping_what_it_holds() {
    let conn = device_with_art();
    pinned(&conn, Kind::Album, 10);
    pinned(&conn, Kind::Track, 4);
    pin(&conn, Kind::Playlist, 30);
    conn.execute_batch(
        "INSERT INTO dl.art (image_key, wanted, done, bytes) VALUES ('99', 1, 1, 50), ('98', 1, 0, 0)",
    )
    .unwrap();

    for limit in [1, 2, 100] {
        recompute(&conn, limit);
        assert_eq!(wanted_art(&conn), ["1", "10", "12", "20", "m1-2-3-4"], "in slices of {limit}");
        // What an unwanted key holds stays for the deletion pass to remove.
        assert!(art(&conn).contains(&("99".into(), false, true, 50)));
        assert_totals(&conn);
    }

    // A row un-wanted but still holding its file keeps its artwork until the file goes.
    complete(&conn, 1, 10, "e", 0).unwrap();
    unpinned(&conn, Kind::Album, 10);
    unpin(&conn, Kind::Playlist, 30);
    recompute(&conn, 2);
    assert_eq!(wanted_art(&conn), ["1", "10", "12", "20"]);
    forget(&conn, &[1]).unwrap();
    recompute(&conn, 2);
    assert_eq!(wanted_art(&conn), ["12"]);
    assert_totals(&conn);
}

#[test]
fn a_steady_recompute_changes_nothing_and_one_begun_again_forgets_the_set_so_far() {
    let conn = device_with_art();
    pinned(&conn, Kind::Album, 10);
    recompute(&conn, 1);
    let before = art(&conn);
    recompute(&conn, 1);
    assert_eq!(art(&conn), before);
    gather_art(&conn, 0, 100).unwrap();
    conn.execute_batch("DELETE FROM dl.downloads").unwrap();
    recompute(&conn, 100);
    assert!(wanted_art(&conn).is_empty());
}

/// An `ArtPage` of `keys` going on after `next`.
fn page(keys: &[&str], next: Option<&str>) -> ArtPage {
    ArtPage { keys: keys.iter().map(|&k| k.into()).collect(), next: next.map(Into::into) }
}

#[test]
fn the_art_to_fetch_and_to_delete_is_read_in_bounded_slices_of_the_keys() {
    let conn = device_with_art();
    conn.execute_batch(
        "INSERT INTO dl.art (image_key, wanted, done) VALUES
             ('1', 1, 0), ('2', 1, 1), ('3', 0, 0), ('4', 1, 0), ('5', 0, 1), ('6', 1, 0)",
    )
    .unwrap();
    assert_eq!(art_due(&conn, "", 2, 100).unwrap(), page(&["1", "4"], Some("4")));
    assert_eq!(art_due(&conn, "4", 2, 100).unwrap(), page(&["6"], None));
    assert_eq!(art_due(&conn, "1", 5, 2).unwrap(), page(&[], Some("3")), "reads two rows");
    assert_eq!(art_unwanted(&conn, "", 1, 100).unwrap(), page(&["3"], Some("3")));
    assert_eq!(art_unwanted(&conn, "3", 5, 100).unwrap(), page(&["5"], None));
    assert_eq!(art_unwanted(&conn, "6", 5, 100).unwrap(), page(&[], None));
}

#[test]
fn a_fetch_is_held_only_while_its_key_is_wanted_and_its_bytes_are_in_the_summary() {
    let conn = device_with_art();
    conn.execute_batch("INSERT INTO dl.art (image_key, wanted) VALUES ('1', 1), ('2', 1)").unwrap();
    assert!(art_done(&conn, "1", 300).unwrap());
    conn.execute_batch("UPDATE dl.art SET wanted = 0 WHERE image_key = '2'").unwrap();
    assert!(!art_done(&conn, "2", 300).unwrap(), "un-wanted while its fetch was out");
    assert!(!art_done(&conn, "3", 300).unwrap(), "gone");
    assert_eq!(art(&conn), [("1".into(), true, true, 300), ("2".into(), false, false, 0)]);
    assert_eq!(summary(&conn).unwrap().art, Count { items: 1, bytes: 300 });
    assert_totals(&conn);
}

#[test]
fn forgetting_art_removes_the_unwanted_rows_and_marks_one_wanted_again_not_held() {
    let conn = device_with_art();
    conn.execute_batch(
        "INSERT INTO dl.art (image_key, wanted, done, bytes) \
         VALUES ('1', 0, 1, 30), ('2', 1, 1, 30), ('3', 0, 1, 30)",
    )
    .unwrap();
    forget_art(&conn, &["1".into(), "2".into(), "3".into()]).unwrap();
    assert_eq!(art(&conn), [("2".into(), true, false, 0)]);
    assert_eq!(summary(&conn).unwrap().art, Count::default());
    assert_totals(&conn);
}

#[test]
fn the_art_statements_read_through_keys() {
    let conn = device_with_art();
    let plan = |sql: &str| {
        let mut statement = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
        let rows: Vec<String> = statement
            .query_map([], |row| row.get::<_, String>(3))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        rows.join(" | ")
    };
    for sql in [
        "SELECT image_key, wanted, done FROM dl.art WHERE image_key > '1' \
         ORDER BY image_key LIMIT 4",
        "SELECT image_key FROM dl.art WHERE image_key > '1' ORDER BY image_key LIMIT 1 OFFSET 3",
        "SELECT track_id FROM dl.downloads WHERE track_id >= 1 ORDER BY track_id LIMIT 1 OFFSET 9",
    ] {
        let shown = plan(sql);
        assert!(shown.contains("SEARCH") && !shown.contains("TEMP B-TREE"), "{shown}");
    }
    let gather = plan(&format!(
        "WITH d(id) AS (SELECT track_id FROM dl.downloads WHERE track_id BETWEEN 1 AND 9) \
         SELECT CAST(image_id AS TEXT) FROM ({KEYS_OF_TRACKS})"
    ));
    assert!(!gather.contains("SCAN t") && !gather.contains("SCAN a"), "{gather}");
}
