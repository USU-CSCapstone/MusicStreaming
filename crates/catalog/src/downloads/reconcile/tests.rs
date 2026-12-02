use super::*;
use crate::downloads::pin;
use crate::downloads::tests::{
    assert_totals, device, ids, pinned, plan, rows, stamps, sweep_all, unpinned, wanted,
};

/// The [`device`] with its albums 10–13 and artists 20–24 in the catalog.
fn catalog() -> Connection {
    let conn = device();
    for id in 10..=13 {
        add_album(&conn, id);
    }
    for id in 20..=24 {
        add_artist(&conn, id);
    }
    conn
}

/// Adds the album `id` to library 1.
fn add_album(conn: &Connection, id: i64) {
    conn.execute(
        "INSERT INTO albums (id, library_id, sort_key, artist_sort_key, added_at)
         VALUES (?1, 1, x'', x'', 0)",
        [id],
    )
    .unwrap();
}

/// Adds the artist `id` to library 1.
fn add_artist(conn: &Connection, id: i64) {
    conn.execute(
        "INSERT INTO artists (id, library_id, sort_key, added_at) VALUES (?1, 1, x'', 0)",
        [id],
    )
    .unwrap();
}

/// Adds tracks 1000 to 20999 to library 1 and album 10, all in playlist 32, and pins it.
fn big_playlist(conn: &Connection) {
    conn.execute_batch(
        "WITH RECURSIVE n(id) AS (SELECT 1000 UNION ALL SELECT id + 1 FROM n WHERE id < 20999)
         INSERT INTO tracks (id, library_id, album_id, file_size, title, sort_key, artist_sort_key,
             album_sort_key, codec, container, lossless, sample_rate_hz, channels, duration_us,
             added_at)
         SELECT id, 1, 10, 1, 'T', x'61', x'', x'', 'flac', 'flac', 1, 44100, 2, 1000, 0 FROM n;
         INSERT INTO playlists (id, library_id, user_id, title, folded, sort_key, created_at,
             modified_at)
         VALUES (32, 1, 7, 'C', 'c', x'63', 0, 0);
         INSERT INTO playlist_items (playlist_id, key, library_id, track_id, added_at)
         SELECT 32, id, 1, id, 0 FROM tracks WHERE id >= 1000;",
    )
    .unwrap();
    pinned(conn, Kind::Playlist, 32);
    assert_eq!(wanted(conn).len(), 20_000);
}

/// Each call of [`scope_reconcile`] in slices of `limit` until none remain, with what remained.
fn scope_all(conn: &Connection, limit: u32) -> Vec<u32> {
    let mut remaining = vec![scope_reconcile(conn, limit).unwrap()];
    while remaining.last() != Some(&0) {
        remaining.push(scope_reconcile(conn, limit).unwrap());
    }
    remaining
}

/// A pin as (kind, entity, sample track, sample position, gone).
type Pin = (String, i64, Option<i64>, Option<i64>, i64);

/// The pins.
fn pins(conn: &Connection) -> Vec<Pin> {
    conn.prepare(
        "SELECT kind, entity_id, sample_track_id, sample_position, gone FROM dl.pins ORDER BY 1, 2",
    )
    .unwrap()
    .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
    .unwrap()
    .map(Result::unwrap)
    .collect()
}

/// A pin as [`pins`] lists it, not gone.
fn held(kind: &str, id: i64, track: i64, position: Option<i64>) -> Pin {
    (kind.to_owned(), id, Some(track), position, 0)
}

#[test]
fn a_touched_album_artist_and_track_each_recompute_what_they_reach() {
    for (touched, reached) in [
        (Touched { albums: vec![10], ..Touched::default() }, vec![1, 2]),
        (Touched { artists: vec![21], ..Touched::default() }, vec![2, 3]),
        // Credited only on album 11
        (Touched { artists: vec![22], ..Touched::default() }, vec![3]),
        (Touched { tracks: vec![4], ..Touched::default() }, vec![4]),
        (Touched { tracks: vec![5, 6], ..Touched::default() }, vec![]),
    ] {
        // A pin writes no row until a sweep, so what a reconcile reaches is what the library pin
        // wants. A touched artist reaches its tracks through a pin on it.
        let conn = device();
        pin(&conn, Kind::Library, 1, 100).unwrap();
        for &artist in &touched.artists {
            pin(&conn, Kind::Artist, artist, 100).unwrap();
        }
        reconcile(&conn, &touched, 100).unwrap();
        assert_eq!(wanted(&conn), reached, "{touched:?}");
        assert_totals(&conn);
    }
}

