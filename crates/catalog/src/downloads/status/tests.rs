use rusqlite::{StatementStatus, params};

use super::*;
use crate::downloads::tests::{device as bare_device, pinned, plan, unpinned};
use crate::downloads::{pin, sweep};

/// Gives each album and library its track counts, missing tracks included, as the library feed
/// keeps them.
fn count_catalog(conn: &Connection) {
    conn.execute_batch(
        "INSERT OR REPLACE INTO albums (id, library_id, sort_key, artist_sort_key, track_count,
             available_track_count, added_at)
         SELECT album_id, library_id, x'61', x'', count(*),
             count(*) FILTER (WHERE missing_since IS NULL), 0
         FROM tracks GROUP BY album_id;
         INSERT OR REPLACE INTO libraries (id, track_count)
         SELECT library_id, count(*) FROM tracks GROUP BY library_id;",
    )
    .unwrap();
}

/// The device of `tests::device` with its albums and libraries counted.
fn device() -> Connection {
    let conn = bare_device();
    count_catalog(&conn);
    conn
}

/// The twelve tracks of album 50 in library 1, 101 to 112, each credited to artist 40, and the
/// album to album artist 41.
const ALBUM: i64 = 50;
const TWELVE: std::ops::RangeInclusive<i64> = 101..=112;

/// The device of `tests::device` with album 50 added.
fn with_album() -> Connection {
    let conn = device();
    for id in TWELVE {
        conn.execute(
            "INSERT INTO tracks (id, library_id, album_id, file_size, title, sort_key,
                 artist_sort_key, album_sort_key, codec, container, lossless, sample_rate_hz,
                 channels, duration_us, added_at)
             VALUES (?1, 1, ?2, 1, 'T', x'61', x'', x'', 'flac', 'flac', 1, 44100, 2, 1000, 0)",
            params![id, ALBUM],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO track_artists (library_id, track_id, position, artist_id)
             VALUES (1, ?1, 0, 40)",
            [id],
        )
        .unwrap();
    }
    conn.execute(
        "INSERT INTO album_artists (library_id, album_id, position, artist_id) VALUES (1, ?1, 0, 41)",
        [ALBUM],
    )
    .unwrap();
    count_catalog(&conn);
    conn
}

/// Sets the rows of `tracks` to `state`, each holding a byte, so an unpin's sweep keeps them.
fn set(conn: &Connection, tracks: impl IntoIterator<Item = i64>, state: &str) {
    for track in tracks {
        conn.execute(
            "UPDATE dl.downloads SET state = ?1, bytes = 1 WHERE track_id = ?2",
            params![state, track],
        )
        .unwrap();
    }
}

/// The status of the one entity `id` of `kind`.
fn one(conn: &Connection, kind: Kind, id: i64) -> Status {
    let mut found = status(conn, kind, &[id]).unwrap();
    assert_eq!(found.len(), 1);
    found.remove(0)
}

#[test]
fn an_album_with_one_track_pinned_of_twelve_counts_one_wanted_of_twelve() {
    let conn = with_album();
    pinned(&conn, Kind::Track, 101);
    set(&conn, [101], "done");
    assert_eq!(
        one(&conn, Kind::Album, ALBUM),
        Status { id: ALBUM, pinned: false, total: 12, wanted: 1, done: 1, ..Status::default() }
    );
}

#[test]
fn an_album_wanted_whole_through_its_artist_counts_every_track_wanted() {
    for artist in [40, 41] {
        let conn = with_album();
        pinned(&conn, Kind::Artist, artist);
        set(&conn, 101..=103, "done");
        set(&conn, [104], "downloading");
        assert_eq!(
            one(&conn, Kind::Album, ALBUM),
            Status { id: ALBUM, total: 12, wanted: 12, done: 3, active: 1, ..Status::default() },
            "artist {artist}"
        );
        assert_eq!(
            one(&conn, Kind::Artist, artist),
            Status {
                id: artist,
                pinned: true,
                total: 12,
                wanted: 12,
                done: 3,
                active: 1,
                unplayable: 0
            },
            "artist {artist}"
        );
    }
}

