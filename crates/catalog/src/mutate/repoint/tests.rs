use rusqlite::Connection;
use rusqlite::types::Value;

use super::super::{Effect, Error, Writer, revert};
use super::{Fate, Place, Places, Repointed};

const USER: i64 = 7;
const OTHER: i64 = 8;
const LIBRARY: i64 = 1;

/// A device database (as the server's, for the rows this write reads) holding tracks 1 (1000 µs,
/// on an album with image 11), 2 (3000 µs, image 22) and 3 (500 µs, image 33) of library 1 and
/// track 9 of library 2. The user's playlist 10 holds tracks 1, 3, 1, 2 under keys 100 to 400,
/// added at 11 to 14; their playlist 20 holds 3 and 1 under keys 100 and 200, added at 21 and 22;
/// and their Liked Songs 50 holds track 1, liked at 51. Another user's playlist 30 and Liked Songs
/// 60 each hold track 1, and they hid track 2.
fn device() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    crate::create_schema(&conn).unwrap();
    for (id, library, duration) in [(1, 1, 1000), (2, 1, 3000), (3, 1, 500), (9, 2, 700)] {
        conn.execute(
            "INSERT INTO albums (id, library_id, sort_key, artist_sort_key, image_id, added_at)
             VALUES (?1, ?2, x'61', x'', ?1 * 11, 0)",
            [id, library],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO tracks (id, library_id, album_id, file_size, title, sort_key,
                 artist_sort_key, album_sort_key, codec, container, lossless, sample_rate_hz,
                 channels, duration_us, added_at)
             VALUES (?1, ?2, ?1, 1, 'T', x'61', x'', x'', 'flac', 'flac', 1, 44100, 2, ?3, 0)",
            [id, library, duration],
        )
        .unwrap();
    }
    conn.execute_batch(
        "INSERT INTO playlists (id, library_id, user_id, kind, title, folded, sort_key, pinned,
             version, created_at, modified_at, track_count, duration_us, image_key)
         VALUES (10, 1, 7, 'saved', 'Mix', 'mix', x'6d', 0, 4, 0, 6, 4, 5500, '11'),
                (20, 1, 7, 'saved', 'Two', 'two', x'74', 0, 2, 0, 6, 2, 1500, '33'),
                (50, 1, 7, 'liked', 'Liked Songs', 'liked songs', x'6c', 1, 3, 0, 5, 1, 1000, NULL),
                (30, 1, 8, 'saved', 'Theirs', 'theirs', x'74', 0, 1, 0, 6, 1, 1000, '11'),
                (60, 1, 8, 'liked', 'Liked Songs', 'liked songs', x'6c', 1, 1, 0, 5, 1, 1000, NULL);
         INSERT INTO playlist_items (playlist_id, key, library_id, track_id, added_at)
         VALUES (10, 100, 1, 1, 11), (10, 200, 1, 3, 12), (10, 300, 1, 1, 13), (10, 400, 1, 2, 14),
                (20, 100, 1, 3, 21), (20, 200, 1, 1, 22), (50, 100, 1, 1, 51),
                (30, 100, 1, 1, 31), (60, 100, 1, 1, 61);
         INSERT INTO hidden_tracks (user_id, library_id, track_id, hidden_at) VALUES (8, 1, 2, 81);",
    )
    .unwrap();
    conn
}

/// The user's re-point of `from` onto `to` at time 100, and the effects it reported in order.
fn repoint(
    conn: &Connection,
    from: i64,
    to: i64,
    places: Places,
) -> (Result<Repointed, Error>, Vec<Effect>) {
    let mut effects = Vec::new();
    let mut report = |effect| {
        effects.push(effect);
        Ok(())
    };
    let done = Writer::new(conn, USER, LIBRARY, 100, &mut report).repoint(from, to, places);
    (done, effects)
}

/// Every account row of the database, as text, in order; of one user's alone when `user` names
/// them.
fn dump(conn: &Connection, user: Option<i64>) -> Vec<String> {
    let mut rows = Vec::new();
    for (table, sql) in [
        ("playlists", "SELECT * FROM playlists WHERE ?1 IS NULL OR user_id = ?1 ORDER BY id"),
        (
            "playlist_items",
            "SELECT i.* FROM playlist_items i JOIN playlists p ON p.id = i.playlist_id \
             WHERE ?1 IS NULL OR p.user_id = ?1 ORDER BY 1, 2",
        ),
        (
            "hidden_tracks",
            "SELECT * FROM hidden_tracks WHERE ?1 IS NULL OR user_id = ?1 ORDER BY 1, 2, 3",
        ),
    ] {
        let mut stmt = conn.prepare(sql).unwrap();
        let columns = stmt.column_count();
        let found = stmt
            .query_map([user], |row| {
                let cells: Vec<Value> = (0..columns).map(|i| row.get(i).unwrap()).collect();
                Ok(format!("{table} {cells:?}"))
            })
            .unwrap();
        rows.extend(found.map(Result::unwrap));
    }
    rows
}