#[test]
fn a_touched_artist_reaches_its_tracks_only_when_pinned() {
    // Artist 21 (credited on tracks) and 22 (on an album) carry gone pins, and 23 none.
    let conn = device();
    pin(&conn, Kind::Library, 1, 100).unwrap();
    pin(&conn, Kind::Artist, 21, 100).unwrap();
    pin(&conn, Kind::Artist, 22, 100).unwrap();
    conn.execute("UPDATE dl.pins SET gone = 1 WHERE kind = 'artist'", []).unwrap();
    let before = conn.total_changes();
    reconcile(&conn, &Touched { artists: vec![21, 22, 23], ..Touched::default() }, 100).unwrap();
    assert_eq!(conn.total_changes(), before);

    pin(&conn, Kind::Artist, 21, 100).unwrap();
    reconcile(&conn, &Touched { artists: vec![21, 23], ..Touched::default() }, 100).unwrap();
    assert_eq!(wanted(&conn), [2, 3]);
}

#[test]
fn a_deleted_track_is_unwanted_from_its_id() {
    let conn = device();
    pinned(&conn, Kind::Album, 10);
    conn.execute_batch(
        "UPDATE dl.downloads SET state = 'done', bytes = 9 WHERE track_id = 1;
         DELETE FROM tracks WHERE id IN (1, 2);",
    )
    .unwrap();
    reconcile(&conn, &Touched { tracks: vec![1, 2], ..Touched::default() }, 100).unwrap();
    assert!(wanted(&conn).is_empty());
    // The one holding a file stays for the deletion pass.
    assert_eq!(rows(&conn), [1]);
    assert_totals(&conn);
}

#[test]
fn a_reconcile_over_rows_already_right_writes_nothing() {
    let conn = device();
    pinned(&conn, Kind::Album, 10);
    pinned(&conn, Kind::Track, 3);
    conn.execute_batch(
        "UPDATE tracks SET audio_rev = 4, extras_rev = 6;
         UPDATE dl.downloads SET state = 'done', bytes = 9, audio_rev = 4, extras_rev = 6
             WHERE track_id = 1;
         UPDATE dl.downloads SET state = 'unplayable', audio_rev = 4, extras_rev = 7
             WHERE track_id = 2;
         INSERT INTO dl.downloads (track_id, wanted, state, bytes, audio_rev, extras_rev)
             VALUES (4, 0, 'done', 9, 3, 6);",
    )
    .unwrap();
    let before = conn.total_changes();
    let touched = Touched { tracks: vec![1, 2, 3, 4, 900], albums: vec![10], artists: vec![21] };
    reconcile(&conn, &touched, 100).unwrap();
    assert_eq!(conn.total_changes(), before);
}

#[test]
fn replaced_audio_queues_a_done_or_unplayable_row_again() {
    let conn = device();
    pinned(&conn, Kind::Album, 10);
    conn.execute_batch(
        "UPDATE dl.downloads SET state = 'done', bytes = 9, etag = 'a', audio_rev = 0,
             error = 'decode' WHERE track_id = 1;
         UPDATE dl.downloads SET state = 'unplayable', etag = 'b', audio_rev = 0, error = 'decode'
             WHERE track_id = 2;
         UPDATE tracks SET audio_rev = 1 WHERE id IN (1, 2);",
    )
    .unwrap();
    reconcile(&conn, &Touched { albums: vec![10], ..Touched::default() }, 100).unwrap();
    type Download = (i64, String, i64, Option<String>, Option<String>);
    let found: Vec<Download> = conn
        .prepare("SELECT track_id, state, bytes, etag, error FROM dl.downloads ORDER BY 1")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    let queued =
        |id, bytes, etag: &str| (id, "queued".to_owned(), bytes, Some(etag.to_owned()), None);
    assert_eq!(found, [queued(1, 9, "a"), queued(2, 0, "b")]);
    assert_eq!(wanted(&conn), [1, 2]);
    assert_totals(&conn);
}