#[test]
fn an_album_whose_last_track_is_unplayable_counts_it_apart() {
    let conn = with_album();
    pinned(&conn, Kind::Album, ALBUM);
    set(&conn, 101..=111, "done");
    set(&conn, [112], "unplayable");
    assert_eq!(
        one(&conn, Kind::Album, ALBUM),
        Status {
            id: ALBUM,
            pinned: true,
            total: 12,
            wanted: 12,
            done: 11,
            active: 0,
            unplayable: 1
        }
    );
}

#[test]
fn a_hidden_track_is_not_counted_and_a_missing_one_only_with_its_file() {
    // Album 12 holds track 4, track 5 hidden and track 6 missing; playlist 30 holds 4 twice and 5.
    let conn = device();
    pinned(&conn, Kind::Album, 12);
    pinned(&conn, Kind::Playlist, 30);
    let counted = |kind, id| {
        let found = one(&conn, kind, id);
        (found.total, found.wanted)
    };
    assert_eq!(counted(Kind::Album, 12), (1, 1));
    assert_eq!(counted(Kind::Playlist, 30), (1, 1));
    assert_eq!(counted(Kind::Library, 1), (4, 1));

    // A missing track's row that is not done holds no file: still not counted.
    conn.execute_batch("INSERT INTO dl.downloads (track_id, wanted) VALUES (6, 0)").unwrap();
    assert_eq!(counted(Kind::Album, 12), (1, 1));

    // With its file whole it counts, and once swept it is wanted.
    conn.execute_batch("UPDATE dl.downloads SET state = 'done', bytes = 9 WHERE track_id = 6")
        .unwrap();
    assert_eq!(counted(Kind::Album, 12), (2, 1));
    assert_eq!(one(&conn, Kind::Album, 12).done, 0, "a file not wanted is not counted done");
    pinned(&conn, Kind::Album, 12);
    assert_eq!(counted(Kind::Album, 12), (2, 2));
    assert_eq!(counted(Kind::Track, 6), (1, 1));
    assert_eq!(counted(Kind::Library, 1), (5, 2));

    // Shown again, the hidden track counts.
    conn.execute_batch("DELETE FROM hidden_tracks").unwrap();
    assert_eq!(counted(Kind::Album, 12), (3, 2));
    assert_eq!(counted(Kind::Playlist, 30), (2, 1));
}

#[test]
fn a_pin_not_yet_swept_reads_pinned_with_nothing_wanted() {
    let conn = device();
    pin(&conn, Kind::Album, 10, 100).unwrap();
    assert_eq!(
        one(&conn, Kind::Album, 10),
        Status { id: 10, pinned: true, total: 2, ..Status::default() }
    );
    // Swept, it wants what it counts.
    while sweep(&conn, 1, 0, 100, 100).unwrap().is_some() {}
    assert_eq!(
        one(&conn, Kind::Album, 10),
        Status { id: 10, pinned: true, total: 2, wanted: 2, ..Status::default() }
    );
}

#[test]
fn a_gone_pin_reads_unpinned() {
    let conn = device();
    pinned(&conn, Kind::Playlist, 31);
    conn.execute_batch("UPDATE dl.pins SET gone = 1").unwrap();
    assert!(!one(&conn, Kind::Playlist, 31).pinned);
}

