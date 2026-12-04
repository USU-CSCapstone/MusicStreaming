use rusqlite::types::Value;
use serde_json::json;

use super::*;

const USER: i64 = 7;
const LIBRARY: i64 = 1;

/// A device database holding tracks 1 to 4 of library 1, the user's Liked Songs 50 (track 1), their
/// playlist 10 at version 4 whose items 1, 2 and 3 have adjacent keys, so an item put between them
/// renumbers the playlist, the track 4 they hid, and their recent searches 60 ("aurora", which
/// selected track 2) and 61 ("signal").
fn device() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    crate::create_schema(&conn).unwrap();
    for id in 1..=4 {
        conn.execute(
            "INSERT INTO tracks (id, library_id, album_id, file_size, title, sort_key,
                 artist_sort_key, album_sort_key, codec, container, lossless, sample_rate_hz,
                 channels, duration_us, added_at)
             VALUES (?1, 1, 1, 1, 'T', x'61', x'', x'', 'flac', 'flac', 1, 44100, 2, 1000, 0)",
            [id],
        )
        .unwrap();
    }
    conn.execute_batch(
        "INSERT INTO playlists (id, library_id, user_id, kind, title, folded, sort_key, pinned,
             version, created_at, modified_at, track_count, duration_us)
         VALUES (50, 1, 7, 'liked', 'Liked Songs', 'liked songs', x'6c', 1, 2, 0, 5, 1, 1000),
                (10, 1, 7, 'saved', 'Mix', 'mix', x'6d6978', 0, 4, 0, 6, 3, 3000);
         INSERT INTO playlist_items (playlist_id, key, library_id, track_id, added_at)
         VALUES (50, 100, 1, 1, 5), (10, 1, 1, 1, 6), (10, 2, 1, 2, 6), (10, 3, 1, 3, 6);
         INSERT INTO hidden_tracks (user_id, library_id, track_id, hidden_at) VALUES (7, 1, 4, 9);
         INSERT INTO recent_searches (id, user_id, library_id, query, folded, selected_type,
             selected_id, searched_at)
         VALUES (60, 7, 1, 'Aurora', 'aurora', 'track', 2, 10),
                (61, 7, 1, 'signal', 'signal', NULL, NULL, 11);",
    )
    .unwrap();
    conn
}

/// Every account row of the database, as text, in order.
fn dump(conn: &Connection) -> Vec<String> {
    let mut rows = Vec::new();
    for table in ["playlists", "playlist_items", "hidden_tracks", "recent_searches"] {
        let mut stmt = conn.prepare(&format!("SELECT * FROM {table} ORDER BY 1, 2")).unwrap();
        let columns = stmt.column_count();
        let found = stmt
            .query_map([], |row| {
                let cells: Vec<Value> = (0..columns).map(|i| row.get(i).unwrap()).collect();
                Ok(format!("{table} {cells:?}"))
            })
            .unwrap();
        rows.extend(found.map(Result::unwrap));
    }
    rows
}

/// `name` applied with `args` at time 100, as a device does.
fn run(conn: &Connection, name: &str, args: serde_json::Value) -> Result<Undo, Error> {
    apply(conn, USER, LIBRARY, name, &args.to_string(), 100)
}