#[test]
fn extras_behind_the_track_are_cleared_by_reconcile_and_by_sweep() {
    for pass in ["reconcile", "sweep"] {
        let conn = device();
        pinned(&conn, Kind::Album, 10);
        // Behind (1 and the unwanted 4), equal (2) and ahead (3) of the track's 5.
        conn.execute_batch(
            "UPDATE tracks SET extras_rev = 5;
             UPDATE dl.downloads SET extras_rev = 4 WHERE track_id = 1;
             UPDATE dl.downloads SET extras_rev = 5 WHERE track_id = 2;
             INSERT INTO dl.downloads (track_id, wanted, state, bytes, extras_rev)
                 VALUES (3, 0, 'done', 9, 6), (4, 0, 'done', 9, 4);",
        )
        .unwrap();
        if pass == "reconcile" {
            reconcile(&conn, &Touched { tracks: vec![1, 2, 3, 4], ..Touched::default() }, 100)
                .unwrap();
        } else {
            sweep_all(&conn, 2, &[1, 2]);
        }
        let revisions: Vec<Option<i64>> = conn
            .prepare("SELECT extras_rev FROM dl.downloads ORDER BY track_id")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert_eq!(revisions, [None, Some(5), Some(6), None], "{pass}");
    }
}

#[test]
fn an_account_side_change_reconciles_what_it_moved_in_or_out() {
    let conn = device();
    conn.execute_batch(
        "INSERT INTO playlist_items (playlist_id, key, library_id, track_id, added_at)
         VALUES (31, 2, 1, 1, 0)",
    )
    .unwrap();
    pinned(&conn, Kind::Playlist, 31);
    pinned(&conn, Kind::Album, 12);
    assert_eq!(wanted(&conn), [1, 4]);

    for (change, after) in [
        // An item removed from a pinned playlist
        ("DELETE FROM playlist_items WHERE playlist_id = 31 AND track_id = 1", vec![4]),
        // A hidden track of a pinned album shown again, then hidden
        ("DELETE FROM hidden_tracks", vec![4, 5]),
        ("INSERT INTO hidden_tracks VALUES (7, 1, 5, 0)", vec![4]),
        // The pinned playlist deleted, its track still wanted by album 12
        (
            "DELETE FROM playlist_items WHERE playlist_id = 31; DELETE FROM playlists WHERE id = 31",
            vec![4],
        ),
    ] {
        scope_mark(&conn).unwrap();
        conn.execute_batch(change).unwrap();
        scope_all(&conn, 1);
        assert_eq!(wanted(&conn), after, "{change}");
    }
    assert_eq!(rows(&conn), [4]);
    assert_totals(&conn);
}

#[test]
fn hiding_or_showing_a_track_of_a_pinned_playlist_is_reconciled() {
    // Playlist 30 holds tracks 4 and the hidden 5, so each is in both sets before or after.
    let conn = device();
    pinned(&conn, Kind::Playlist, 30);
    assert_eq!(wanted(&conn), [4]);
    for (change, after) in [
        ("DELETE FROM hidden_tracks", vec![4, 5]),
        ("INSERT INTO hidden_tracks VALUES (7, 1, 4, 0)", vec![5]),
    ] {
        scope_mark(&conn).unwrap();
        conn.execute_batch(change).unwrap();
        scope_all(&conn, 500);
        assert_eq!(wanted(&conn), after, "{change}");
    }
}

#[test]
fn marked_twice_the_first_mark_stands() {
    let conn = device();
    pinned(&conn, Kind::Playlist, 31);
    scope_mark(&conn).unwrap();
    conn.execute_batch("INSERT INTO playlist_items VALUES (31, 2, 1, 1, 0)").unwrap();
    // The first change's reconcile never ran.
    scope_mark(&conn).unwrap();
    conn.execute_batch("INSERT INTO playlist_items VALUES (31, 3, 1, 2, 0)").unwrap();
    scope_all(&conn, 500);
    assert_eq!(wanted(&conn), [1, 2, 4]);
}