#[test]
fn each_id_asked_answers_once_in_order_an_unknown_one_all_zeros() {
    let conn = device();
    // Artist 21 is credited on track 2, and on track 3 both itself and as album 11's artist.
    conn.execute_batch(
        "INSERT INTO album_artists (library_id, album_id, position, artist_id) VALUES (1, 11, 1, 21)",
    )
    .unwrap();
    pinned(&conn, Kind::Library, 1);
    let zero = |id| Status { id, ..Status::default() };
    for (kind, asked, totals) in [
        (Kind::Artist, vec![99, 21, 20, 21], vec![0, 2, 1, 2]),
        (Kind::Album, vec![10, 99, 11], vec![2, 0, 1]),
        (Kind::Track, vec![3, 99], vec![1, 0]),
        (Kind::Playlist, vec![31, 99], vec![1, 0]),
        (Kind::Library, vec![99, 1], vec![0, 4]),
    ] {
        let found = status(&conn, kind, &asked).unwrap();
        let read: Vec<(i64, i64, i64)> = found.iter().map(|s| (s.id, s.total, s.wanted)).collect();
        let expected: Vec<(i64, i64, i64)> =
            asked.iter().zip(&totals).map(|(&id, &total)| (id, total, total)).collect();
        assert_eq!(read, expected, "{kind:?}");
        for unknown in found.iter().filter(|s| s.id == 99) {
            assert_eq!(unknown, &zero(99), "{kind:?}");
        }
    }
    assert!(status(&conn, Kind::Album, &[]).unwrap().is_empty());
}

#[test]
fn reading_status_writes_nothing() {
    let conn = with_album();
    pinned(&conn, Kind::Album, ALBUM);
    let before = conn.total_changes();
    for kind in [Kind::Track, Kind::Album, Kind::Artist, Kind::Playlist, Kind::Library] {
        status(&conn, kind, &[1, 10, 30, 40, ALBUM]).unwrap();
    }
    assert_eq!(conn.total_changes(), before);
}

#[test]
fn a_page_of_statuses_searches_from_the_ids_asked() {
    let conn = device();
    for kind in [Kind::Track, Kind::Album, Kind::Artist, Kind::Playlist, Kind::Library] {
        let steps = plan(&conn, &statement(kind), params![Json(&[1, 2]), kind.name()]);
        let shown = steps.iter().map(|(_, _, step)| step.as_str()).collect::<Vec<_>>().join("\n");
        for (_, parent, step) in &steps {
            // The user is read once from the first hidden row, the IDs from the JSON asked, and an
            // artist's or a playlist's tracks from the set those IDs reach. The library's albums
            // are read whole for those a track short.
            let once =
                steps.iter().any(|(id, _, up)| id == parent && up.starts_with("SCALAR SUBQUERY"));
            let allowed = !step.starts_with("SCAN")
                || step.contains("json_each")
                || step == "SCAN a"
                || (step.starts_with("SCAN main.hidden_tracks") && once)
                || (kind == Kind::Library && step == "SCAN al");
            assert!(allowed, "{kind:?}: {step}\n{shown}");
        }
    }
}

/// The library's statuses read track by track, as the other kinds' statements read theirs.
fn library_by_track(conn: &Connection, id: i64) -> Status {
    conn.query_row(
        "SELECT count(*), count(*) FILTER (WHERE d.wanted = 1),
             count(*) FILTER (WHERE d.wanted = 1 AND d.state = 'done'),
             count(*) FILTER (WHERE d.wanted = 1 AND d.state = 'downloading'),
             count(*) FILTER (WHERE d.wanted = 1 AND d.state = 'unplayable')
         FROM tracks t LEFT JOIN dl.downloads d ON d.track_id = t.id
         WHERE t.library_id = ?1
         AND NOT EXISTS (SELECT 1 FROM hidden_tracks h WHERE h.track_id = t.id)
         AND (d.state = 'done' OR t.missing_since IS NULL)",
        [id],
        |row| {
            Ok(Status {
                id,
                pinned: false,
                total: row.get(0)?,
                wanted: row.get(1)?,
                done: row.get(2)?,
                active: row.get(3)?,
                unplayable: row.get(4)?,
            })
        },
    )
    .unwrap()
}