/// Playlist `playlist`'s items as `(key, track ID)`, in key order.
fn items(conn: &Connection, playlist: i64) -> Vec<(i64, i64)> {
    conn.prepare("SELECT key, track_id FROM playlist_items WHERE playlist_id = ?1 ORDER BY key")
        .unwrap()
        .query_map([playlist], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

/// Playlist `playlist`'s version.
fn version(conn: &Connection, playlist: i64) -> i64 {
    conn.query_row("SELECT version FROM playlists WHERE id = ?1", [playlist], |r| r.get(0)).unwrap()
}

#[test]
fn revert_restores_exactly_the_rows_before_each_write() {
    let writes = [
        ("like", json!({ "trackId": "2" })),
        ("like", json!({ "trackId": "4" })),
        ("unlike", json!({ "trackId": "1" })),
        ("hide", json!({ "trackId": "1" })),
        ("hide", json!({ "trackId": "2" })),
        ("unhide", json!({ "trackId": "4" })),
        ("createPlaylist", json!({ "id": "77", "title": " New ", "items": ["1", "2", "2"] })),
        ("deletePlaylist", json!({ "playlistId": "10" })),
        ("deletePlaylist", json!({ "playlistId": "50" })),
        ("appendToPlaylist", json!({ "playlistId": "10", "items": ["4", "1"] })),
        ("appendToPlaylist", json!({ "playlistId": "50", "items": ["2", "1"] })),
        (
            "editPlaylist",
            json!({ "playlistId": "10", "baseVersion": 4, "title": "Renamed", "pinned": true,
                "description": "Words" }),
        ),
        (
            "editPlaylist",
            json!({ "playlistId": "10", "baseVersion": 4, "ops": [
                { "op": "add", "items": ["4"], "at": 1 }, { "op": "remove", "positions": [0] },
                { "op": "move", "positions": [1], "at": 0 } ] }),
        ),
        (
            "editPlaylist",
            json!({ "playlistId": "50", "baseVersion": 2,
                "ops": [{ "op": "add", "items": ["3", "4"] }] }),
        ),
        ("recordSearch", json!({ "id": "62", "query": "new" })),
        (
            "recordSearch",
            json!({ "id": "62", "query": " AURORA ",
            "selected": { "type": "track", "id": "3" } }),
        ),
        ("deleteSearch", json!({ "id": "60" })),
        ("clearSearches", json!({})),
    ];
    for (name, args) in writes {
        let conn = device();
        let before = dump(&conn);
        let undo = run(&conn, name, args.clone()).unwrap();
        assert_ne!(dump(&conn), before, "{name} {args} changed nothing");
        let undo: Undo = serde_json::from_str(&serde_json::to_string(&undo).unwrap()).unwrap();
        revert(&conn, &undo).unwrap();
        assert_eq!(dump(&conn), before, "{name} {args}");
    }
}

#[test]
fn a_like_makes_the_liked_songs_a_device_lacks_under_the_given_id_and_reverts_to_none() {
    let conn = device();
    conn.execute_batch(
        "DELETE FROM playlists WHERE id = 50; DELETE FROM playlist_items WHERE playlist_id = 50;",
    )
    .unwrap();
    let before = dump(&conn);
    assert!(matches!(run(&conn, "like", json!({ "trackId": "2" })), Err(Error::Invalid(_))));
    let taken = run(&conn, "like", json!({ "trackId": "2", "likedId": "10" }));
    assert!(matches!(taken, Err(Error::IdTaken)), "an ID another playlist has");
    assert_eq!(dump(&conn), before, "a refused like writes nothing");
    let undo = run(&conn, "like", json!({ "trackId": "2", "likedId": "88" })).unwrap();
    assert_eq!(items(&conn, 88), [(KEY_GAP, 2)]);
    let found = crate::liked::find(&conn, USER, LIBRARY).unwrap();
    assert_eq!(found, Some((88, 2)), "version 1, then the like");
    revert(&conn, &undo).unwrap();
    assert_eq!(dump(&conn), before);
}

#[test]
fn likes_and_hides_exclude_each_other_and_a_like_goes_first() {
    let conn = device();
    run(&conn, "like", json!({ "trackId": "4" })).unwrap();
    let hidden: i64 =
        conn.query_row("SELECT count(*) FROM hidden_tracks", [], |row| row.get(0)).unwrap();
    assert_eq!(hidden, 0);
    assert_eq!(items(&conn, 50), [(100 - KEY_GAP, 4), (100, 1)]);
    assert_eq!(version(&conn, 50), 3);
    run(&conn, "hide", json!({ "trackId": "1" })).unwrap();
    assert_eq!(items(&conn, 50), [(100 - KEY_GAP, 4)]);
    let totals: (i64, i64) = conn
        .query_row("SELECT track_count, duration_us FROM playlists WHERE id = 50", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert_eq!(totals, (1, 1000));
    // A track already in it stays where it is.
    run(&conn, "like", json!({ "trackId": "4" })).unwrap();
    assert_eq!(items(&conn, 50), [(100 - KEY_GAP, 4)]);
}

#[test]
fn an_edit_applies_whole_against_its_version_or_not_at_all() {
    let conn = device();
    let before = dump(&conn);
    let stale = json!({ "playlistId": "10", "baseVersion": 3, "title": "X" });
    assert!(matches!(run(&conn, "editPlaylist", stale), Err(Error::VersionConflict(4))));
    let range = json!({ "playlistId": "10", "baseVersion": 4, "title": "X",
        "ops": [{ "op": "remove", "positions": [0] }, { "op": "remove", "positions": [5] }] });
    assert!(matches!(run(&conn, "editPlaylist", range), Err(Error::Invalid(_))));
    for (args, wanted) in [
        (json!({ "playlistId": "99", "baseVersion": 1, "title": "X" }), "not found"),
        (json!({ "playlistId": "10", "baseVersion": 4 }), "must change something"),
        (json!({ "playlistId": "10", "baseVersion": 4, "ops": [] }), "must not be empty"),
        (json!({ "playlistId": "10", "baseVersion": 4, "title": " " }), "something in it"),
        (json!({ "playlistId": "50", "baseVersion": 2, "title": "X" }), "keeps its title"),
    ] {
        let error = run(&conn, "editPlaylist", args).unwrap_err().to_string();
        assert!(error.contains(wanted), "{error}");
    }
    assert_eq!(dump(&conn), before);
}

#[test]
fn an_edit_moves_items_by_position_and_renumbers_when_no_key_is_left_between() {
    let conn = device();
    let ops = json!([{ "op": "add", "items": ["4"], "at": 1 }]);
    run(&conn, "editPlaylist", json!({ "playlistId": "10", "baseVersion": 4, "ops": ops }))
        .unwrap();
    let tracks: Vec<i64> = items(&conn, 10).iter().map(|item| item.1).collect();
    assert_eq!(tracks, [1, 4, 2, 3]);
    assert_eq!(items(&conn, 10)[0].0, KEY_GAP, "renumbered, spaced out again");
    assert_eq!(version(&conn, 10), 5);
    let counted: (i64, i64) = conn
        .query_row("SELECT track_count, duration_us FROM playlists WHERE id = 10", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert_eq!(counted, (4, 4000));
}

#[test]
fn an_edit_names_the_tracks_it_puts_in_or_takes_out_before_it_is_made() {
    let conn = device();
    conn.execute_batch("ATTACH ':memory:' AS dl").unwrap();
    crate::downloads::create(&conn).unwrap();
    conn.execute_batch(
        "INSERT INTO dl.pins (kind, entity_id, pinned_at) VALUES ('playlist', 10, 0), ('playlist', 50, 0)",
    )
    .unwrap();
    // What `edited_tracks` reads of an edit of playlist 10 (tracks 1, 2, 3) by `ops`.
    let edited = |ops: serde_json::Value| {
        edited_tracks(&conn, LIBRARY, &json!({ "playlistId": "10", "ops": ops }).to_string())
    };
    assert_eq!(edited(json!([{ "op": "remove", "positions": [1] }])).unwrap(), [2]);
    // The second remove's positions are those the first left: tracks 1 and 3 go.
    let twice = json!([{ "op": "remove", "positions": [0] }, { "op": "remove", "positions": [1] }]);
    assert_eq!(edited(twice).unwrap(), [1, 3]);
    let swap = json!([{ "op": "remove", "positions": [2] }, { "op": "add", "items": ["3", "4"] }]);
    assert_eq!(edited(swap).unwrap(), [4]);
    // Track 9 is not in the library, so the add leaves it out and the remove takes track 1.
    let lacking =
        json!([{ "op": "add", "items": ["9"], "at": 0 }, { "op": "remove", "positions": [0] }]);
    assert_eq!(edited(lacking).unwrap(), [1]);
    // Nothing removed: the adds as named, the playlist not read.
    let adds =
        json!([{ "op": "move", "positions": [0], "at": 2 }, { "op": "add", "items": ["9"] }]);
    assert_eq!(edited(adds).unwrap(), [9]);
    assert!(edited(json!(null)).unwrap().is_empty());
    let beyond = edited(json!([{ "op": "remove", "positions": [3] }]));
    assert!(matches!(beyond, Err(Error::Invalid(_))));
    assert_eq!(items(&conn, 10).len(), 3, "read only");
}

#[test]
fn an_edit_of_liked_songs_names_what_the_write_gains_and_loses() {
    let conn = device();
    conn.execute_batch("ATTACH ':memory:' AS dl").unwrap();
    crate::downloads::create(&conn).unwrap();
    conn.execute_batch(
        "INSERT INTO dl.pins (kind, entity_id, pinned_at) VALUES ('playlist', 50, 0)",
    )
    .unwrap();
    // Liked Songs holds track 1: the add goes to the top and the remove then takes track 1.
    let ops = json!([{ "op": "add", "items": ["2"] }, { "op": "remove", "positions": [1] }]);
    let args = json!({ "playlistId": "50", "ops": ops }).to_string();
    assert_eq!(edited_tracks(&conn, LIBRARY, &args).unwrap(), [1, 2]);
    let plan = edit::plan_for(
        &conn,
        LIBRARY,
        50,
        true,
        vec![Op::Add { at: None, items: vec![2] }, Op::Remove { positions: vec![1] }],
        0,
    )
    .unwrap();
    let mut written: Vec<i64> = plan.gained.iter().chain(&plan.lost).copied().collect();
    written.sort();
    assert_eq!(written, [1, 2]);
}

#[test]
fn a_removal_from_a_playlist_with_no_pin_names_nothing_and_reads_nothing() {
    let conn = device();
    conn.execute_batch("ATTACH ':memory:' AS dl").unwrap();
    crate::downloads::create(&conn).unwrap();
    let args = json!({ "playlistId": "10", "ops": [{ "op": "remove", "positions": [0] }] });
    assert!(edited_tracks(&conn, LIBRARY, &args.to_string()).unwrap().is_empty());
    // Out of range would be refused had the playlist been read.
    let beyond = json!({ "playlistId": "10", "ops": [{ "op": "remove", "positions": [9] }] });
    assert!(edited_tracks(&conn, LIBRARY, &beyond.to_string()).unwrap().is_empty());
}

#[test]
fn a_removal_after_an_item_whose_track_is_gone_names_the_track_it_removes() {
    let conn = device();
    conn.execute_batch("ATTACH ':memory:' AS dl").unwrap();
    crate::downloads::create(&conn).unwrap();
    conn.execute_batch(
        "INSERT INTO dl.pins (kind, entity_id, pinned_at) VALUES ('playlist', 10, 0);
         INSERT INTO playlist_items (playlist_id, key, library_id, track_id, added_at)
         VALUES (10, 0, 1, 9, 6)",
    )
    .unwrap();
    // Items 9 (no track row), 1, 2, 3: the playlist holds the three, so position 0 is track 1.
    let args = json!({ "playlistId": "10", "ops": [{ "op": "remove", "positions": [0] }] });
    assert_eq!(edited_tracks(&conn, LIBRARY, &args.to_string()).unwrap(), [1]);
}

#[test]
fn a_playlist_is_created_under_a_free_id_and_an_append_names_no_version() {
    let conn = device();
    run(&conn, "createPlaylist", json!({ "id": "77", "title": "New", "items": ["3", "1"] }))
        .unwrap();
    assert_eq!(items(&conn, 77), [(KEY_GAP, 3), (2 * KEY_GAP, 1)]);
    assert_eq!(version(&conn, 77), 1);
    for id in ["77", "10"] {
        let taken = run(&conn, "createPlaylist", json!({ "id": id, "title": "Again" }));
        assert!(matches!(taken, Err(Error::IdTaken)));
    }
    run(&conn, "appendToPlaylist", json!({ "playlistId": "77", "items": ["2"] })).unwrap();
    assert_eq!(items(&conn, 77).last(), Some(&(3 * KEY_GAP, 2)));
    assert!(matches!(run(&conn, "bogus", json!({})), Err(Error::Invalid(_))));
}

#[test]
fn a_refusal_names_its_code_and_a_conflict_its_current_version() {
    let conn = device();
    let code = |name: &str, args: serde_json::Value| {
        run(&conn, name, args).unwrap_err().refusal().expect("a refusal")
    };
    let stale = code("editPlaylist", json!({ "playlistId": "10", "baseVersion": 1, "title": "X" }));
    assert_eq!((&stale["code"], &stale["currentVersion"]), (&json!("version_conflict"), &json!(4)));
    let missing = code("deletePlaylist", json!({ "playlistId": "99" }));
    assert_eq!(missing["code"], "not_found");
    assert_eq!(code("createPlaylist", json!({ "id": "10", "title": "A" }))["code"], "id_taken");
    assert_eq!(code("bogus", json!({}))["code"], "invalid");
    assert!(Error::Sql(rusqlite::Error::InvalidQuery).refusal().is_none());
}

/// The user's recent searches in library 1 as `(id, query)`, newest first.
fn searches(conn: &Connection) -> Vec<(i64, String)> {
    conn.prepare(
        "SELECT id, query FROM recent_searches WHERE user_id = 7 AND library_id = 1 \
         ORDER BY searched_at DESC, id DESC",
    )
    .unwrap()
    .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
    .unwrap()
    .map(Result::unwrap)
    .collect()
}

#[test]
fn a_search_replaces_the_same_words_and_only_the_newest_are_kept() {
    let conn = device();
    run(&conn, "recordSearch", json!({ "id": "62", "query": " Àurora " })).unwrap();
    assert_eq!(searches(&conn), [(62, "Àurora".to_owned()), (61, "signal".to_owned())]);
    for n in 0..crate::recent_searches::KEPT {
        let args = json!({ "id": (100 + n).to_string(), "query": format!("search {n}") });
        apply(&conn, USER, LIBRARY, "recordSearch", &args.to_string(), 200 + n).unwrap();
    }
    let kept = searches(&conn);
    assert_eq!(kept.len(), crate::recent_searches::KEPT as usize);
    assert_eq!(kept[0].1, format!("search {}", crate::recent_searches::KEPT - 1));
    assert!(!kept.iter().any(|(id, _)| *id == 62 || *id == 61), "pushed out by newer ones");
}

#[test]
fn a_search_that_cannot_be_kept_is_refused_and_one_not_held_is_no_change_to_delete() {
    let conn = device();
    let code = |args: serde_json::Value| {
        run(&conn, "recordSearch", args).unwrap_err().refusal().expect("a refusal")["code"].clone()
    };
    for invalid in [
        json!({ "id": "62", "query": "  ...  " }),
        json!({ "id": "62", "query": "x".repeat(501) }),
        json!({ "id": "0", "query": "a" }),
        json!({ "id": "62", "query": "a", "selected": { "type": "playlist", "id": "10" } }),
        json!({ "id": "62", "query": "a", "selected": { "type": "track", "id": "9" } }),
    ] {
        assert_eq!(code(invalid.clone()), "invalid", "{invalid}");
    }
    assert_eq!(code(json!({ "id": "61", "query": "other" })), "id_taken");
    let before = dump(&conn);
    run(&conn, "deleteSearch", json!({ "id": "99" })).unwrap();
    assert_eq!(dump(&conn), before);
}