#[test]
fn a_deleted_pinned_playlist_is_unwanted() {
    let conn = device();
    pinned(&conn, Kind::Playlist, 31);
    scope_mark(&conn).unwrap();
    conn.execute_batch(
        "DELETE FROM playlist_items WHERE playlist_id = 31; DELETE FROM playlists WHERE id = 31;",
    )
    .unwrap();
    assert_eq!(scope_all(&conn, 10), [0]);
    assert!(rows(&conn).is_empty());
}

#[test]
fn one_item_added_to_a_large_pinned_playlist_reconciles_one_track() {
    let conn = device();
    big_playlist(&conn);
    scope_mark(&conn).unwrap();
    conn.execute_batch("INSERT INTO playlist_items VALUES (32, 1, 1, 1, 0)").unwrap();
    let before = conn.total_changes();
    assert_eq!(scope_reconcile(&conn, 500).unwrap(), 0);
    // The track noted, its row inserted and counted in the totals, the note removed.
    assert_eq!(conn.total_changes() - before, 4);
    assert_eq!(wanted(&conn).len(), 20_001);
}

#[test]
fn a_deleted_large_pinned_playlist_is_reconciled_in_calls_of_500() {
    let conn = device();
    big_playlist(&conn);
    scope_mark(&conn).unwrap();
    conn.execute_batch("DELETE FROM playlist_items; DELETE FROM playlists WHERE id = 32;").unwrap();
    // The sets changing after the first call neither add to the calls nor keep them going.
    let mut remaining = vec![scope_reconcile(&conn, 500).unwrap()];
    conn.execute_batch(
        "INSERT INTO playlists (id, library_id, user_id, title, folded, sort_key,
            created_at, modified_at) VALUES (32, 1, 7, 'C', 'c', x'63', 0, 0);
         INSERT INTO playlist_items VALUES (32, 1, 1, 20999, 0);",
    )
    .unwrap();
    remaining.extend(scope_all(&conn, 500));
    let expected: Vec<u32> = (0..40).rev().map(|n| n * 500).collect();
    assert_eq!(remaining, expected);
    assert_eq!(wanted(&conn), [20999], "the last call recomputed the track brought back");
    assert_eq!(rows(&conn), [20999]);
    assert_totals(&conn);
}

#[test]
fn an_album_recreated_under_a_new_id_keeps_its_pin_and_rows() {
    let conn = catalog();
    add_album(&conn, 40);
    pinned(&conn, Kind::Album, 10);
    // Also pinned already, empty: the two pins become one.
    pin(&conn, Kind::Album, 40, 200).unwrap();
    conn.execute_batch(
        "UPDATE dl.downloads SET state = 'done', bytes = 9 WHERE track_id = 1;
         UPDATE tracks SET album_id = 40 WHERE album_id = 10;
         DELETE FROM albums WHERE id = 10;",
    )
    .unwrap();
    assert!(follow_pins(&conn, true, 100).unwrap().is_empty());
    assert_eq!(pins(&conn), [held("album", 40, 1, None)]);
    assert_eq!(wanted(&conn), [1, 2]);
    reconcile(
        &conn,
        &Touched { tracks: vec![1, 2], albums: vec![10, 40], ..Touched::default() },
        100,
    )
    .unwrap();
    assert_eq!(wanted(&conn), [1, 2]);
    assert_eq!(rows(&conn), [1, 2]);
    assert_totals(&conn);
}

