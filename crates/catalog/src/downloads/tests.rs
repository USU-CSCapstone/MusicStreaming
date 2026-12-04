use super::*;

/// A device database with an empty sidecar attached as `dl` and created. Library 1 holds:
///
/// | track | album | track artist | also |
/// |---|---|---|---|
/// | 1 | 10 | 20 | |
/// | 2 | 10 | 21 | |
/// | 3 | 11 (album artist 22) | 21 | |
/// | 4 | 12 | 23 | in playlists 30 and 31 |
/// | 5 | 12 | 23 | in playlist 30, hidden by user 7 |
/// | 6 | 12 | 23 | missing |
///
/// and library 2 holds track 7 (album 13, artist 24).
pub(super) fn device() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    crate::create_schema(&conn).unwrap();
    conn.execute_batch("ATTACH ':memory:' AS dl").unwrap();
    create(&conn).unwrap();
    for (id, library, album, artist, missing) in [
        (1, 1, 10, 20, None),
        (2, 1, 10, 21, None),
        (3, 1, 11, 21, None),
        (4, 1, 12, 23, None),
        (5, 1, 12, 23, None),
        (6, 1, 12, 23, Some(5)),
        (7, 2, 13, 24, None),
    ] {
        conn.execute(
            "INSERT INTO tracks (id, library_id, album_id, file_size, missing_since, title,
                 sort_key, artist_sort_key, album_sort_key, codec, container, lossless,
                 sample_rate_hz, channels, duration_us, added_at)
             VALUES (?1, ?2, ?3, 1, ?4, 'T', x'61', x'', x'', 'flac', 'flac', 1, 44100, 2, 1000, 0)",
            params![id, library, album, missing],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO track_artists (library_id, track_id, position, artist_id)
             VALUES (?1, ?2, 0, ?3)",
            params![library, id, artist],
        )
        .unwrap();
    }
    conn.execute_batch(
        "INSERT INTO album_artists (library_id, album_id, position, artist_id) VALUES (1, 11, 0, 22);
         INSERT INTO playlists (id, library_id, user_id, title, folded, sort_key, created_at,
             modified_at)
         VALUES (30, 1, 7, 'A', 'a', x'61', 0, 0), (31, 1, 7, 'B', 'b', x'62', 0, 0);
         INSERT INTO playlist_items (playlist_id, key, library_id, track_id, added_at)
         VALUES (30, 1, 1, 4, 0), (30, 2, 1, 5, 0), (30, 3, 1, 4, 0), (31, 1, 1, 4, 0);
         INSERT INTO hidden_tracks (user_id, library_id, track_id, hidden_at) VALUES (7, 1, 5, 0);",
    )
    .unwrap();
    conn
}