#[test]
fn a_librarys_status_reads_as_its_tracks_counted_one_by_one() {
    let conn = with_album();
    // Track 6 is missing, 5 hidden, 112 hidden and missing; 111 is missing, its file whole and it
    // hidden from step 3.
    conn.execute_batch(
        "INSERT INTO hidden_tracks (user_id, library_id, track_id, hidden_at)
             VALUES (7, 1, 112, 0), (7, 1, 6, 0);
         UPDATE tracks SET missing_since = 5 WHERE id IN (111, 112);",
    )
    .unwrap();
    count_catalog(&conn);
    // Track 1 is wanted throughout, so no step reads as a device holding nothing.
    pinned(&conn, Kind::Track, 1);
    for step in 0..5 {
        match step {
            1 => pinned(&conn, Kind::Album, ALBUM),
            2 => {
                set(&conn, 101..=104, "done");
                set(&conn, [105], "downloading");
                set(&conn, [106], "unplayable");
            }
            3 => {
                conn.execute_batch(
                    "DELETE FROM hidden_tracks WHERE track_id = 6;
                     INSERT INTO dl.downloads (track_id, wanted, state, bytes)
                         VALUES (111, 1, 'done', 9);
                     INSERT INTO hidden_tracks (user_id, library_id, track_id, hidden_at)
                         VALUES (7, 1, 111, 0);
                     UPDATE dl.downloads SET wanted = 0 WHERE track_id = 111;",
                )
                .unwrap();
            }
            // Unpinned, album 50's rows holding bytes stay with their states until they are
            // deleted, and missing track 6 has a row that never finished.
            4 => {
                unpinned(&conn, Kind::Album, ALBUM);
                conn.execute_batch("INSERT INTO dl.downloads (track_id, wanted) VALUES (6, 0)")
                    .unwrap();
            }
            _ => {}
        }
        let mut expected = library_by_track(&conn, 1);
        expected.pinned = false;
        assert_eq!(one(&conn, Kind::Library, 1), expected, "step {step}");
        assert_eq!(one(&conn, Kind::Library, 2).total, 1, "step {step}");
    }
    // Album 50 counts none of its unwanted rows' states, nor hidden track 111.
    assert_eq!(
        one(&conn, Kind::Album, ALBUM),
        Status { id: ALBUM, total: 10, ..Status::default() }
    );
}

/// How many steps the virtual machine takes reading the status of `ids` of `kind`, which grow with
/// each track read.
fn steps(conn: &Connection, kind: Kind, ids: &[i64]) -> i32 {
    let mut read = conn.prepare(&statement(kind)).unwrap();
    read.query_map(params![Json(ids), kind.name()], |_| Ok(())).unwrap().for_each(drop);
    read.get_status(StatementStatus::VmStep)
}

#[test]
fn with_nothing_wanted_an_entity_not_pinned_counts_nothing_without_reading_a_track() {
    let conn = with_album();
    // Track 1 was wanted once and is no longer.
    pinned(&conn, Kind::Track, 1);
    unpinned(&conn, Kind::Track, 1);
    for (kind, id) in [(Kind::Album, ALBUM), (Kind::Artist, 40), (Kind::Library, 1)] {
        assert_eq!(one(&conn, kind, id), Status { id, ..Status::default() }, "{kind:?}");
    }
    assert_eq!(steps(&conn, Kind::Album, &[ALBUM]), steps(&conn, Kind::Album, &[99]));
    assert_eq!(steps(&conn, Kind::Artist, &[40]), steps(&conn, Kind::Artist, &[99]));

    // A pin not yet swept is counted.
    pin(&conn, Kind::Album, ALBUM, 100).unwrap();
    pin(&conn, Kind::Library, 1, 100).unwrap();
    assert_eq!(
        one(&conn, Kind::Album, ALBUM),
        Status { id: ALBUM, pinned: true, total: 12, ..Status::default() }
    );
    let total = library_by_track(&conn, 1).total;
    assert_eq!(
        one(&conn, Kind::Library, 1),
        Status { id: 1, pinned: true, total, ..Status::default() }
    );

    // Once anything is wanted, every entity is counted.
    pinned(&conn, Kind::Track, 1);
    assert!(steps(&conn, Kind::Artist, &[40]) > steps(&conn, Kind::Artist, &[99]));
    assert_eq!(one(&conn, Kind::Artist, 40).total, 12);
}