#[test]
fn an_artist_recreated_under_a_new_id_keeps_its_pin() {
    let conn = catalog();
    pinned(&conn, Kind::Artist, 20);
    pinned(&conn, Kind::Artist, 22);
    add_artist(&conn, 50);
    add_artist(&conn, 52);
    // A track the new artist 50 has that 20 had not: following re-reads the reach.
    conn.execute_batch(
        "UPDATE track_artists SET artist_id = 50 WHERE artist_id = 20;
         INSERT INTO track_artists VALUES (1, 2, 1, 50, NULL);
         UPDATE album_artists SET artist_id = 52 WHERE artist_id = 22;
         DELETE FROM artists WHERE id IN (20, 22);",
    )
    .unwrap();
    assert!(follow_pins(&conn, true, 100).unwrap().is_empty());
    assert_eq!(pins(&conn), [held("artist", 50, 1, Some(0)), held("artist", 52, 3, Some(0))]);
    assert_eq!(wanted(&conn), [1, 2, 3]);
}

#[test]
fn an_album_emptied_in_one_slice_and_deleted_in_the_next_keeps_its_pin() {
    let conn = catalog();
    pinned(&conn, Kind::Album, 10);
    add_album(&conn, 40);
    conn.execute_batch("UPDATE tracks SET album_id = 40 WHERE album_id = 10").unwrap();
    assert!(follow_pins(&conn, false, 100).unwrap().is_empty());
    reconcile(&conn, &Touched { tracks: vec![1, 2], albums: vec![40], ..Touched::default() }, 100)
        .unwrap();

    conn.execute_batch("DELETE FROM albums WHERE id = 10").unwrap();
    assert!(follow_pins(&conn, false, 100).unwrap().is_empty());
    assert!(follow_pins(&conn, true, 100).unwrap().is_empty());
    assert_eq!(pins(&conn), [held("album", 40, 1, None)]);
    assert_eq!(wanted(&conn), [1, 2]);
}

#[test]
fn an_artist_uncredited_in_one_slice_and_deleted_in_the_next_keeps_its_pin() {
    let conn = catalog();
    pinned(&conn, Kind::Artist, 20);
    add_artist(&conn, 50);
    conn.execute_batch("UPDATE track_artists SET artist_id = 50 WHERE artist_id = 20").unwrap();
    assert!(follow_pins(&conn, false, 100).unwrap().is_empty());

    conn.execute_batch("DELETE FROM artists WHERE id = 20").unwrap();
    assert!(follow_pins(&conn, false, 100).unwrap().is_empty());
    assert!(follow_pins(&conn, true, 100).unwrap().is_empty());
    assert_eq!(pins(&conn), [held("artist", 50, 1, Some(0))]);
    assert_eq!(wanted(&conn), [1]);
}

#[test]
fn a_pin_whose_album_is_deleted_is_gone_only_once_settled() {
    let conn = catalog();
    pinned(&conn, Kind::Album, 10);
    // Deleted before its tracks are re-pointed: kept while unsettled.
    conn.execute_batch("DELETE FROM albums WHERE id = 10").unwrap();
    assert!(follow_pins(&conn, false, 100).unwrap().is_empty());
    assert_eq!(pins(&conn), [held("album", 10, 1, None)]);
    assert_eq!(wanted(&conn), [1, 2]);

    add_album(&conn, 40);
    conn.execute_batch("UPDATE tracks SET album_id = 40 WHERE album_id = 10").unwrap();
    assert!(follow_pins(&conn, false, 100).unwrap().is_empty());
    assert_eq!(pins(&conn), [held("album", 40, 1, None)]);

    conn.execute_batch("DELETE FROM tracks WHERE album_id = 40; DELETE FROM albums WHERE id = 40")
        .unwrap();
    assert!(follow_pins(&conn, false, 100).unwrap().is_empty());
    assert_eq!(pins(&conn)[0].4, 0);
    assert_eq!(follow_pins(&conn, true, 100).unwrap(), [(Kind::Album, 40)]);
    assert_eq!(pins(&conn)[0].4, 1);
    assert!(follow_pins(&conn, true, 100).unwrap().is_empty(), "said once");
}