/// Playlist `playlist`'s items as `(key, track, added_at)`, in key order.
fn items(conn: &Connection, playlist: i64) -> Vec<(i64, i64, i64)> {
    conn.prepare(
        "SELECT key, track_id, added_at FROM playlist_items WHERE playlist_id = ?1 ORDER BY key",
    )
    .unwrap()
    .query_map([playlist], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
    .unwrap()
    .map(Result::unwrap)
    .collect()
}

/// Playlist `playlist`'s `(track_count, duration_us, image_key, version, modified_at)`.
fn totals(conn: &Connection, playlist: i64) -> (i64, i64, Option<String>, i64, i64) {
    conn.query_row(
        "SELECT track_count, duration_us, image_key, version, modified_at FROM playlists \
         WHERE id = ?1",
        [playlist],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )
    .unwrap()
}

/// The tracks `user` hid in library 1, as `(track, hidden_at)`.
fn hidden(conn: &Connection, user: i64) -> Vec<(i64, i64)> {
    conn.prepare(
        "SELECT track_id, hidden_at FROM hidden_tracks WHERE user_id = ?1 AND library_id = 1 \
         ORDER BY track_id",
    )
    .unwrap()
    .query_map([user], |row| Ok((row.get(0)?, row.get(1)?)))
    .unwrap()
    .map(Result::unwrap)
    .collect()
}

/// A place in a playlist.
fn place(playlist: i64, key: i64, added_at: i64) -> Place {
    Place { playlist, key, added_at }
}

const ALL: Places<'static> = Places::All { replacement: false };

#[test]
fn places_are_repointed() {
    let conn = device();
    repoint(&conn, 1, 2, ALL).0.unwrap();
    // In place: each item keeps its key and time, and a track held twice is held twice still.
    assert_eq!(items(&conn, 10), [(100, 2, 11), (200, 3, 12), (300, 2, 13), (400, 2, 14)]);
    assert_eq!(items(&conn, 20), [(100, 3, 21), (200, 2, 22)]);
    // Two items 2000 µs longer; images 22 and 33 left, so the first alone.
    assert_eq!(totals(&conn, 10), (4, 9500, Some("22".to_owned()), 5, 100));
    // Image 33 still comes first.
    assert_eq!(totals(&conn, 20), (2, 3500, Some("33".to_owned()), 3, 100));
    assert_eq!(items(&conn, 50), [(100, 2, 51)]);
    assert_eq!(totals(&conn, 50), (1, 3000, None, 4, 100));
}

#[test]
fn only_the_items_named_move() {
    let conn = device();
    // The other user's item, one holding track 3, and one that is not there are passed over;
    // one named twice moves once.
    let named = [(10, 300), (20, 200), (30, 100), (10, 200), (99, 1), (10, 300)];
    let done = repoint(&conn, 1, 2, Places::Only(&named)).0.unwrap();
    assert_eq!(done.items, [place(10, 300, 13), place(20, 200, 22)]);
    assert_eq!(items(&conn, 10), [(100, 1, 11), (200, 3, 12), (300, 2, 13), (400, 2, 14)]);
    assert_eq!(items(&conn, 20), [(100, 3, 21), (200, 2, 22)]);
    assert_eq!(totals(&conn, 10).1, 7500);
    assert_eq!(items(&conn, 50), [(100, 1, 51)], "the like was not named");
    assert_eq!(items(&conn, 30), [(100, 1, 31)]);

    // A hide stays with its track.
    let conn = device();
    conn.execute("INSERT INTO hidden_tracks VALUES (7, 1, 3, 77)", []).unwrap();
    let done = repoint(&conn, 3, 2, Places::Only(&[(10, 200)])).0.unwrap();
    assert_eq!((done.items, done.hide), (vec![place(10, 200, 12)], None));
    assert_eq!(hidden(&conn, USER), [(3, 77)]);
}

#[test]
fn a_like_is_kept_once() {
    // Liked both: the target's like stays where and when it was, and the source's goes.
    let conn = device();
    conn.execute_batch(
        "INSERT INTO playlist_items VALUES (50, 200, 1, 2, 52);
         UPDATE playlists SET track_count = 2, duration_us = 4000 WHERE id = 50;",
    )
    .unwrap();
    let done = repoint(&conn, 1, 2, ALL).0.unwrap();
    assert_eq!(items(&conn, 50), [(200, 2, 52)]);
    assert_eq!(totals(&conn, 50), (1, 3000, None, 4, 100));
    assert_eq!(done.likes, [Fate::Dropped(place(50, 100, 51))]);
    assert!(!done.items.contains(&place(50, 100, 51)));

    // The source liked twice: the first moves, the other goes.
    let conn = device();
    conn.execute_batch(
        "INSERT INTO playlist_items VALUES (50, 200, 1, 1, 52);
         UPDATE playlists SET track_count = 2, duration_us = 2000 WHERE id = 50;",
    )
    .unwrap();
    let done = repoint(&conn, 1, 2, ALL).0.unwrap();
    assert_eq!(items(&conn, 50), [(100, 2, 51)]);
    assert_eq!(totals(&conn, 50), (1, 3000, None, 4, 100));
    assert_eq!(done.likes, [Fate::Moved(place(50, 100, 51)), Fate::Dropped(place(50, 200, 52))]);
}

#[test]
fn a_like_does_not_cross_a_hide() {
    let conn = device();
    conn.execute("INSERT INTO hidden_tracks VALUES (7, 1, 2, 77)", []).unwrap();
    let done = repoint(&conn, 1, 2, ALL).0.unwrap();
    assert!(items(&conn, 50).is_empty());
    assert_eq!(totals(&conn, 50), (0, 0, None, 4, 100));
    assert_eq!(done.likes, [Fate::Dropped(place(50, 100, 51))]);
    assert_eq!(hidden(&conn, USER), [(2, 77)], "the target stays hidden, from when it was");
    // A playlist keeps a hidden track in its place.
    assert_eq!(items(&conn, 20), [(100, 3, 21), (200, 2, 22)]);

    // Another user's hide of the target is theirs: this user's like moves.
    let conn = device();
    let done = repoint(&conn, 1, 2, ALL).0.unwrap();
    assert_eq!(done.likes, [Fate::Moved(place(50, 100, 51))]);
}

#[test]
fn a_hide_moves_only_onto_a_replacement() {
    // The user hid track 1 at 77, and so does not like it.
    let hid = || {
        let conn = device();
        conn.execute_batch(
            "DELETE FROM playlist_items WHERE playlist_id = 50;
             UPDATE playlists SET track_count = 0, duration_us = 0 WHERE id = 50;
             INSERT INTO hidden_tracks VALUES (7, 1, 1, 77);",
        )
        .unwrap();
        conn
    };
    let conn = hid();
    let done = repoint(&conn, 1, 2, Places::All { replacement: true }).0.unwrap();
    assert_eq!((done.hide, hidden(&conn, USER)), (Some(Fate::Moved(77)), vec![(2, 77)]));

    let conn = hid();
    let done = repoint(&conn, 1, 2, Places::All { replacement: false }).0.unwrap();
    assert_eq!((done.hide, hidden(&conn, USER)), (Some(Fate::Dropped(77)), vec![]));

    // The target's own marks win: a hide it has keeps its time, and a like stays.
    let conn = hid();
    conn.execute("INSERT INTO hidden_tracks VALUES (7, 1, 2, 88)", []).unwrap();
    let done = repoint(&conn, 1, 2, Places::All { replacement: true }).0.unwrap();
    assert_eq!((done.hide, hidden(&conn, USER)), (Some(Fate::Dropped(77)), vec![(2, 88)]));

    let conn = hid();
    conn.execute("INSERT INTO playlist_items VALUES (50, 100, 1, 2, 52)", []).unwrap();
    let done = repoint(&conn, 1, 2, Places::All { replacement: true }).0.unwrap();
    assert_eq!((done.hide, hidden(&conn, USER)), (Some(Fate::Dropped(77)), vec![]));
    assert_eq!(items(&conn, 50), [(100, 2, 52)]);
}

#[test]
fn the_write_reports_what_it_did() {
    use Effect::{Hidden, Item, Liked, Playlist};
    // A like moves: each item, then each playlist once its items are written, artwork and
    // all, then the like the source lost and the target gained.
    let conn = device();
    let (done, effects) = repoint(&conn, 1, 2, ALL);
    let items =
        vec![place(10, 100, 11), place(10, 300, 13), place(20, 200, 22), place(50, 100, 51)];
    let moved = Repointed { items, likes: vec![Fate::Moved(place(50, 100, 51))], hide: None };
    assert_eq!(done.unwrap(), moved);
    let kept = |playlist, key| Item { playlist, key, kept: true };
    assert_eq!(
        effects,
        [
            kept(10, 100),
            kept(10, 300),
            Playlist { id: 10 },
            Playlist { id: 10 },
            kept(20, 200),
            Playlist { id: 20 },
            kept(50, 100),
            Playlist { id: 50 },
            Liked { track: 1, liked: false },
            Liked { track: 2, liked: true },
        ]
    );

    // A like is dropped: its item is deleted, and the target gains nothing.
    let conn = device();
    conn.execute("INSERT INTO hidden_tracks VALUES (7, 1, 2, 77)", []).unwrap();
    let (done, effects) = repoint(&conn, 1, 2, Places::Only(&[(50, 100)]));
    let dropped = vec![Fate::Dropped(place(50, 100, 51))];
    assert_eq!(done.unwrap(), Repointed { items: vec![], likes: dropped, hide: None });
    assert_eq!(
        effects,
        [
            Item { playlist: 50, key: 100, kept: false },
            Playlist { id: 50 },
            Liked { track: 1, liked: false },
        ]
    );

    // A hide moves, and one is dropped: the source's goes, then the target's comes.
    for (replacement, hide, gained) in
        [(true, Fate::Moved(77), true), (false, Fate::Dropped(77), false)]
    {
        let conn = device();
        conn.execute_batch(
            "DELETE FROM playlist_items WHERE playlist_id IN (10, 20, 50);
             INSERT INTO hidden_tracks VALUES (7, 1, 1, 77);",
        )
        .unwrap();
        let (done, effects) = repoint(&conn, 1, 2, Places::All { replacement });
        assert_eq!(done.unwrap(), Repointed { items: vec![], likes: vec![], hide: Some(hide) });
        let mut wanted = vec![Hidden { track: 1, hidden: false }];
        wanted.extend(gained.then_some(Hidden { track: 2, hidden: true }));
        assert_eq!(effects, wanted, "replacement {replacement}");
    }
}

#[test]
fn another_users_places_and_marks_are_left() {
    let conn = device();
    let theirs = dump(&conn, Some(OTHER));
    repoint(&conn, 1, 2, Places::All { replacement: true }).0.unwrap();
    assert_eq!(dump(&conn, Some(OTHER)), theirs);
    assert_eq!(items(&conn, 30), [(100, 1, 31)]);
    assert_eq!(items(&conn, 60), [(100, 1, 61)]);
    assert_eq!(hidden(&conn, OTHER), [(2, 81)]);
}

#[test]
fn a_track_is_not_repointed_onto_itself_nor_across_libraries() {
    let conn = device();
    let before = dump(&conn, None);
    assert!(matches!(repoint(&conn, 1, 1, ALL).0, Err(Error::Invalid(_))));
    for (from, to) in [(1, 9), (9, 1), (1, 99), (99, 1)] {
        let (done, effects) = repoint(&conn, from, to, ALL);
        assert!(matches!(done, Err(Error::NotFound)), "{from} onto {to}");
        assert!(effects.is_empty());
    }
    // Another library's re-point of the same tracks reaches nothing of this one.
    let mut none = |_| Ok(());
    let done = Writer::new(&conn, USER, 2, 100, &mut none).repoint(1, 2, ALL);
    assert!(matches!(done, Err(Error::NotFound)));
    assert_eq!(dump(&conn, None), before);
}

#[test]
fn revert_restores_the_rows_before_a_repoint() {
    // Liked, so the like moves; hid instead, so the hide moves or is dropped; liked, with a hide
    // of another track, which stays.
    let hid = "DELETE FROM playlist_items WHERE playlist_id = 50; \
               INSERT INTO hidden_tracks VALUES (7, 1, 1, 77);";
    let other = "INSERT INTO hidden_tracks VALUES (7, 1, 3, 77);";
    for (replacement, sql) in [(true, ""), (true, hid), (false, hid), (true, other)] {
        let conn = device();
        // A device holds its own account's rows alone.
        conn.execute_batch("DELETE FROM playlists WHERE user_id = 8; DELETE FROM playlist_items WHERE playlist_id IN (30, 60); DELETE FROM hidden_tracks WHERE user_id = 8;").unwrap();
        conn.execute_batch(sql).unwrap();
        let before = dump(&conn, None);
        let mut none = |_| Ok(());
        let mut w = Writer::new(&conn, USER, LIBRARY, 100, &mut none).recording();
        w.repoint(1, 2, Places::All { replacement }).unwrap();
        let undo = w.undo();
        assert_ne!(dump(&conn, None), before);
        revert(&conn, &undo).unwrap();
        assert_eq!(dump(&conn, None), before, "replacement {replacement}, {sql}");
    }
}
