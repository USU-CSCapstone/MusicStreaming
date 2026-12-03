//! What the downloads statements cost at 500,000 tracks, on the device file
//! `write_device_scale_files` writes, with the library pinned and swept: a 500-track
//! [`reconcile`], [`next`], a [`sweep`] slice of 2,500 IDs, the start repair's reads with every
//! row done ([`done_after`] a page at a time, for 50,000 rows and whole, [`untracked`] for a
//! shard's files), [`needs_extras`] with every wanted row holding its extras and with 100
//! rows needing them, and the art recompute ([`gather_art`] in slices, then [`settle_art`]) over
//! every row, first, steady and with a third of the rows gone.
//! Run it with `cargo test --release -p jewelcase-catalog --lib downloads::bench -- --ignored
//! --nocapture`. It copies the file under `target/`, prints each case's median and slowest time
//! over `RUNS` reads, and fails only on a wrong answer.

use std::path::Path;
use std::time::{Duration, Instant};

use rusqlite::Connection;

use super::*;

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

    recompute_art(&conn, "first, every key inserted");
    recompute_art(&conn, "steady");

    conn.execute_batch(
        "UPDATE dl.downloads SET state = 'done', size = 1000, bytes = 1000, etag = 'e', \
         audio_rev = 0, extras_rev = 0",
    )
    .unwrap();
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
}