#[test]
fn a_track_or_playlist_pin_whose_entity_is_deleted_cannot_be_followed() {
    let conn = catalog();
    pinned(&conn, Kind::Track, 3);
    pinned(&conn, Kind::Playlist, 31);
    conn.execute_batch(
        "DELETE FROM tracks WHERE id = 3;
         DELETE FROM playlist_items WHERE playlist_id = 31; DELETE FROM playlists WHERE id = 31;",
    )
    .unwrap();
    assert!(follow_pins(&conn, false, 100).unwrap().is_empty());
    assert_eq!(follow_pins(&conn, true, 100).unwrap(), [(Kind::Track, 3), (Kind::Playlist, 31)]);
    assert!(pins(&conn).iter().all(|pin| pin.4 == 1));
    // A gone pin wants nothing: the deleted track's row goes with it.
    assert!(!rows(&conn).contains(&3));
}

#[test]
fn a_pin_takes_a_new_sample_when_its_own_leaves_it() {
    let conn = catalog();
    pinned(&conn, Kind::Album, 10);
    pinned(&conn, Kind::Artist, 21);
    pinned(&conn, Kind::Playlist, 30);
    let before = conn.total_changes();
    assert!(follow_pins(&conn, true, 100).unwrap().is_empty());
    assert_eq!(conn.total_changes(), before, "every sample still its own");

    conn.execute_batch(
        "UPDATE tracks SET album_id = 11 WHERE id = 1;
         UPDATE track_artists SET artist_id = 23 WHERE track_id = 2;
         DELETE FROM playlist_items WHERE playlist_id = 30 AND track_id = 4;",
    )
    .unwrap();
    assert!(follow_pins(&conn, true, 100).unwrap().is_empty());
    assert_eq!(
        pins(&conn),
        [held("album", 10, 2, None), held("artist", 21, 3, Some(0)), held("playlist", 30, 5, None)]
    );
}

#[test]
fn an_album_recreated_over_two_slices_holds_its_moved_rows_in_grace_until_the_pin_follows() {
    let conn = catalog();
    add_album(&conn, 40);
    pinned(&conn, Kind::Album, 10);
    conn.execute("UPDATE dl.downloads SET state = 'done', bytes = 9", []).unwrap();
    let touched = Touched { tracks: vec![1, 2], albums: vec![10, 40], ..Touched::default() };

    // The first slice moves track 1, then a whole catch-up ends with album 10 still holding 2.
    conn.execute("UPDATE tracks SET album_id = 40 WHERE id = 1", []).unwrap();
    assert!(follow_pins(&conn, false, 500).unwrap().is_empty());
    reconcile(&conn, &touched, 500).unwrap();
    assert!(follow_pins(&conn, true, 600).unwrap().is_empty());
    assert_eq!(stamps(&conn), [(1, Some(500)), (2, None)]);

    // The second slice moves track 2 and deletes album 10: the pin follows its sample.
    conn.execute_batch(
        "UPDATE tracks SET album_id = 40 WHERE id = 2; DELETE FROM albums WHERE id = 10;",
    )
    .unwrap();
    assert!(follow_pins(&conn, false, 700).unwrap().is_empty());
    reconcile(&conn, &touched, 700).unwrap();
    assert!(follow_pins(&conn, true, 800).unwrap().is_empty());
    assert_eq!(pins(&conn), [held("album", 40, 2, None)]);
    assert_eq!(wanted(&conn), [1, 2]);
    assert_eq!(stamps(&conn), [(1, None), (2, None)]);
    let done = ids(&conn, "SELECT track_id FROM dl.downloads WHERE state = 'done' ORDER BY 1");
    assert_eq!(done, [1, 2]);
}

#[test]
fn a_pin_marked_gone_stamps_what_it_unwants_now() {
    let conn = catalog();
    pinned(&conn, Kind::Album, 10);
    conn.execute_batch(
        "UPDATE dl.downloads SET state = 'done', bytes = 9; DELETE FROM albums WHERE id = 10;",
    )
    .unwrap();
    assert_eq!(follow_pins(&conn, true, 500).unwrap(), [(Kind::Album, 10)]);
    assert_eq!(stamps(&conn), [(1, Some(500)), (2, Some(500))]);
}