/// The IDs of `sql`'s rows, in order.
pub(super) fn ids(conn: &Connection, sql: &str) -> Vec<i64> {
    conn.prepare(sql)
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

/// The tracks wanted.
pub(super) fn wanted(conn: &Connection) -> Vec<i64> {
    ids(conn, "SELECT track_id FROM dl.downloads WHERE wanted = 1 ORDER BY 1")
}

/// Every row's track.
pub(super) fn rows(conn: &Connection) -> Vec<i64> {
    ids(conn, "SELECT track_id FROM dl.downloads ORDER BY 1")
}

/// Every row's track and `unwanted_at`.
pub(super) fn stamps(conn: &Connection) -> Vec<(i64, Option<i64>)> {
    conn.prepare("SELECT track_id, unwanted_at FROM dl.downloads ORDER BY 1")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

/// Sweeps library 1 whole, stamping what it un-wants `unwanted_at`.
fn settle(conn: &Connection, unwanted_at: i64) {
    let mut from = Some(0);
    while let Some(start) = from {
        from = sweep(conn, 1, start, 1000, unwanted_at).unwrap();
    }
}

/// Pins the entity `id` of `kind` at 100, then sweeps library 1 as the caller would.
pub(super) fn pinned(conn: &Connection, kind: Kind, id: i64) {
    pin(conn, kind, id, 100).unwrap();
    settle(conn, 100);
}

/// Unpins the entity `id` of `kind`, then sweeps library 1 with the stamp 0 as the caller would.
pub(super) fn unpinned(conn: &Connection, kind: Kind, id: i64) {
    unpin(conn, kind, id).unwrap();
    settle(conn, 0);
}

/// A whole sweep of library 1 in slices of `limit`, stamping what it un-wants 0, checking after
/// each slice that the tracks wanted below where the next starts are those of `all`.
pub(super) fn sweep_all(conn: &Connection, limit: u32, all: &[i64]) {
    let below =
        |ids: &[i64], end: i64| ids.iter().copied().filter(|&id| id < end).collect::<Vec<_>>();
    let mut from = 0;
    let library = ids(conn, "SELECT id FROM tracks WHERE library_id = 1 ORDER BY id");
    while let Some(next) = sweep(conn, 1, from, limit, 0).unwrap() {
        let covered = library.iter().filter(|&&id| id >= from && id < next).count();
        assert_eq!(covered, limit as usize, "the slice from {from} covers `limit` tracks");
        assert_eq!(below(&wanted(conn), next), below(all, next), "after the slice from {from}");
        from = next;
    }
    assert_eq!(wanted(conn), all);
}

/// Asserts that `download_totals` holds what counting `downloads` and `art` gives.
pub(super) fn assert_totals(conn: &Connection) {
    let read = |sql: &str| -> Vec<(String, String, i64, i64, i64)> {
        conn.prepare(sql)
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    };
    let kept = read(
        "SELECT kind, state, wanted, items, bytes FROM dl.download_totals WHERE items <> 0
         ORDER BY 1, 2, 3",
    );
    let counted = read(
        "SELECT * FROM (
             SELECT 'track', state, wanted, count(*), sum(bytes) FROM dl.downloads
             GROUP BY state, wanted
             UNION ALL
             SELECT 'art', iif(done, 'done', 'queued') AS s, wanted, count(*), sum(bytes)
             FROM dl.art GROUP BY s, wanted)
         ORDER BY 1, 2, 3",
    );
    assert_eq!(kept, counted);
    let empty: i64 = conn
        .query_row(
            "SELECT count(*) FROM dl.download_totals WHERE items = 0 AND bytes <> 0",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(empty, 0);
}

#[test]
fn each_path_wants_its_tracks_until_its_pin_goes() {
    for (kind, id, reached) in [
        (Kind::Library, 1, vec![1, 2, 3, 4]),
        (Kind::Album, 10, vec![1, 2]),
        (Kind::Track, 3, vec![3]),
        (Kind::Artist, 20, vec![1]),
        (Kind::Artist, 22, vec![3]),
        (Kind::Playlist, 30, vec![4]),
    ] {
        let conn = device();
        pin(&conn, kind, id, 100).unwrap();
        assert!(rows(&conn).is_empty(), "{kind:?} {id}: a pin writes its pin alone");
        sweep_all(&conn, 2, &reached);
        assert_totals(&conn);

        unpin(&conn, kind, id).unwrap();
        assert_eq!(wanted(&conn), reached, "{kind:?} {id}: an unpin removes its pin alone");
        sweep_all(&conn, 2, &[]);
        assert!(wanted(&conn).is_empty(), "{kind:?} {id} unpinned");
        assert!(rows(&conn).is_empty(), "{kind:?} {id}: rows holding nothing are deleted");
        assert_totals(&conn);
    }
}

#[test]
fn a_track_in_two_pinned_playlists_stays_wanted_when_one_is_unpinned() {
    let conn = device();
    pinned(&conn, Kind::Playlist, 30);
    pinned(&conn, Kind::Playlist, 31);
    unpinned(&conn, Kind::Playlist, 30);
    assert_eq!(wanted(&conn), [4]);
    unpinned(&conn, Kind::Playlist, 31);
    assert!(wanted(&conn).is_empty());
}

#[test]
fn a_hidden_track_is_not_wanted() {
    let conn = device();
    pinned(&conn, Kind::Track, 5);
    assert!(rows(&conn).is_empty());
    // The same track pinned while not hidden is wanted, so the hiding is what left it out.
    conn.execute_batch("DELETE FROM hidden_tracks").unwrap();
    pinned(&conn, Kind::Track, 5);
    assert_eq!(wanted(&conn), [5]);
}

#[test]
fn a_missing_track_is_wanted_only_while_its_row_is_done() {
    let conn = device();
    pinned(&conn, Kind::Track, 6);
    assert!(rows(&conn).is_empty());

    // Track 1 goes missing while queued: it leaves the queue.
    pinned(&conn, Kind::Track, 1);
    conn.execute_batch("UPDATE tracks SET missing_since = 5 WHERE id = 1").unwrap();
    sweep_all(&conn, 10, &[]);
    assert!(rows(&conn).is_empty());

    // A complete file of a missing track stays wanted, and a done row is wanted again when pinned.
    conn.execute_batch(
        "INSERT INTO dl.downloads (track_id, wanted, state, bytes) VALUES (6, 0, 'done', 9);
         INSERT INTO dl.downloads (track_id, wanted) VALUES (1, 0);
         UPDATE dl.downloads SET state = 'done', bytes = 9 WHERE track_id = 1;
         UPDATE dl.downloads SET wanted = 1 WHERE track_id = 1;",
    )
    .unwrap();
    sweep_all(&conn, 10, &[1, 6]);
    unpinned(&conn, Kind::Track, 6);
    assert_eq!(wanted(&conn), [1]);
    assert_eq!(rows(&conn), [1, 6]);
    pinned(&conn, Kind::Track, 6);
    assert_eq!(wanted(&conn), [1, 6]);

    // Its file fetched or queued again, it is no longer wanted.
    for state in ["downloading", "queued"] {
        conn.execute("UPDATE dl.downloads SET state = ?1, wanted = 1 WHERE track_id = 6", [state])
            .unwrap();
        sweep_all(&conn, 10, &[1]);
    }
    assert_totals(&conn);
}

#[test]
fn an_unwanted_row_holding_something_stays_for_the_deletion_pass() {
    let conn = device();
    pinned(&conn, Kind::Artist, 23);
    pinned(&conn, Kind::Album, 10);
    pinned(&conn, Kind::Track, 3);
    assert_eq!(wanted(&conn), [1, 2, 3, 4]);
    conn.execute_batch(
        "UPDATE dl.downloads SET state = 'failed', bytes = 50 WHERE track_id = 1;
         UPDATE dl.downloads SET state = 'downloading' WHERE track_id = 2;
         INSERT INTO dl.lyrics VALUES (3, x'');
         UPDATE dl.downloads SET state = 'failed' WHERE track_id = 4;
         INSERT INTO dl.waveforms VALUES (4, x'01');",
    )
    .unwrap();
    assert_totals(&conn);
    unpinned(&conn, Kind::Album, 10);
    unpinned(&conn, Kind::Track, 3);
    unpinned(&conn, Kind::Artist, 23);
    assert!(wanted(&conn).is_empty());
    // Each is kept by one thing it holds: bytes, a fetch under way, lyrics, a waveform.
    let states: Vec<(i64, String)> = conn
        .prepare("SELECT track_id, state FROM dl.downloads ORDER BY track_id")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    let states: Vec<(i64, &str)> = states.iter().map(|(id, s)| (*id, s.as_str())).collect();
    assert_eq!(states, [(1, "failed"), (2, "downloading"), (3, "queued"), (4, "failed")]);
    assert_totals(&conn);
}

#[test]
fn a_gone_pin_wants_nothing_until_pinned_again() {
    for (kind, id, reached) in [
        (Kind::Library, 1, vec![1, 2, 3, 4]),
        (Kind::Album, 10, vec![1, 2]),
        (Kind::Track, 3, vec![3]),
        (Kind::Artist, 20, vec![1]),
        (Kind::Artist, 22, vec![3]),
        (Kind::Playlist, 30, vec![4]),
    ] {
        let conn = device();
        pin(&conn, kind, id, 100).unwrap();
        sweep_all(&conn, 10, &reached);
        conn.execute_batch("UPDATE dl.pins SET gone = 1").unwrap();
        sweep_all(&conn, 10, &[]);

        pin(&conn, kind, id, 200).unwrap();
        sweep_all(&conn, 10, &reached);
        let pins: (i64, i64) = conn
            .query_row("SELECT pinned_at, gone FROM dl.pins", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(pins, (100, 0), "{kind:?} {id}");
    }
}

#[test]
fn a_pin_keeps_a_sample_of_what_it_covers() {
    let conn = device();
    conn.execute_batch(
        "INSERT INTO track_artists (library_id, track_id, position, artist_id) VALUES (1, 2, 1, 25)",
    )
    .unwrap();
    for (kind, id, sample) in [
        (Kind::Track, 3, (Some(3), None, None)),
        (Kind::Album, 11, (Some(3), None, None)),
        (Kind::Artist, 25, (Some(2), Some(1), Some("track"))),
        // Credited only as album 11's album artist, at its first place.
        (Kind::Artist, 22, (Some(3), Some(0), Some("album"))),
        (Kind::Playlist, 31, (Some(4), None, None)),
        (Kind::Library, 2, (Some(7), None, None)),
        (Kind::Album, 99, (None, None, None)),
    ] {
        pin(&conn, kind, id, 100).unwrap();
        let found: (Option<i64>, Option<i64>, Option<String>) = conn
            .query_row(
                "SELECT sample_track_id, sample_position, sample_credit FROM dl.pins
                 WHERE kind = ?1 AND entity_id = ?2",
                params![kind.name(), id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        let found = (found.0, found.1, found.2.as_deref());
        assert_eq!(found, sample, "{kind:?} {id}");
    }
}

#[test]
fn a_track_gone_from_the_catalog_is_unwanted_by_the_sweep_over_its_id() {
    let conn = device();
    pin(&conn, Kind::Album, 10, 100).unwrap();
    conn.execute_batch(
        "DELETE FROM tracks WHERE id = 2;
         INSERT INTO dl.downloads (track_id, wanted) VALUES (900, 1);",
    )
    .unwrap();
    sweep_all(&conn, 1, &[1]);
    assert_eq!(rows(&conn), [1]);
}

#[test]
fn totals_follow_every_change_and_uncounted_columns_fire_nothing() {
    let conn = device();
    pinned(&conn, Kind::Artist, 23);
    pinned(&conn, Kind::Album, 10);
    assert_totals(&conn);
    for sql in [
        "UPDATE dl.downloads SET state = 'downloading' WHERE track_id = 1",
        "UPDATE dl.downloads SET state = 'done', bytes = 700 WHERE track_id = 1",
        "UPDATE dl.downloads SET bytes = 30 WHERE track_id = 2",
        "UPDATE dl.downloads SET wanted = 0 WHERE track_id = 4",
        "DELETE FROM dl.downloads WHERE track_id = 2",
        "INSERT INTO dl.art (image_key, wanted) VALUES ('5', 1), ('m1-2-3-4', 1)",
        "UPDATE dl.art SET done = 1, bytes = 500 WHERE image_key = 'm1-2-3-4'",
        "UPDATE dl.art SET done = 1 WHERE image_key = '5'",
        "UPDATE dl.art SET bytes = 20 WHERE image_key = '5'",
        "UPDATE dl.art SET wanted = 0 WHERE image_key = '5'",
        "DELETE FROM dl.art WHERE image_key = '5'",
    ] {
        conn.execute_batch(sql).unwrap();
        assert_totals(&conn);
    }
    let art: i64 = conn
        .query_row("SELECT sum(bytes) FROM dl.download_totals WHERE kind = 'art'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(art, 500);

    let before = conn.total_changes();
    conn.execute_batch(
        "UPDATE dl.downloads SET variant = 'original', audio_rev = 1, extras_rev = 1, size = 9,
             etag = 'e', attempts = 1, retry_at = 5, error = 'x', unwanted_at = 5",
    )
    .unwrap();
    assert_eq!(conn.total_changes() - before, conn.changes(), "only the rows themselves");
}

#[test]
fn the_sweep_after_an_unpin_stamps_what_it_unwants_0() {
    let conn = device();
    pinned(&conn, Kind::Album, 10);
    pinned(&conn, Kind::Track, 3);
    conn.execute_batch("UPDATE dl.downloads SET state = 'done', bytes = 5").unwrap();
    assert_eq!(stamps(&conn), [(1, None), (2, None), (3, None)]);
    unpinned(&conn, Kind::Album, 10);
    assert_eq!(stamps(&conn), [(1, Some(0)), (2, Some(0)), (3, None)]);
}

#[test]
fn a_sweep_stamps_a_row_once_when_it_goes_unwanted_and_clears_it_when_wanted_again() {
    let conn = device();
    pin(&conn, Kind::Library, 1, 100).unwrap();
    sweep_all(&conn, 10, &[1, 2, 3, 4]);
    conn.execute_batch("UPDATE dl.downloads SET state = 'done', bytes = 5").unwrap();
    unpin(&conn, Kind::Library, 1).unwrap();
    let all = |stamp| [1, 2, 3, 4].map(|id| (id, stamp));
    assert_eq!(sweep(&conn, 1, 0, 10, 500).unwrap(), None);
    assert_eq!(stamps(&conn), all(Some(500)));

    // A row already unwanted keeps the stamp it went unwanted with.
    sweep(&conn, 1, 0, 10, 900).unwrap();
    assert_eq!(stamps(&conn), all(Some(500)));

    // Wanted again, the stamp is cleared and the file kept; unwanted again, it is stamped anew.
    pin(&conn, Kind::Library, 1, 1000).unwrap();
    sweep(&conn, 1, 0, 10, 1000).unwrap();
    assert_eq!(stamps(&conn), all(None));
    let held: Vec<i64> = ids(&conn, "SELECT bytes FROM dl.downloads WHERE state = 'done'");
    assert_eq!(held, [5, 5, 5, 5]);
    unpin(&conn, Kind::Library, 1).unwrap();
    sweep(&conn, 1, 0, 10, 2000).unwrap();
    assert_eq!(stamps(&conn), all(Some(2000)));
    assert_totals(&conn);
}

#[test]
fn a_sweep_over_rows_already_right_writes_nothing() {
    let conn = device();
    for (kind, id) in [(Kind::Library, 1), (Kind::Playlist, 30), (Kind::Artist, 22)] {
        pin(&conn, kind, id, 100).unwrap();
    }
    sweep_all(&conn, 3, &[1, 2, 3, 4]);
    conn.execute_batch(
        "UPDATE dl.downloads SET state = 'done', bytes = 5 WHERE track_id = 1;
         INSERT INTO dl.downloads (track_id, wanted, state, bytes) VALUES (6, 1, 'done', 5);
         INSERT INTO dl.downloads (track_id, wanted, state, bytes) VALUES (800, 0, 'done', 5);",
    )
    .unwrap();
    let before = conn.total_changes();
    sweep_all(&conn, 3, &[1, 2, 3, 4, 6]);
    sweep_all(&conn, 100, &[1, 2, 3, 4, 6]);
    assert_eq!(conn.total_changes(), before);
}

#[test]
fn a_newer_sidecar_is_reported_and_left_untouched() {
    let conn = Connection::open_in_memory().unwrap();
    crate::create_schema(&conn).unwrap();
    conn.execute_batch(
        "ATTACH ':memory:' AS dl;
         CREATE TABLE dl.future (x);
         INSERT INTO dl.future VALUES (1);
         PRAGMA dl.user_version = 2;",
    )
    .unwrap();
    let before = conn.total_changes();
    assert_eq!(migrate(&conn).unwrap(), Migrated::Newer);
    let tables = ids(&conn, "SELECT count(*) FROM dl.sqlite_schema");
    let version: i32 = conn.pragma_query_value(DL, "user_version", |r| r.get(0)).unwrap();
    assert_eq!((tables, version, conn.total_changes()), (vec![1], 2, before));
}

#[test]
fn an_empty_sidecar_is_created_and_a_current_one_kept() {
    let conn = Connection::open_in_memory().unwrap();
    crate::create_schema(&conn).unwrap();
    conn.execute_batch("ATTACH ':memory:' AS dl").unwrap();
    assert_eq!(migrate(&conn).unwrap(), Migrated::Ready);
    let version: i32 = conn.pragma_query_value(DL, "user_version", |r| r.get(0)).unwrap();
    assert_eq!(version, VERSION);
    pin(&conn, Kind::Library, 1, 100).unwrap();
    assert_eq!(migrate(&conn).unwrap(), Migrated::Ready);
    assert!(!idle(&conn).unwrap());
}

#[test]
fn lyrics_waveforms_and_state_keep_their_bytes() {
    let conn = device();
    for table in ["lyrics", "waveforms"] {
        for (id, body) in [(1, vec![0u8, 255, 7]), (2, vec![])] {
            conn.execute(&format!("INSERT INTO dl.{table} VALUES (?1, ?2)"), params![id, body])
                .unwrap();
            let read: Vec<u8> = conn
                .query_row(&format!("SELECT body FROM dl.{table} WHERE track_id = ?1"), [id], |r| {
                    r.get(0)
                })
                .unwrap();
            assert_eq!(read, body, "{table} {id}");
        }
    }
    for value in [[1u8, 2], [3, 4]] {
        conn.execute(
            "INSERT INTO dl.state VALUES ('key_check', ?1)
             ON CONFLICT DO UPDATE SET value = excluded.value",
            [value],
        )
        .unwrap();
    }
    let held: Vec<(String, Vec<u8>)> = conn
        .prepare("SELECT name, value FROM dl.state")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert_eq!(held, [("key_check".to_owned(), vec![3, 4])]);
}

#[test]
fn idle_is_true_only_with_no_pin_no_row_and_no_art() {
    let conn = device();
    assert!(idle(&conn).unwrap());
    pin(&conn, Kind::Library, 1, 100).unwrap();
    assert!(!idle(&conn).unwrap());
    unpin(&conn, Kind::Library, 1).unwrap();
    assert!(idle(&conn).unwrap());
    conn.execute_batch("INSERT INTO dl.art (image_key, wanted) VALUES ('1', 0)").unwrap();
    assert!(!idle(&conn).unwrap());
    conn.execute_batch(
        "DELETE FROM dl.art; INSERT INTO dl.downloads (track_id, wanted) VALUES (1, 0)",
    )
    .unwrap();
    assert!(!idle(&conn).unwrap());
}

/// The steps of the plan of `sql` with `params`, each as (id, parent, what it does).
pub(super) fn plan(conn: &Connection, sql: &str, params: &[&dyn ToSql]) -> Vec<(i64, i64, String)> {
    conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .unwrap()
        .query_map(params, |row| Ok((row.get(0)?, row.get(1)?, row.get(3)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

#[test]
fn every_statement_searches_by_key_from_the_track() {
    let conn = device();
    let mut checked = Vec::new();
    for sql in sweep_statements() {
        checked.push(("sweep".to_owned(), plan(&conn, &sql, params![0, 1, 0, 9])));
    }
    checked.push(("range".to_owned(), plan(&conn, RANGE_END, params![1, 0, 9])));
    for (what, steps) in checked {
        let shown = steps.iter().map(|(_, _, step)| step.as_str()).collect::<Vec<_>>().join("\n");
        for (_, parent, step) in &steps {
            // The user is read once from the first hidden row.
            let once =
                steps.iter().any(|(id, _, up)| id == parent && up.starts_with("SCALAR SUBQUERY"));
            let allowed =
                !step.starts_with("SCAN") || (step.starts_with("SCAN main.hidden_tracks") && once);
            assert!(allowed, "{what}: {step}\n{shown}");
        }
        // A slice reads its range by ID (through a partial index of the rows it changes, where one
        // implies the statement's condition), never the library's whole index, and sorts nothing.
        let first = &steps[0].2;
        assert!(
            first.contains("USING INTEGER PRIMARY KEY (rowid>?")
                || first.contains("USING INDEX downloads_") && first.contains("(track_id>?"),
            "{what}:\n{shown}"
        );
        assert!(!shown.contains("TEMP B-TREE"), "{what}:\n{shown}");
    }
}
