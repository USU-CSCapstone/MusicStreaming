//! What the downloads statements cost at 500,000 tracks, on the device file
//! `write_device_scale_files` writes, with the library pinned and swept: a 500-track
//! [`reconcile`], [`next`], a [`sweep`] slice of 2,500 IDs, the start repair's reads with every
//! row done ([`done_after`] a page at a time, for 50,000 rows and whole, [`untracked`] for a
//! shard's files), [`needs_extras`] with every wanted row holding its extras and with 100
//! rows needing them, [`status`] for a page of 100 albums (queued and done), artists and
//! playlists and for the library, and the art recompute ([`gather_art`] in slices, then [`settle_art`]) over
//! every row, first, steady and with a third of the rows gone. Then [`status`] again on the same
//! tracks in an ordinary shape (`bench/ordinary.sql`): a screen of artist cards, the one very large
//! artist and the library, with nothing wanted and with a download running, and [`usage`] there
//! with the library pinned, with 2,000 albums pinned beside it and alone, and with the very large
//! artist pinned too.
//! Run it with `cargo test --release -p jewelcase-catalog --lib downloads::bench -- --ignored
//! --nocapture`. It copies the file under `target/`, prints each case's median and slowest time
//! over `RUNS` reads, and fails only on a wrong answer.

use std::path::Path;
use std::time::{Duration, Instant};

use rusqlite::Connection;

use super::*;
use crate::Json;

/// How many times each case is read.
const RUNS: usize = 30;

/// Runs `read` `RUNS` times and prints the median and the slowest, in milliseconds, with the
/// target it is held to.
fn time(what: &str, target_ms: f64, mut read: impl FnMut() -> usize) {
    let mut times: Vec<Duration> = Vec::new();
    let mut rows = 0;
    for _ in 0..RUNS {
        let started = Instant::now();
        rows = read();
        times.push(started.elapsed());
    }
    times.sort();
    let ms = |d: Duration| d.as_secs_f64() * 1000.0;
    println!(
        "{what:<52} rows {rows:>5}  median {:>8.3} ms  max {:>8.3} ms  (target < {target_ms} ms)",
        ms(times[RUNS / 2]),
        ms(times[RUNS - 1])
    );
}

/// The rows a slice of the art recompute gathers, and the keys a slice of its settle reads, as
/// the engine sizes them.
const ART_GATHER: u32 = 1_000;
const ART_SETTLE: u32 = 2_000;

/// Prints the count, first, median and slowest of `slices`, in milliseconds.
fn slices_row(slices: &[Duration]) -> String {
    let ms = |d: Duration| d.as_secs_f64() * 1000.0;
    let mut sorted = slices.to_vec();
    sorted.sort();
    format!(
        "{} slices, first {:.3} ms, median {:.3} ms, max {:.3} ms",
        slices.len(),
        ms(slices[0]),
        ms(sorted[sorted.len() / 2]),
        ms(sorted[sorted.len() - 1])
    )
}

/// Runs one whole art recompute over the sidecar's rows, gathered and settled in slices as the
/// engine runs it, and prints each part's slices and the whole, in milliseconds.
fn recompute_art(conn: &Connection, what: &str) {
    let began = Instant::now();
    let mut gathered: Vec<Duration> = Vec::new();
    let mut from = Some(0);
    while let Some(start) = from {
        let started = Instant::now();
        from = gather_art(conn, start, ART_GATHER).unwrap();
        gathered.push(started.elapsed());
    }
    let mut settled: Vec<Duration> = Vec::new();
    let mut after = Some(String::new());
    while let Some(key) = after {
        let started = Instant::now();
        after = settle_art(conn, &key, ART_SETTLE).unwrap();
        settled.push(started.elapsed());
    }
    let whole = began.elapsed().as_secs_f64() * 1000.0;
    let keys: i64 = conn
        .query_row("SELECT count(*) FROM dl.art WHERE wanted = 1", [], |row| row.get(0))
        .unwrap();
    println!("art recompute, {what}: {keys} keys wanted, whole {whole:.1} ms");
    println!("  gather {ART_GATHER} rows a slice: {}", slices_row(&gathered));
    println!("  settle {ART_SETTLE} keys a slice: {}", slices_row(&settled));
}