#[test]
fn a_row_wanted_again_and_unwanted_again_gets_a_fresh_stamp() {
    let conn = device();
    pinned(&conn, Kind::Album, 10);
    conn.execute("UPDATE dl.downloads SET state = 'done', bytes = 9", []).unwrap();
    let touched = Touched { tracks: vec![1], ..Touched::default() };
    for (album, now, stamp) in
        [(11, 500, Some(500)), (10, 600, None), (11, 700, Some(700)), (11, 800, Some(700))]
    {
        conn.execute("UPDATE tracks SET album_id = ?1 WHERE id = 1", [album]).unwrap();
        reconcile(&conn, &touched, now).unwrap();
        assert_eq!(stamps(&conn)[0], (1, stamp), "at {now}");
    }
}

#[test]
fn a_playlist_removal_and_a_hide_stamp_what_they_unwant_0() {
    let conn = device();
    pinned(&conn, Kind::Playlist, 31);
    pinned(&conn, Kind::Album, 10);
    conn.execute("UPDATE dl.downloads SET state = 'done', bytes = 9", []).unwrap();
    for change in [
        "DELETE FROM playlist_items WHERE playlist_id = 31",
        "INSERT INTO hidden_tracks VALUES (7, 1, 1, 0)",
    ] {
        scope_mark(&conn).unwrap();
        conn.execute_batch(change).unwrap();
        scope_all(&conn, 500);
    }
    assert_eq!(stamps(&conn), [(1, Some(0)), (2, None), (4, Some(0))]);
}

#[test]
fn a_mark_left_when_the_sidecar_turned_idle_does_not_stand_for_the_next_change() {
    let conn = device();
    pinned(&conn, Kind::Playlist, 31);
    scope_mark(&conn).unwrap();
    unpinned(&conn, Kind::Playlist, 31);
    assert_eq!(scope_reconcile(&conn, 500).unwrap(), 0);

    // Track 1 was in no set the old mark holds.
    conn.execute("INSERT INTO playlist_items VALUES (30, 4, 1, 1, 0)", []).unwrap();
    pinned(&conn, Kind::Playlist, 30);
    assert_eq!(wanted(&conn), [1, 4]);
    scope_mark(&conn).unwrap();
    conn.execute("DELETE FROM playlist_items WHERE playlist_id = 30 AND track_id = 1", []).unwrap();
    scope_all(&conn, 500);
    assert_eq!(wanted(&conn), [4]);
}

#[test]
fn with_no_pins_and_no_rows_nothing_is_written() {
    let conn = device();
    let before = conn.total_changes();
    let touched = Touched { tracks: vec![1, 2], albums: vec![10], artists: vec![20, 22] };
    reconcile(&conn, &touched, 100).unwrap();
    scope_mark(&conn).unwrap();
    conn.execute_batch("DELETE FROM hidden_tracks").unwrap();
    let deleted = conn.changes();
    assert_eq!(scope_reconcile(&conn, 500).unwrap(), 0);
    assert!(follow_pins(&conn, true, 100).unwrap().is_empty());
    assert_eq!(conn.total_changes() - before, deleted);
    // Neither scope call read the sets, so neither made its table.
    assert_eq!(ids(&conn, "SELECT count(*) FROM temp.sqlite_schema"), [0]);
}

#[test]
fn every_statement_searches_by_key_from_its_set() {
    let conn = catalog();
    conn.execute_batch("CREATE TEMP TABLE dl_scope_todo (id INTEGER PRIMARY KEY)").unwrap();
    let json = "[1]";
    let mut checked = Vec::new();
    for sql in touched_statements() {
        checked.push(plan(&conn, &sql, params![0, json, json, json]));
    }
    for sql in scope_statements() {
        checked.push(plan(&conn, &sql, params![1]));
    }
    checked.push(plan(&conn, SCOPE, params![]));
    for steps in checked {
        let shown = steps.iter().map(|(_, _, step)| step.as_str()).collect::<Vec<_>>().join("\n");
        for (_, _, step) in &steps {
            // Only the set's own rows are read through; the hidden tracks are the scope's own,
            // or read once for the user.
            let allowed = !step.starts_with("SCAN")
                || step.starts_with("SCAN j")
                || step.starts_with("SCAN json_each")
                || step.starts_with("SCAN x")
                || step.starts_with("SCAN temp.dl_scope_todo")
                || step.starts_with("SCAN main.hidden_tracks")
                || step == "SCAN CONSTANT ROW";
            assert!(allowed, "{step}\n{shown}");
        }
    }
}

