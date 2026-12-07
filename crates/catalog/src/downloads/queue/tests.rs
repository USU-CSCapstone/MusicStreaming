use super::*;
use crate::downloads::tests::{assert_totals, device, ids, pinned, rows, unpinned};
use crate::downloads::{Kind, Touched, pin, reconcile, scope_mark, scope_reconcile};

/// The deletion pass's grace for a library change, as step 15 will hold it (D51).
const GRACE_MS: i64 = 86_400_000;

/// Adds a row for `track`, wanted or not (stamped 0), in `state`.
fn add(conn: &Connection, track: i64, wanted: bool, state: &str) {
    conn.execute(
        "INSERT INTO dl.downloads (track_id, wanted, state, unwanted_at) \
         VALUES (?1, ?2, ?3, iif(?2, NULL, 0))",
        params![track, wanted, state],
    )
    .unwrap();
}

/// The row's `column` as text, `NULL` when it is.
fn column(conn: &Connection, track: i64, column: &str) -> String {
    conn.query_row(
        &format!(
            "SELECT coalesce(CAST({column} AS TEXT), 'NULL') FROM dl.downloads WHERE track_id = ?1"
        ),
        [track],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn a_failing_row_backs_off_and_the_next_one_is_taken() {
    let conn = device();
    add(&conn, 1, true, "queued");
    add(&conn, 2, true, "queued");
    begin(&conn, 1).unwrap();
    assert_eq!(column(&conn, 1, "state"), "downloading");
    fail(&conn, 1, "http 404", 1_000).unwrap();
    assert_eq!(next(&conn, 1_000, 10).unwrap(), [2]);
    assert_eq!(column(&conn, 1, "retry_at"), "6000");
    assert_eq!(next(&conn, 5_999, 10).unwrap(), [2]);
    assert_eq!(next(&conn, 6_000, 10).unwrap(), [2, 1]);
    assert_eq!(next(&conn, 6_000, 1).unwrap(), [2]);

    fail(&conn, 1, "http 404", 10_000).unwrap();
    assert_eq!(column(&conn, 1, "retry_at"), "20000");
    for _ in 0..10 {
        fail(&conn, 1, "http 404", 0).unwrap();
    }
    assert_eq!(column(&conn, 1, "retry_at"), "300000");
    assert_eq!(column(&conn, 1, "attempts"), "12");

    complete(&conn, 1, 500, "e1", 0).unwrap();
    assert_eq!(
        [column(&conn, 1, "attempts"), column(&conn, 1, "error"), column(&conn, 1, "bytes")],
        ["0", "NULL", "500"]
    );
    assert_totals(&conn);
}

#[test]
fn rows_left_downloading_are_queued_again_at_start() {
    let conn = device();
    add(&conn, 1, true, "downloading");
    add(&conn, 2, true, "done");
    conn.execute("UPDATE dl.downloads SET bytes = 40 WHERE track_id = 1", []).unwrap();
    requeue_on_start(&conn).unwrap();
    assert_eq!(column(&conn, 1, "state"), "queued");
    assert_eq!(column(&conn, 1, "bytes"), "40");
    assert_eq!(column(&conn, 2, "state"), "done");
    assert_totals(&conn);
}

#[test]
fn next_leaves_out_missing_unwanted_and_unplayable_and_a_new_revision_queues_the_last_again() {
    let conn = device();
    add(&conn, 1, true, "queued");
    add(&conn, 2, false, "queued");
    add(&conn, 3, true, "unplayable");
    add(&conn, 6, true, "queued");
    add(&conn, 4, true, "failed");
    assert_eq!(ids(&conn, "SELECT id FROM tracks WHERE missing_since IS NOT NULL"), [6]);
    let mut due = next(&conn, 0, 10).unwrap();
    due.sort();
    assert_eq!(due, [1, 4]);

    // An unplayable row, made so by two failures with one ETag, is queued by a new revision.
    pin(&conn, Kind::Track, 5, 0).unwrap();
    add(&conn, 7, true, "done");
    pin(&conn, Kind::Track, 7, 0).unwrap();
    complete(&conn, 7, 9, "e", 0).unwrap();
    assert_eq!(undecodable(&conn, 7, "e").unwrap(), Undecodable::Repair);
    complete(&conn, 7, 9, "e", 0).unwrap();
    assert_eq!(undecodable(&conn, 7, "e").unwrap(), Undecodable::Unplayable);
    assert!(!next(&conn, 0, 10).unwrap().contains(&7));
    conn.execute("UPDATE tracks SET audio_rev = 1 WHERE id = 7", []).unwrap();
    reconcile(&conn, &Touched { tracks: vec![7], ..Touched::default() }, 0).unwrap();
    assert!(next(&conn, 0, 10).unwrap().contains(&7));
    assert_eq!(column(&conn, 7, "error"), "NULL");
}

#[test]
fn undecodable_repairs_once_then_gives_up_on_the_same_file() {
    let conn = device();
    add(&conn, 1, true, "queued");
    assert_eq!(undecodable(&conn, 1, "e1").unwrap(), Undecodable::Stale);
    complete(&conn, 1, 100, "e1", 0).unwrap();
    assert_eq!(undecodable(&conn, 1, "other").unwrap(), Undecodable::Stale);
    assert_eq!(column(&conn, 1, "state"), "done");

    assert_eq!(undecodable(&conn, 1, "e1").unwrap(), Undecodable::Repair);
    assert_eq!(
        [column(&conn, 1, "state"), column(&conn, 1, "bytes"), column(&conn, 1, "error")],
        ["queued", "0", "decode"]
    );
    assert_eq!(undecodable(&conn, 1, "e1").unwrap(), Undecodable::Stale);

    // The file came again with another ETag: the error is forgotten, so the next failure repairs.
    complete(&conn, 1, 100, "e2", 0).unwrap();
    assert_eq!(column(&conn, 1, "error"), "NULL");
    assert_eq!(undecodable(&conn, 1, "e2").unwrap(), Undecodable::Repair);

    // With the same ETag the error stays, and the second failure is final.
    complete(&conn, 1, 100, "e2", 0).unwrap();
    assert_eq!(column(&conn, 1, "error"), "decode");
    assert_eq!(undecodable(&conn, 1, "e1").unwrap(), Undecodable::Stale);
    assert_eq!(undecodable(&conn, 1, "e2").unwrap(), Undecodable::Unplayable);
    assert_eq!([column(&conn, 1, "state"), column(&conn, 1, "bytes")], ["unplayable", "0"]);
    assert_eq!(undecodable(&conn, 1, "e2").unwrap(), Undecodable::Stale);

    // A row fetched again since, and failed, holds the file no more, and is left as it is.
    complete(&conn, 1, 100, "e3", 0).unwrap();
    begin(&conn, 1).unwrap();
    fail(&conn, 1, "http 503", 0).unwrap();
    assert_eq!(undecodable(&conn, 1, "e3").unwrap(), Undecodable::Stale);
    assert_eq!([column(&conn, 1, "state"), column(&conn, 1, "error")], ["failed", "http 503"]);
    assert_totals(&conn);
}

#[test]
fn the_summary_equals_a_count_after_transitions() {
    let conn = device();
    for track in 1..=5 {
        add(&conn, track, track != 5, "queued");
    }
    conn.execute_batch(
        "INSERT INTO dl.art (image_key, wanted, done, bytes) VALUES ('a', 1, 1, 70), ('b', 1, 0, 0);",
    )
    .unwrap();
    begin(&conn, 1).unwrap();
    complete(&conn, 1, 100, "e", 0).unwrap();
    begin(&conn, 2).unwrap();
    fail(&conn, 2, "x", 0).unwrap();
    complete(&conn, 3, 30, "e", 0).unwrap();
    undecodable(&conn, 3, "e").unwrap();
    complete(&conn, 3, 30, "e", 0).unwrap();
    undecodable(&conn, 3, "e").unwrap();
    begin(&conn, 4).unwrap();
    forget(&conn, &[5]).unwrap();
    conn.execute("UPDATE dl.downloads SET wanted = 0 WHERE track_id = 1", []).unwrap();
    assert_totals(&conn);

    let count = |state: &str| Count {
        items: conn
            .query_row("SELECT count(*) FROM dl.downloads WHERE state = ?1", [state], |r| r.get(0))
            .unwrap(),
        bytes: conn
            .query_row(
                "SELECT coalesce(sum(bytes), 0) FROM dl.downloads WHERE state = ?1",
                [state],
                |r| r.get(0),
            )
            .unwrap(),
    };
    let wanted = conn
        .query_row("SELECT count(*) FROM dl.downloads WHERE wanted = 1", [], |r| r.get(0))
        .unwrap();
    assert_eq!(
        summary(&conn).unwrap(),
        Summary {
            queued: count("queued"),
            downloading: count("downloading"),
            done: count("done"),
            failed: count("failed"),
            unplayable: count("unplayable"),
            wanted,
            wanted_done: 0,
            wanted_unplayable: 1,
            art: Count { items: 1, bytes: 70 },
        }
    );
    assert_eq!(summary(&conn).unwrap().done, Count { items: 1, bytes: 100 });

    // Only a done row that is wanted counts as wanted and done.
    complete(&conn, 4, 40, "e", 0).unwrap();
    assert_eq!(summary(&conn).unwrap().wanted_done, 1);
    assert_eq!(summary(&conn).unwrap().done.items, 2);
    // Only an unplayable row that is wanted counts as wanted and unplayable.
    conn.execute("UPDATE dl.downloads SET wanted = 0 WHERE track_id = 3", []).unwrap();
    assert_eq!(summary(&conn).unwrap().wanted_unplayable, 0);
    assert_eq!(summary(&conn).unwrap().unplayable.items, 1);
}

#[test]
fn next_due_is_the_soonest_retry_of_a_row_next_would_take_later() {
    let conn = device();
    assert_eq!(next_due(&conn).unwrap(), None);
    add(&conn, 2, false, "queued");
    add(&conn, 3, true, "done");
    add(&conn, 6, true, "queued");
    assert_eq!(next_due(&conn).unwrap(), None, "unwanted, done and missing rows are not due");

    add(&conn, 1, true, "queued");
    add(&conn, 4, true, "queued");
    begin(&conn, 1).unwrap();
    fail(&conn, 1, "http 404", 1_000).unwrap();
    begin(&conn, 4).unwrap();
    fail(&conn, 4, "http 404", 2_000).unwrap();
    assert_eq!(next_due(&conn).unwrap(), Some(6_000));
    assert_eq!(next(&conn, 5_999, 10).unwrap(), Vec::<i64>::new());
    assert_eq!(next(&conn, 6_000, 1).unwrap(), [1]);

    add(&conn, 5, true, "queued");
    assert_eq!(next_due(&conn).unwrap(), Some(0));
}

#[test]
fn recorded_gives_what_began_recorded_and_the_tracks_revision_and_size_now() {
    let conn = device();
    conn.execute("UPDATE tracks SET file_size = 4321 WHERE id = 1", []).unwrap();
    add(&conn, 1, true, "queued");
    add(&conn, 99, true, "queued");
    assert_eq!(
        recorded(&conn, 1).unwrap(),
        Some(Recorded { etag: None, total: None, audio_rev: 0, file_size: 4321 })
    );
    assert_eq!(recorded(&conn, 2).unwrap(), None, "no row");
    assert_eq!(recorded(&conn, 99).unwrap(), None, "no track");

    begin(&conn, 1).unwrap();
    began(&conn, 1, "\"e1\"", 500).unwrap();
    conn.execute("UPDATE tracks SET audio_rev = 3 WHERE id = 1", []).unwrap();
    assert_eq!(
        recorded(&conn, 1).unwrap(),
        Some(Recorded {
            etag: Some("\"e1\"".into()),
            total: Some(500),
            audio_rev: 3,
            file_size: 4321
        })
    );
    // Written when the file begins, before any byte counts as held.
    assert_eq!([column(&conn, 1, "state"), column(&conn, 1, "bytes")], ["downloading", "0"]);
    assert_totals(&conn);
}

#[test]
fn began_keeps_a_decode_error_only_for_the_file_that_failed() {
    let conn = device();
    add(&conn, 1, true, "queued");
    complete(&conn, 1, 100, "e1", 0).unwrap();
    assert_eq!(undecodable(&conn, 1, "e1").unwrap(), Undecodable::Repair);

    // The same file fetched again keeps the error through its begin and its completion.
    begin(&conn, 1).unwrap();
    began(&conn, 1, "e1", 100).unwrap();
    assert_eq!(column(&conn, 1, "error"), "decode");
    complete(&conn, 1, 100, "e1", 0).unwrap();
    assert_eq!(column(&conn, 1, "error"), "decode");
    assert_eq!(undecodable(&conn, 1, "e1").unwrap(), Undecodable::Unplayable);

    // Another file clears it at its begin, though `complete` then sees the ETag just recorded.
    conn.execute("UPDATE dl.downloads SET state = 'queued' WHERE track_id = 1", []).unwrap();
    begin(&conn, 1).unwrap();
    began(&conn, 1, "e2", 120).unwrap();
    assert_eq!(
        [column(&conn, 1, "error"), column(&conn, 1, "etag"), column(&conn, 1, "size")],
        ["NULL", "e2", "120"]
    );
    complete(&conn, 1, 120, "e2", 0).unwrap();
    assert_eq!(column(&conn, 1, "error"), "NULL");

    // Any other error goes at a begin too.
    fail(&conn, 1, "http 404", 0).unwrap();
    began(&conn, 1, "e2", 120).unwrap();
    assert_eq!(column(&conn, 1, "error"), "NULL");
}

#[test]
fn needs_extras_names_only_wanted_playable_rows_without_extras() {
    let conn = device();
    add(&conn, 1, true, "queued");
    add(&conn, 2, true, "done");
    add(&conn, 3, false, "done");
    add(&conn, 4, true, "unplayable");
    add(&conn, 5, true, "done");
    conn.execute("UPDATE dl.downloads SET extras_rev = 0 WHERE track_id IN (2, 5)", []).unwrap();
    assert_eq!(needs_extras(&conn, 10).unwrap(), [1]);
    add(&conn, 6, true, "failed");
    assert_eq!(needs_extras(&conn, 10).unwrap(), [1, 6]);
    assert_eq!(needs_extras(&conn, 1).unwrap(), [1]);
}

/// An item for `track` answered at `rev`, its bodies the bytes of `lyrics` and `waveform`.
fn item(track: i64, rev: i64, lyrics: &[u8], waveform: &[u8]) -> ExtrasItem {
    ExtrasItem { track, rev: Some(rev), lyrics: lyrics.to_vec(), waveform: waveform.to_vec() }
}

#[test]
fn put_extras_stores_a_request_whole_and_the_bodies_read_back() {
    let conn = device();
    add(&conn, 1, true, "queued");
    add(&conn, 2, true, "done");
    conn.execute("UPDATE tracks SET extras_rev = 3 WHERE id = 2", []).unwrap();
    put_extras(&conn, &[item(1, 0, b"ly1", b"wf1"), item(2, 3, b"", b"wf2")]).unwrap();
    assert_eq!(column(&conn, 1, "extras_rev"), "0");
    assert_eq!(column(&conn, 2, "extras_rev"), "3");
    assert_eq!(needs_extras(&conn, 10).unwrap(), Vec::<i64>::new());
    assert_eq!(extras(&conn, 1, false).unwrap(), Some((b"ly1".to_vec(), b"wf1".to_vec())));
    assert_eq!(extras(&conn, 2, false).unwrap(), Some((vec![], b"wf2".to_vec())));
    assert_eq!(extras(&conn, 3, false).unwrap(), None);
    // A second answer replaces the bodies.
    put_extras(&conn, &[item(1, 0, b"new", b"")]).unwrap();
    assert_eq!(extras(&conn, 1, false).unwrap(), Some((b"new".to_vec(), vec![])));
    assert_totals(&conn);
}

#[test]
fn put_extras_gives_nothing_to_a_row_forgotten_or_unwanted_meanwhile() {
    let conn = device();
    add(&conn, 1, true, "done");
    add(&conn, 2, true, "done");
    conn.execute("UPDATE dl.downloads SET wanted = 0, unwanted_at = 0 WHERE track_id = 1", [])
        .unwrap();
    forget(&conn, &[1]).unwrap();
    conn.execute("UPDATE dl.downloads SET wanted = 0, unwanted_at = 0 WHERE track_id = 2", [])
        .unwrap();
    put_extras(&conn, &[item(1, 0, b"a", b"b"), item(2, 0, b"c", b"d")]).unwrap();
    assert_eq!(rows(&conn), [2]);
    assert_eq!(column(&conn, 2, "extras_rev"), "NULL");
    assert_eq!(extras(&conn, 1, false).unwrap(), None);
    assert_eq!(extras(&conn, 2, false).unwrap(), None);
}

#[test]
fn put_extras_keeps_the_row_asking_where_the_catalog_moved_ahead() {
    let conn = device();
    add(&conn, 1, true, "done");
    conn.execute("UPDATE dl.downloads SET extras_rev = 1 WHERE track_id = 1", []).unwrap();
    conn.execute("UPDATE tracks SET extras_rev = 2 WHERE id = 1", []).unwrap();
    put_extras(&conn, &[item(1, 1, b"old", b"old")]).unwrap();
    assert_eq!(column(&conn, 1, "extras_rev"), "NULL");
    assert_eq!(needs_extras(&conn, 10).unwrap(), [1]);
    assert_eq!(extras(&conn, 1, false).unwrap(), Some((b"old".to_vec(), b"old".to_vec())));
    // An answer at the catalog's revision, or beyond, is kept.
    put_extras(&conn, &[item(1, 5, b"new", b"new")]).unwrap();
    assert_eq!(column(&conn, 1, "extras_rev"), "5");
}

#[test]
fn extras_known_to_be_behind_answer_only_where_current_is_not_asked() {
    let conn = device();
    for track in [1, 2] {
        add(&conn, track, true, "done");
        pin(&conn, Kind::Track, track, 0).unwrap();
    }
    put_extras(&conn, &[item(1, 0, b"ly", b"wf"), item(2, 0, b"", b"")]).unwrap();
    for track in [1, 2] {
        assert!(extras(&conn, track, true).unwrap().is_some(), "track {track} current");
        assert!(extras(&conn, track, false).unwrap().is_some(), "track {track} held");
    }
    // The catalog moves ahead of both, the full body and the empty one.
    conn.execute("UPDATE tracks SET extras_rev = 1 WHERE id IN (1, 2)", []).unwrap();
    reconcile(&conn, &Touched { tracks: vec![1, 2], ..Touched::default() }, 0).unwrap();
    assert_eq!(column(&conn, 1, "extras_rev"), "NULL");
    assert_eq!(extras(&conn, 1, true).unwrap(), None);
    assert_eq!(extras(&conn, 1, false).unwrap(), Some((b"ly".to_vec(), b"wf".to_vec())));
    assert_eq!(extras(&conn, 2, true).unwrap(), None);
    assert_eq!(extras(&conn, 2, false).unwrap(), Some((vec![], vec![])));
}

#[test]
fn put_extras_without_a_revision_takes_the_catalogs() {
    let conn = device();
    add(&conn, 1, true, "queued");
    add(&conn, 2, true, "queued");
    conn.execute("UPDATE tracks SET extras_rev = 4 WHERE id = 1", []).unwrap();
    let empty = |track| ExtrasItem { track, rev: None, lyrics: vec![], waveform: vec![] };
    put_extras(&conn, &[empty(1), empty(2)]).unwrap();
    assert_eq!([column(&conn, 1, "extras_rev"), column(&conn, 2, "extras_rev")], ["4", "0"]);
}

#[test]
fn lyrics_pages_by_track_and_skips_empty_bodies() {
    let conn = device();
    for track in 1..=4 {
        add(&conn, track, true, "done");
    }
    put_extras(
        &conn,
        &[
            item(1, 0, b"a", b""),
            item(2, 0, b"", b""),
            item(3, 0, b"c", b""),
            item(4, 0, b"d", b""),
        ],
    )
    .unwrap();
    assert_eq!(lyrics(&conn, 0, 2).unwrap(), [(1, b"a".to_vec()), (3, b"c".to_vec())]);
    assert_eq!(lyrics(&conn, 3, 2).unwrap(), [(4, b"d".to_vec())]);
}

#[test]
fn lyrics_by_ids_reads_the_held_bodies_of_the_tracks_named() {
    let conn = device();
    for track in 1..=3 {
        add(&conn, track, true, "done");
    }
    put_extras(&conn, &[item(1, 0, b"a", b""), item(2, 0, b"", b""), item(3, 0, b"c", b"")])
        .unwrap();
    let mut read = lyrics_by_ids(&conn, &[3, 2, 1, 3, 9]).unwrap();
    read.sort();
    assert_eq!(read, [(1, b"a".to_vec()), (3, b"c".to_vec())], "the empty, the unheld once");
    assert_eq!(lyrics_by_ids(&conn, &[]).unwrap(), []);
}

#[test]
fn forgetting_a_row_takes_its_extras_with_it_and_a_re_key_empties_them() {
    let conn = device();
    add(&conn, 1, false, "done");
    add(&conn, 2, true, "done");
    put_extras(&conn, &[item(2, 0, b"a", b"b")]).unwrap();
    conn.execute_batch(
        "INSERT INTO dl.lyrics VALUES (1, x'01'); INSERT INTO dl.waveforms VALUES (1, x'01')",
    )
    .unwrap();
    forget(&conn, &[1]).unwrap();
    assert_eq!(extras(&conn, 1, false).unwrap(), None);
    while requeue_all(&conn, 10).unwrap() > 0 {}
    assert_eq!(extras(&conn, 2, false).unwrap(), None);
    assert_eq!(needs_extras(&conn, 10).unwrap(), [2]);
}

#[test]
fn forget_removes_the_rows_and_their_bodies_alone() {
    let conn = device();
    for track in 1..=3 {
        add(&conn, track, false, "done");
    }
    conn.execute_batch(
        "INSERT INTO dl.lyrics VALUES (1, x'01'), (2, x'02'), (3, x'03');
         INSERT INTO dl.waveforms VALUES (1, x'01'), (2, x'02'), (3, x'03');",
    )
    .unwrap();
    assert_eq!(unwanted(&conn, 10, 0, 0).unwrap(), [1, 2, 3]);
    assert_eq!(unwanted(&conn, 1, 0, 0).unwrap(), [1]);
    forget(&conn, &[1, 3]).unwrap();
    assert_eq!(ids(&conn, "SELECT track_id FROM dl.downloads"), [2]);
    assert_eq!(ids(&conn, "SELECT track_id FROM dl.lyrics"), [2]);
    assert_eq!(ids(&conn, "SELECT track_id FROM dl.waveforms"), [2]);
    assert_totals(&conn);
}

#[test]
fn forget_leaves_a_row_wanted_again_with_its_bodies() {
    let conn = device();
    add(&conn, 1, true, "done");
    add(&conn, 2, false, "done");
    conn.execute_batch(
        "INSERT INTO dl.lyrics VALUES (1, x'01'), (2, x'02');
         INSERT INTO dl.waveforms VALUES (1, x'01'), (2, x'02');",
    )
    .unwrap();
    forget(&conn, &[1, 2]).unwrap();
    assert_eq!(column(&conn, 1, "state"), "done");
    assert_eq!(ids(&conn, "SELECT track_id FROM dl.downloads"), [1]);
    assert_eq!(ids(&conn, "SELECT track_id FROM dl.lyrics"), [1]);
    assert_eq!(ids(&conn, "SELECT track_id FROM dl.waveforms"), [1]);
    assert_totals(&conn);
}

#[test]
fn a_re_key_queues_everything_again_and_keeps_the_pins() {
    let conn = device();
    pin(&conn, Kind::Album, 10, 5).unwrap();
    pin(&conn, Kind::Track, 3, 5).unwrap();
    for (track, state, extras) in [
        (1, "done", Some(0)),
        (2, "queued", Some(0)),
        (3, "failed", None),
        (4, "done", None),
        (5, "unplayable", Some(0)),
    ] {
        conn.execute(
            "INSERT INTO dl.downloads (track_id, wanted, state) VALUES (?1, ?2, 'queued')
             ON CONFLICT DO NOTHING",
            params![track, track != 4],
        )
        .unwrap();
        conn.execute(
            "UPDATE dl.downloads SET state = ?2, audio_rev = 0, extras_rev = ?3, size = 9,
                 bytes = 9, etag = 'e', attempts = 2, retry_at = 77, error = 'x'
             WHERE track_id = ?1",
            params![track, state, extras],
        )
        .unwrap();
    }
    conn.execute_batch(
        "UPDATE dl.downloads SET audio_rev = NULL, bytes = 0 WHERE track_id = 2;
         INSERT INTO dl.downloads (track_id, wanted) VALUES (6, 0);
         INSERT INTO dl.downloads (track_id, wanted, bytes) VALUES (7, 1, 40);
         INSERT INTO dl.downloads (track_id, wanted, state, error) VALUES (9, 1, 'failed', 'x');
         INSERT INTO dl.downloads (track_id, wanted, audio_rev, etag, error)
             VALUES (10, 1, 3, 'e', 'decode');
         INSERT INTO dl.lyrics VALUES (1, x'01'), (3, x'03'), (6, x'06');
         INSERT INTO dl.waveforms VALUES (2, x'02'), (8, x'08');
         INSERT INTO dl.art (image_key, wanted, done, bytes)
             VALUES ('a', 1, 1, 70), ('b', 1, 0, 0), ('c', 0, 1, 5), ('d', 1, 1, 1);",
    )
    .unwrap();
    set_key_check(&conn, b"old!").unwrap();
    assert_eq!(key_check(&conn).unwrap().as_deref(), Some(&b"old!"[..]));
    let before = ids(&conn, "SELECT wanted FROM dl.downloads ORDER BY track_id");
    let pins = ids(&conn, "SELECT entity_id FROM dl.pins ORDER BY 1");

    let mut calls = 0;
    loop {
        let remaining = requeue_all(&conn, 2).unwrap();
        calls += 1;
        assert!(remaining <= 4, "the count stops at the limit for rows and for art");
        if remaining == 0 {
            break;
        }
        assert!(key_check(&conn).unwrap().is_some(), "a call cut short keeps the key check");
        assert!(calls < 20);
    }
    assert!(calls > 1);
    assert_eq!(key_check(&conn).unwrap(), None);
    assert_eq!(ids(&conn, "SELECT wanted FROM dl.downloads ORDER BY track_id"), before);
    assert_eq!(ids(&conn, "SELECT entity_id FROM dl.pins ORDER BY 1"), pins);
    assert_eq!(
        ids(
            &conn,
            "SELECT count(*) FROM dl.downloads WHERE state <> 'queued' OR audio_rev IS NOT NULL
                 OR extras_rev IS NOT NULL OR bytes <> 0 OR size IS NOT NULL OR etag IS NOT NULL
                 OR attempts <> 0 OR retry_at <> 0 OR error IS NOT NULL"
        ),
        [0]
    );
    assert_eq!(ids(&conn, "SELECT count(*) FROM dl.lyrics"), [0]);
    assert_eq!(ids(&conn, "SELECT count(*) FROM dl.waveforms"), [0]);
    assert_eq!(ids(&conn, "SELECT count(*) FROM dl.art WHERE done = 1 OR bytes <> 0"), [0]);
    assert_eq!(ids(&conn, "SELECT count(*) FROM dl.art"), [4]);
    assert_totals(&conn);
    let totals = summary(&conn).unwrap();
    assert_eq!((totals.queued.bytes, totals.art), (0, Count { items: 0, bytes: 0 }));

    assert_eq!(requeue_all(&conn, 2).unwrap(), 0, "nothing is left to do");
}

#[test]
fn the_just_created_mark_stays_until_lifted_and_leaves_the_key_check() {
    let conn = device();
    set_key_check(&conn, b"key!").unwrap();
    assert!(!just_created(&conn).unwrap());
    set_just_created(&conn, true).unwrap();
    set_just_created(&conn, true).unwrap();
    assert!(just_created(&conn).unwrap());
    assert_eq!(requeue_all(&conn, 2).unwrap(), 0);
    assert!(just_created(&conn).unwrap(), "a re-key leaves the mark");
    set_just_created(&conn, false).unwrap();
    assert!(!just_created(&conn).unwrap());
    set_key_check(&conn, b"key!").unwrap();
    set_just_created(&conn, true).unwrap();
    set_just_created(&conn, false).unwrap();
    assert_eq!(key_check(&conn).unwrap().as_deref(), Some(&b"key!"[..]));
}

#[test]
fn the_statements_read_through_their_indexes() {
    let conn = device();
    let plan = |sql: &str| {
        let mut statement = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
        let rows: Vec<String> = statement
            .query_map([], |row| row.get::<_, String>(3))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        rows.join(" | ")
    };
    let held = HELD.replace("?1", "5");
    for (sql, index) in [
        (
            "SELECT d.track_id FROM dl.downloads d INDEXED BY downloads_queue \
             WHERE d.wanted = 1 AND d.state IN ('queued', 'failed') AND d.retry_at <= 1 \
             AND NOT EXISTS (SELECT 1 FROM main.tracks t WHERE t.id = d.track_id \
                 AND t.missing_since IS NOT NULL) ORDER BY d.retry_at LIMIT 5",
            "downloads_queue",
        ),
        (
            "SELECT d.retry_at FROM dl.downloads d INDEXED BY downloads_queue \
             WHERE d.wanted = 1 AND d.state IN ('queued', 'failed') \
             AND NOT EXISTS (SELECT 1 FROM main.tracks t WHERE t.id = d.track_id \
                 AND t.missing_since IS NOT NULL) ORDER BY d.retry_at LIMIT 1",
            "downloads_queue",
        ),
        (
            "SELECT track_id FROM dl.downloads INDEXED BY downloads_extras \
             WHERE wanted = 1 AND extras_rev IS NULL AND state <> 'unplayable' LIMIT 5",
            "downloads_extras",
        ),
        (
            "SELECT track_id FROM dl.downloads INDEXED BY downloads_unwanted \
             WHERE wanted = 0 AND unwanted_at <= 1 \
             UNION ALL SELECT track_id FROM dl.downloads INDEXED BY downloads_unwanted \
             WHERE wanted = 0 AND unwanted_at > 1 LIMIT 5",
            "downloads_unwanted",
        ),
        (&held, "downloads_held"),
        (
            "SELECT track_id, ifnull(size, 0), etag FROM dl.downloads INDEXED BY downloads_held \
             WHERE (state IN ('done', 'failed') OR audio_rev IS NOT NULL \
                 OR extras_rev IS NOT NULL OR bytes <> 0) \
             AND state = 'done' AND etag IS NOT NULL AND track_id > 1 ORDER BY track_id LIMIT 5",
            "downloads_held",
        ),
        (
            "UPDATE dl.downloads SET state = 'queued' \
             WHERE track_id IN (SELECT value FROM json_each('[1]'))",
            "INTEGER PRIMARY KEY",
        ),
        (
            "UPDATE dl.art SET done = 0, bytes = 0 WHERE image_key IN \
             (SELECT image_key FROM dl.art INDEXED BY art_held WHERE done = 1 OR bytes <> 0 \
              LIMIT 5)",
            "art_held",
        ),
        (
            "UPDATE dl.downloads INDEXED BY downloads_active SET state = 'queued' \
             WHERE state = 'downloading'",
            "downloads_active",
        ),
        (
            "SELECT image_key FROM dl.art INDEXED BY art_held WHERE done = 1 OR bytes <> 0 LIMIT 5",
            "art_held",
        ),
    ] {
        let shown = plan(sql);
        println!("{index}: {shown}");
        assert!(shown.contains(index), "{shown}");
        // A scan of a partial index reads only the rows it holds, and `LIMIT` stops it. Only the
        // union of slices sorts, at most as many rows as it takes.
        assert!(index == "downloads_held" || !shown.contains("TEMP B-TREE"), "{shown}");
        // Rows still in their grace are outside both ranges, never read.
        assert!(index != "downloads_unwanted" || !shown.contains("SCAN"), "{shown}");
    }
}

#[test]
fn rows_unwanted_by_an_unpin_a_playlist_removal_or_a_hide_go_at_once() {
    let conn = device();
    pinned(&conn, Kind::Album, 10);
    pinned(&conn, Kind::Playlist, 31);
    pinned(&conn, Kind::Track, 3);
    conn.execute("UPDATE dl.downloads SET state = 'done', bytes = 9", []).unwrap();
    unpinned(&conn, Kind::Album, 10);
    for change in [
        "DELETE FROM playlist_items WHERE playlist_id = 31",
        "INSERT INTO hidden_tracks VALUES (7, 1, 3, 0)",
    ] {
        scope_mark(&conn).unwrap();
        conn.execute_batch(change).unwrap();
        while scope_reconcile(&conn, 500).unwrap() > 0 {}
    }
    let now = 10 * GRACE_MS;
    assert_eq!(unwanted(&conn, 10, now - GRACE_MS, now).unwrap(), [1, 2, 3, 4]);
}

#[test]
fn a_row_unwanted_by_a_library_change_waits_until_its_stamp_or_a_clock_set_back() {
    let conn = device();
    pinned(&conn, Kind::Album, 10);
    conn.execute_batch(
        "UPDATE dl.downloads SET state = 'done', bytes = 9; UPDATE tracks SET album_id = 11 WHERE id = 1;",
    )
    .unwrap();
    reconcile(&conn, &Touched { tracks: vec![1], ..Touched::default() }, GRACE_MS).unwrap();
    assert!(unwanted(&conn, 10, 0, GRACE_MS).unwrap().is_empty(), "in its grace");
    assert!(unwanted(&conn, 10, GRACE_MS - 1, 2 * GRACE_MS - 1).unwrap().is_empty());
    assert_eq!(unwanted(&conn, 10, GRACE_MS, 2 * GRACE_MS).unwrap(), [1], "its grace passed");
    // A clock set back before the stamp
    assert_eq!(unwanted(&conn, 10, -GRACE_MS, 0).unwrap(), [1]);
}

/// What [`held`] answers for the row of `track`: playable, then current.
fn copies(conn: &Connection, track: i64) -> [Option<String>; 2] {
    [held(conn, track, false).unwrap(), held(conn, track, true).unwrap()]
}

/// Both of [`copies`] answering `etag`, or nothing.
fn both(etag: Option<&str>) -> [Option<String>; 2] {
    [etag.map(str::to_owned), etag.map(str::to_owned)]
}

#[test]
fn a_copy_is_held_by_a_done_row_or_a_whole_one_behind_and_gives_its_etag() {
    let conn = device();
    assert_eq!(copies(&conn, 1), both(None), "no row");
    add(&conn, 1, true, "queued");
    assert_eq!(copies(&conn, 1), both(None));
    begin(&conn, 1).unwrap();
    assert_eq!(copies(&conn, 1), both(None));
    complete(&conn, 1, 100, "e1", 0).unwrap();
    assert_eq!(copies(&conn, 1), both(Some("e1")));
    assert_eq!(copies(&conn, 2), both(None), "another row");

    // Failed or queued with its whole file still held, it plays, yet is not current.
    fail(&conn, 1, "http 503", 0).unwrap();
    assert_eq!(copies(&conn, 1), [Some("e1".to_owned()), None]);
    conn.execute("UPDATE dl.downloads SET state = 'queued' WHERE track_id = 1", []).unwrap();
    assert_eq!(copies(&conn, 1), [Some("e1".to_owned()), None]);
    // Its fetch begun, the file may be cut short at any moment.
    begin(&conn, 1).unwrap();
    assert_eq!(copies(&conn, 1), both(None));
    fail(&conn, 1, "http 503", 0).unwrap();
    assert_eq!(copies(&conn, 1), both(None));

    complete(&conn, 1, 100, "e1", 0).unwrap();
    undecodable(&conn, 1, "e1").unwrap();
    complete(&conn, 1, 100, "e1", 0).unwrap();
    undecodable(&conn, 1, "e1").unwrap();
    assert_eq!(column(&conn, 1, "state"), "unplayable");
    assert_eq!(copies(&conn, 1), both(None));
    assert_totals(&conn);
}

#[test]
fn a_repair_queues_a_held_row_of_that_etag_and_nothing_else() {
    let conn = device();
    add(&conn, 1, true, "queued");
    add(&conn, 2, true, "queued");
    complete(&conn, 1, 100, "e1", 3).unwrap();
    complete(&conn, 2, 100, "e1", 3).unwrap();
    assert!(!repair(&conn, 1, "other").unwrap());
    assert_eq!(column(&conn, 1, "state"), "done");
    assert!(!repair(&conn, 9, "e1").unwrap(), "no row");

    assert!(repair(&conn, 1, "e1").unwrap());
    assert_eq!(
        [column(&conn, 1, "state"), column(&conn, 1, "bytes"), column(&conn, 1, "etag")],
        ["queued", "0", "e1"]
    );
    assert_eq!(column(&conn, 2, "state"), "done", "another row is left");
    assert_eq!(column(&conn, 2, "bytes"), "100");
    // Its revision, attempts and error stay as they were.
    assert_eq!(
        [column(&conn, 1, "audio_rev"), column(&conn, 1, "attempts"), column(&conn, 1, "error")],
        ["3", "0", "NULL"]
    );
    assert_totals(&conn);

    // Now queued with no bytes, it no longer holds that file.
    assert!(!repair(&conn, 1, "e1").unwrap());
    fail(&conn, 1, "http 503", 0).unwrap();
    assert!(!repair(&conn, 1, "e1").unwrap());

    // A whole file still held by a row failed since is repaired, its bytes given up.
    fail(&conn, 2, "http 503", 0).unwrap();
    assert!(repair(&conn, 2, "e1").unwrap());
    assert_eq!([column(&conn, 2, "state"), column(&conn, 2, "bytes")], ["queued", "0"]);
    assert_eq!(copies(&conn, 2), both(None));
    assert_totals(&conn);
}

/// Track 1 pinned, its file of ETag `old` and 900 bytes whole, then its audio replaced on the
/// server and reconciled, so its row is queued again holding the old file.
fn replaced() -> Connection {
    let conn = device();
    pinned(&conn, Kind::Track, 1);
    begin(&conn, 1).unwrap();
    began(&conn, 1, "old", 900).unwrap();
    complete(&conn, 1, 900, "old", 0).unwrap();
    conn.execute("UPDATE tracks SET audio_rev = 1 WHERE id = 1", []).unwrap();
    reconcile(&conn, &Touched { tracks: vec![1], ..Touched::default() }, 0).unwrap();
    assert_eq!(
        [column(&conn, 1, "state"), column(&conn, 1, "bytes"), column(&conn, 1, "size")],
        ["queued", "900", "900"]
    );
    conn
}

#[test]
fn a_file_whose_audio_was_replaced_plays_until_its_fetch_begins() {
    let conn = replaced();
    assert_eq!(copies(&conn, 1), [Some("old".to_owned()), None]);
    assert_eq!(next(&conn, 0, 10).unwrap(), [1], "and it is fetched again");
    assert_totals(&conn);
    begin(&conn, 1).unwrap();
    assert_eq!(copies(&conn, 1), both(None));
    assert_totals(&conn);
}

#[test]
fn a_replaced_file_cut_short_by_its_fetch_is_never_held() {
    // The fetch truncates the file without a `began`, then is cut for a stream or fails.
    let conn = replaced();
    begin(&conn, 1).unwrap();
    requeue_on_start(&conn).unwrap();
    assert_eq!(column(&conn, 1, "state"), "queued");
    assert_eq!(copies(&conn, 1), both(None));

    let conn = replaced();
    begin(&conn, 1).unwrap();
    fail(&conn, 1, "http 503", 0).unwrap();
    assert_eq!(copies(&conn, 1), both(None));
    assert_totals(&conn);
}

#[test]
fn the_players_repair_of_a_replaced_file_leaves_it_not_held() {
    // A file not found (a repair) and one that would not decode, each deleted by the caller.
    let conn = replaced();
    assert!(repair(&conn, 1, "old").unwrap());
    assert_eq!(copies(&conn, 1), both(None));
    assert_eq!(column(&conn, 1, "state"), "queued");
    assert!(!repair(&conn, 1, "old").unwrap());

    let conn = replaced();
    assert_eq!(undecodable(&conn, 1, "other").unwrap(), Undecodable::Stale);
    assert_eq!(copies(&conn, 1), [Some("old".to_owned()), None]);
    assert_eq!(undecodable(&conn, 1, "old").unwrap(), Undecodable::Repair);
    assert_eq!(copies(&conn, 1), both(None));
    assert_eq!([column(&conn, 1, "state"), column(&conn, 1, "error")], ["queued", "NULL"]);
    assert_eq!(undecodable(&conn, 1, "old").unwrap(), Undecodable::Stale);
    // The start repair reads only `done` rows: the route's `no-file` and the player find it.
    assert!(done_after(&replaced(), 0, 10).unwrap().is_empty());
    assert_totals(&conn);
}

#[test]
fn a_replaced_file_is_never_held_after_a_re_key_and_held_until_forgotten_once_unwanted() {
    let conn = replaced();
    while requeue_all(&conn, 10).unwrap() > 0 {}
    assert_eq!(copies(&conn, 1), both(None));
    assert_totals(&conn);

    let conn = replaced();
    unpinned(&conn, Kind::Track, 1);
    assert_eq!(column(&conn, 1, "wanted"), "0");
    assert_eq!(copies(&conn, 1), [Some("old".to_owned()), None], "until the deletion pass");
    assert_eq!(unwanted(&conn, 10, 0, 0).unwrap(), [1]);
    forget(&conn, &[1]).unwrap();
    assert_eq!(copies(&conn, 1), both(None));
    assert_totals(&conn);
}

#[test]
fn a_repair_keeps_a_decode_error_for_the_next_failure_to_find() {
    let conn = device();
    add(&conn, 1, true, "queued");
    complete(&conn, 1, 100, "e1", 0).unwrap();
    undecodable(&conn, 1, "e1").unwrap();
    complete(&conn, 1, 100, "e1", 0).unwrap();
    assert!(repair(&conn, 1, "e1").unwrap());
    assert_eq!(column(&conn, 1, "error"), "decode");
}

#[test]
fn an_unwanted_row_whose_file_began_stays_for_the_deletion_pass() {
    let stops: [fn(&Connection); 2] =
        [|conn| requeue_on_start(conn).unwrap(), |conn| fail(conn, 3, "http 404", 0).unwrap()];
    for stop in stops {
        let conn = device();
        pinned(&conn, Kind::Track, 3);
        begin(&conn, 3).unwrap();
        began(&conn, 3, "\"e\"", 1000).unwrap();
        stop(&conn);
        unpinned(&conn, Kind::Track, 3);
        assert_eq!(unwanted(&conn, 10, i64::MAX, i64::MAX).unwrap(), [3]);
        assert_totals(&conn);
    }
}

#[test]
fn the_start_repair_reads_the_done_rows_by_track_a_page_at_a_time() {
    let conn = device();
    for track in 1..=5 {
        add(&conn, track, track != 4, "queued");
        complete(&conn, track, 100 * track, &format!("e{track}"), 0).unwrap();
    }
    fail(&conn, 2, "http 404", 0).unwrap();
    add(&conn, 6, true, "queued");
    // Done with no ETag: `held` answers nothing for it, so neither does the repair.
    conn.execute("UPDATE dl.downloads SET state = 'done' WHERE track_id = 6", []).unwrap();
    let done = |track: i64| Done { track, etag: format!("e{track}") };

    assert_eq!(done_after(&conn, 0, 2).unwrap(), [done(1), done(3)]);
    // Unwanted rows are checked too: their files are on disk until the deletion pass.
    assert_eq!(done_after(&conn, 3, 2).unwrap(), [done(4), done(5)]);
    assert_eq!(done_after(&conn, 5, 2).unwrap(), []);
}

#[test]
fn the_start_repair_finds_the_files_without_a_row() {
    let conn = device();
    add(&conn, 1, true, "done");
    add(&conn, 2, false, "queued");
    assert_eq!(untracked(&conn, &[3, 1, 2, 4]).unwrap(), [3, 4]);
    assert_eq!(untracked(&conn, &[]).unwrap(), Vec::<i64>::new());
}

#[test]
fn the_tracks_with_lyrics_are_read_from_their_index_alone() {
    let conn = device();
    let root: i64 = conn
        .query_row("SELECT rootpage FROM sqlite_schema WHERE name = 'tracks'", [], |row| row.get(0))
        .unwrap();
    for held in ["", UNHELD] {
        let sql = format!("{WITH_LYRICS}{held}");
        let plan: String =
            conn.query_row(&format!("EXPLAIN QUERY PLAN {sql}"), [1], |row| row.get(3)).unwrap();
        assert_eq!(plan, "SEARCH t USING INDEX tracks_with_lyrics (library_id=?)");
        // The table is opened for a seek it never makes: no column of it is read.
        let ops: Vec<(String, i64, i64)> = conn
            .prepare(&format!("EXPLAIN {sql}"))
            .unwrap()
            .query_map([1], |row| Ok((row.get(1)?, row.get(2)?, row.get(3)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        let table = ops.iter().find(|(op, _, page)| op == "OpenRead" && *page == root).unwrap().1;
        assert!(!ops.iter().any(|(op, cursor, _)| op == "Column" && *cursor == table), "{ops:?}");
    }
    assert_eq!(lyric_tracks(&conn, 1, true, |_| true).unwrap(), Found::Nothing, "no lyrics");
}

#[test]
fn the_scan_stops_at_the_first_track_kept() {
    let conn = device();
    conn.execute("UPDATE tracks SET lyrics_kind = 'plain' WHERE library_id = 1", []).unwrap();
    let calls = std::cell::Cell::new(0);
    let found = lyric_tracks(&conn, 1, true, |_| {
        calls.set(calls.get() + 1);
        true
    });
    assert_eq!(found.unwrap(), Found::Kept);
    assert_eq!(calls.get(), 1, "six tracks of the library have lyrics, and only one is asked");
}