#[test]
#[ignore = "benchmark"]
fn benchmark_downloads_statements() {
    let scale = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/catalog-scale");
    let copy = scale.join("downloads-bench.db");
    let sidecar = scale.join("downloads-bench-dl.db");
    std::fs::copy(scale.join("device.db"), &copy).unwrap();
    let _ = std::fs::remove_file(&sidecar);
    let conn = Connection::open(&copy).unwrap();
    // As the device's connection runs, so the art recompute's temp tables are in memory.
    conn.execute_batch("PRAGMA cache_size = -32768; PRAGMA temp_store = MEMORY").unwrap();
    conn.execute("ATTACH ?1 AS dl", [sidecar.to_str().unwrap()]).unwrap();
    create(&conn).unwrap();
    let library: i64 = conn.query_row("SELECT id FROM libraries", [], |row| row.get(0)).unwrap();
    let tracks: Vec<i64> = conn
        .prepare("SELECT id FROM tracks WHERE library_id = ?1 ORDER BY id")
        .unwrap()
        .query_map([library], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    println!("\n{} tracks", tracks.len());

    pin(&conn, Kind::Library, library, 0).unwrap();
    let mut from = 0;
    while let Some(next) = sweep(&conn, library, from, 5_000, 0).unwrap() {
        from = next;
    }
    assert_eq!(summary(&conn).unwrap().queued.items, i64::try_from(tracks.len()).unwrap());

    let touched = Touched {
        tracks: tracks.iter().copied().step_by(tracks.len() / 500).take(500).collect(),
        ..Touched::default()
    };
    time("reconcile of 500 tracks", 20.0, || {
        reconcile(&conn, &touched, 0).unwrap();
        touched.tracks.len()
    });
    time("next (10)", 20.0, || next(&conn, 0, 10).unwrap().len());
    let middle = tracks[tracks.len() / 2];
    time("sweep slice of 2,500 IDs", 20.0, || {
        sweep(&conn, library, middle, 2_500, 0).unwrap().map_or(0, |_| 2_500)
    });

    let page = |sql: &str| -> Vec<i64> {
        conn.prepare(sql)
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    };
    let first_albums = page("SELECT id FROM albums ORDER BY library_id, sort_key LIMIT 100");
    for (what, kind, ids) in [
        ("status of the albums list's first 100", Kind::Album, first_albums.clone()),
        (
            "status of the 100 largest albums",
            Kind::Album,
            page("SELECT id FROM albums ORDER BY track_count DESC LIMIT 100"),
        ),
        (
            "status of the artists list's first 100",
            Kind::Artist,
            page("SELECT id FROM artists ORDER BY library_id, sort_key LIMIT 100"),
        ),
        (
            "status of the 100 largest artists",
            Kind::Artist,
            page("SELECT id FROM artists ORDER BY track_count DESC LIMIT 100"),
        ),
        (
            "status of the 100 largest playlists",
            Kind::Playlist,
            page("SELECT id FROM playlists ORDER BY track_count DESC LIMIT 100"),
        ),
        (
            "status of 100 albums of 10 to 14 tracks",
            Kind::Album,
            page(
                "SELECT id FROM albums WHERE track_count BETWEEN 10 AND 14 \
                 ORDER BY library_id, sort_key LIMIT 100",
            ),
        ),
        ("status of the library", Kind::Library, vec![library]),
    ] {
        if ids.is_empty() {
            println!("{what:<52} none in the file");
            continue;
        }
        time(what, 20.0, || {
            let found = status(&conn, kind, &ids).unwrap();
            assert!(found.iter().all(|s| s.wanted == s.total), "{what}: all wanted once swept");
            found.len()
        });
    }

    recompute_art(&conn, "first, every key inserted");
    recompute_art(&conn, "steady");

    conn.execute_batch(
        "UPDATE dl.downloads SET state = 'done', size = 1000, bytes = 1000, etag = 'e', \
         audio_rev = 0, extras_rev = 0",
    )
    .unwrap();
    time("status of the albums list's first 100, every row done", 20.0, || {
        status(&conn, Kind::Album, &first_albums).unwrap().len()
    });
    time("start repair: a page of 2,000 done rows", 20.0, || {
        done_after(&conn, middle, 2_000).unwrap().len()
    });
    time("start repair: 50,000 done rows, 2,000 at a time", 200.0, || {
        let (mut after, mut rows) = (0, 0);
        while rows < 50_000 {
            let page = done_after(&conn, after, 2_000).unwrap();
            (after, rows) = (page.last().unwrap().track, rows + page.len());
        }
        rows
    });
    time("start repair: every done row, 2,000 at a time", 2_000.0, || {
        let (mut after, mut rows) = (0, 0);
        loop {
            let page = done_after(&conn, after, 2_000).unwrap();
            let Some(last) = page.last() else { break rows };
            (after, rows) = (last.track, rows + page.len());
        }
    });
    let shard: Vec<i64> = tracks.iter().copied().step_by(250).collect();
    time("start repair: rows of a shard's 2,000 files", 20.0, || {
        assert!(untracked(&conn, &shard).unwrap().is_empty());
        shard.len()
    });
    time("needs_extras, every wanted row holding extras", 1.0, || {
        needs_extras(&conn, 100).unwrap().len()
    });
    conn.execute("UPDATE dl.downloads SET extras_rev = NULL WHERE track_id % 5000 = 0", [])
        .unwrap();
    time("needs_extras, 100 rows needing them", 20.0, || {
        let found = needs_extras(&conn, 100).unwrap().len();
        assert!(found >= 100 - 1, "{found}");
        found
    });

    conn.execute("DELETE FROM dl.downloads WHERE track_id % 3 = 0", []).unwrap();
    recompute_art(&conn, "a third of the rows gone");

    smaller_file(&scale, &first_albums);
    ordinary_library(&scale);
}

/// The artist IDs the page asks about at once, as the store cuts an artist ask.
const ARTIST_ASK: usize = 20;

/// Reads the status asks a page makes on a copy of the device file reshaped by
/// `bench/ordinary.sql`: a screen of 8, 20 and 45 artist cards of about 50 tracks each (a phone, a
/// laptop and a large monitor, asked `ARTIST_ASK` at a time, as the store asks), the artist of 20,004 tracks alone, and the library,
/// first with nothing wanted, then with the library pinned and a download running (a tenth of the
/// rows done, one being fetched).
fn ordinary_library(scale: &Path) {
    let copy = scale.join("downloads-bench-ordinary.db");
    let sidecar = scale.join("downloads-bench-ordinary-dl.db");
    std::fs::copy(scale.join("device.db"), &copy).unwrap();
    let _ = std::fs::remove_file(&sidecar);
    let conn = Connection::open(&copy).unwrap();
    conn.execute_batch("PRAGMA cache_size = -32768; PRAGMA temp_store = MEMORY").unwrap();
    let started = Instant::now();
    conn.execute_batch(include_str!("bench/ordinary.sql")).unwrap();
    let reshaped = started.elapsed().as_secs_f64();
    conn.execute("ATTACH ?1 AS dl", [sidecar.to_str().unwrap()]).unwrap();
    create(&conn).unwrap();
    let library: i64 = conn.query_row("SELECT id FROM libraries", [], |row| row.get(0)).unwrap();
    let (albums, short, artists): (i64, i64, i64) = conn
        .query_row(
            "SELECT count(*), count(*) FILTER (WHERE available_track_count < track_count), \
             (SELECT count(*) FROM artists) FROM albums",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    println!(
        "\nordinary shape (reshaped in {reshaped:.1} s): {albums} albums, {short} a track short, \
         {artists} artists"
    );
    let cards: Vec<i64> = (2..47).collect();
    // The library's own count, track by track, which its status must agree with.
    let by_track = |conn: &Connection| -> i64 {
        conn.query_row(
            "SELECT count(*) FROM tracks t LEFT JOIN dl.downloads d ON d.track_id = t.id \
             WHERE NOT EXISTS (SELECT 1 FROM hidden_tracks h WHERE h.track_id = t.id) \
             AND (d.state = 'done' OR t.missing_since IS NULL)",
            [],
            |row| row.get(0),
        )
        .unwrap()
    };
    for state in ["nothing wanted", "a download running"] {
        let wanted = state != "nothing wanted";
        if wanted {
            pin(&conn, Kind::Library, library, 0).unwrap();
            let mut from = 0;
            while let Some(next) = sweep(&conn, library, from, 5_000, 0).unwrap() {
                from = next;
            }
            conn.execute_batch(
                "UPDATE dl.downloads SET state = 'done', size = 1000, bytes = 1000, etag = 'e' \
                 WHERE track_id % 10 = 0; \
                 UPDATE dl.downloads SET state = 'downloading' \
                 WHERE track_id = (SELECT min(track_id) FROM dl.downloads WHERE state = 'queued')",
            )
            .unwrap();
        }
        for screen in [8, 20, 45] {
            time(&format!("{state}: {screen} artist cards, {ARTIST_ASK} an ask"), 10.0, || {
                let mut read = 0;
                for ask in cards[..screen].chunks(ARTIST_ASK) {
                    let found = status(&conn, Kind::Artist, ask).unwrap();
                    assert!(found.iter().all(|s| s.wanted == s.total && (s.total > 0) == wanted));
                    read += found.len();
                }
                read
            });
        }
        time(&format!("{state}: the artist of 20,004 tracks"), 100.0, || {
            let found = status(&conn, Kind::Artist, &[1]).unwrap();
            assert_eq!(found[0].total > 0, wanted);
            found.len()
        });
        let expected = if wanted { by_track(&conn) } else { 0 };
        time(&format!("{state}: the library"), 20.0, || {
            let found = status(&conn, Kind::Library, &[library]).unwrap();
            assert_eq!(found[0].total, expected);
            found.len()
        });
    }
    time("the library's missing tracks not done, alone", 20.0, || {
        let missing: i64 = conn
            .query_row(
                "SELECT count(*) FROM albums al NOT INDEXED CROSS JOIN tracks t \
                 LEFT JOIN dl.downloads d ON d.track_id = t.id \
                 WHERE al.library_id = ?1 AND al.available_track_count < al.track_count \
                 AND t.album_id = al.id AND t.missing_since IS NOT NULL \
                 AND d.state IS NOT 'done'",
                [library],
                |row| row.get(0),
            )
            .unwrap();
        usize::try_from(missing).unwrap()
    });
    usage_cases(&conn, library);
}

/// The albums pinned for [`usage`]'s cases.
const USAGE_ALBUMS: i64 = 2_000;

/// Reads [`usage`] on `conn`, the library pinned and a download running: with the library alone,
/// with `USAGE_ALBUMS` albums pinned beside it, with those albums alone (the library unpinned and
/// swept) and with the artist of 20,004 tracks pinned too.
fn usage_cases(conn: &Connection, library: i64) {
    let read = |what: &str, pins: usize| {
        time(&format!("usage: {what}"), 100.0, || {
            let found = usage(conn).unwrap();
            assert_eq!(found.len(), pins, "{what}");
            found.len()
        });
    };
    read("the library pinned", 1);
    let albums: Vec<i64> = conn
        .prepare("SELECT id FROM albums ORDER BY library_id, sort_key LIMIT ?1")
        .unwrap()
        .query_map([USAGE_ALBUMS], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    for &album in &albums {
        pin(conn, Kind::Album, album, 1).unwrap();
    }
    read("the library and 2,000 albums pinned", 1 + albums.len());
    unpin(conn, Kind::Library, library).unwrap();
    let mut from = 0;
    while let Some(next) = sweep(conn, library, from, 5_000, 0).unwrap() {
        from = next;
    }
    let held: (i64, i64) = conn
        .query_row(
            "SELECT count(*), count(*) FILTER (WHERE state IN ('done', 'downloading')) \
             FROM dl.downloads WHERE wanted = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    println!("2,000 albums pinned alone: {} tracks wanted, {} held or fetching", held.0, held.1);
    read("2,000 albums pinned", albums.len());
    pin(conn, Kind::Artist, 1, 2).unwrap();
    let mut from = 0;
    while let Some(next) = sweep(conn, library, from, 5_000, 0).unwrap() {
        from = next;
    }
    read("2,000 albums and the artist of 20,004 tracks pinned", albums.len() + 1);
}

/// Reads the status of `albums` on a copy of the device file keeping only those albums' tracks and
/// every 25th other, pinned and swept like the whole file, so the same page's time shows whether
/// it follows the library's size.
fn smaller_file(scale: &Path, albums: &[i64]) {
    let copy = scale.join("downloads-bench-small.db");
    let sidecar = scale.join("downloads-bench-small-dl.db");
    std::fs::copy(scale.join("device.db"), &copy).unwrap();
    let _ = std::fs::remove_file(&sidecar);
    let conn = Connection::open(&copy).unwrap();
    conn.execute_batch("PRAGMA cache_size = -32768; PRAGMA temp_store = MEMORY").unwrap();
    conn.execute("ATTACH ?1 AS dl", [sidecar.to_str().unwrap()]).unwrap();
    create(&conn).unwrap();
    conn.execute(
        "DELETE FROM tracks WHERE id % 25 <> 0 AND album_id NOT IN (SELECT value FROM json_each(?1))",
        [Json(albums)],
    )
    .unwrap();
    let library: i64 = conn.query_row("SELECT id FROM libraries", [], |row| row.get(0)).unwrap();
    pin(&conn, Kind::Library, library, 0).unwrap();
    let mut from = 0;
    while let Some(next) = sweep(&conn, library, from, 5_000, 0).unwrap() {
        from = next;
    }
    let left: i64 = conn.query_row("SELECT count(*) FROM tracks", [], |row| row.get(0)).unwrap();
    println!("\n{left} tracks, the smaller file");
    time("status of the albums list's first 100, smaller file", 20.0, || {
        status(&conn, Kind::Album, albums).unwrap().len()
    });
}