#[test]
fn an_album_recreated_while_one_of_its_tracks_is_missing_keeps_its_pin_on_the_moved_tracks() {
    // The track that goes missing and stays on album 10, and the one retitled onto album 40:
    // the pin's sample is track 1, so it is the one left behind, then the one that moves.
    for (missing, moved) in [(1, 2), (2, 1)] {
        let conn = catalog();
        add_album(&conn, 40);
        pinned(&conn, Kind::Album, 10);
        assert_eq!(pins(&conn), [held("album", 10, 1, None)]);
        conn.execute("UPDATE dl.downloads SET state = 'done', bytes = 9", []).unwrap();

        // A scan finds one file gone: the server keeps the track on album 10, which survives.
        conn.execute("UPDATE tracks SET missing_since = 5 WHERE id = ?1", [missing]).unwrap();
        assert!(follow_pins(&conn, true, 200).unwrap().is_empty());
        reconcile(&conn, &Touched { tracks: vec![missing], ..Touched::default() }, 200).unwrap();
        assert_eq!(pins(&conn), [held("album", 10, moved, None)], "missing {missing}");

        // The album is retitled: the track still there moves to the new album 40.
        conn.execute("UPDATE tracks SET album_id = 40 WHERE id = ?1", [moved]).unwrap();
        assert!(follow_pins(&conn, true, 200).unwrap().is_empty());
        let touched = Touched { tracks: vec![moved], albums: vec![10, 40], ..Touched::default() };
        reconcile(&conn, &touched, 200).unwrap();
        assert_eq!(pins(&conn), [held("album", 40, moved, None)], "missing {missing}");
        assert_eq!(wanted(&conn), [moved], "missing {missing}");
        assert_totals(&conn);
    }
}

#[test]
fn an_artist_recreated_while_one_of_its_tracks_is_missing_keeps_its_pin_on_the_moved_track() {
    let conn = catalog();
    add_artist(&conn, 51);
    pinned(&conn, Kind::Artist, 21);
    assert_eq!(pins(&conn), [held("artist", 21, 2, Some(0))]);
    conn.execute("UPDATE dl.downloads SET state = 'done', bytes = 9", []).unwrap();

    // Track 2 goes missing, so the sample is taken from track 3; then the artist is renamed, and
    // only the credit of the track still there moves to the new artist 51.
    conn.execute_batch("UPDATE tracks SET missing_since = 5 WHERE id = 2").unwrap();
    assert!(follow_pins(&conn, true, 200).unwrap().is_empty());
    reconcile(&conn, &Touched { tracks: vec![2], ..Touched::default() }, 200).unwrap();
    assert_eq!(pins(&conn), [held("artist", 21, 3, Some(0))]);
    assert_eq!(wanted(&conn), [2, 3], "a missing track keeps its complete file while pinned");
    conn.execute_batch("UPDATE track_artists SET artist_id = 51 WHERE track_id = 3").unwrap();
    assert!(follow_pins(&conn, true, 200).unwrap().is_empty());
    assert_eq!(pins(&conn), [held("artist", 51, 3, Some(0))]);
    // The missing track the old artist keeps is no longer under a pin.
    assert_eq!(wanted(&conn), [3]);
    assert_totals(&conn);
}

#[test]
fn a_pin_whose_every_track_is_missing_stays_as_it_is() {
    let conn = catalog();
    pinned(&conn, Kind::Album, 10);
    pinned(&conn, Kind::Artist, 21);
    let before = pins(&conn);
    // A drive not mounted: nothing leads anywhere, and nothing is given up.
    conn.execute_batch("UPDATE tracks SET missing_since = 5").unwrap();
    assert!(follow_pins(&conn, true, 200).unwrap().is_empty());
    assert_eq!(pins(&conn), before);
    conn.execute_batch("UPDATE tracks SET missing_since = NULL").unwrap();
    assert!(follow_pins(&conn, true, 200).unwrap().is_empty());
    assert_eq!(pins(&conn), before);
}
