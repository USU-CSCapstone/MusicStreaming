//! A batch costs what it changes, not what the album it changes holds, nor what the library
//! holds (`design/database.md` §3).

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use jewelcase_scanner::*;

use super::{make, record};
use crate::db::store::SqliteStore;
use crate::db::{Database, queue};
use rusqlite::Connection;

mod credits;
mod problems;
mod sort_keys;

/// Track `i` of album `album` under `root`, with embedded art and a label, by one artist.
fn track(root: &Path, album: &str, i: usize) -> TrackRecord {
    let mut rec = record(root, i);
    rec.path = root.join(format!("{album}/{i:05}.flac"));
    rec.tags.album = Some(album.to_owned());
    rec.tags.artists = vec!["Artist".to_owned()];
    rec.tags.album_artists = Vec::new();
    rec.tags.labels = vec!["Label".to_owned()];
    rec.sort.album = album.to_lowercase();
    rec.artwork = Some(Artwork {
        source: ArtworkSource::Embedded,
        info: ImageInfo { hash: vec![1], width: 1, height: 1 },
    });
    rec
}

/// How many virtual-machine steps SQLite takes applying `batch` to library 1, triggers' included.
fn cost(store: &SqliteStore, batch: Batch) -> u64 {
    steps(store, || {
        store.apply(1, batch).unwrap();
    })
}

/// How many virtual-machine steps SQLite takes running `write`, counted by a progress handler
/// called at every step on the writer connection.
fn steps(store: &SqliteStore, write: impl FnOnce()) -> u64 {
    let steps = Arc::new(AtomicU64::new(0));
    let counter = steps.clone();
    let count = move || {
        counter.fetch_add(1, Ordering::Relaxed);
        false
    };
    let db = store.db();
    on_writer(db, move |conn| conn.progress_handler(1, Some(count)));
    write();
    on_writer(db, |conn| conn.progress_handler(0, None::<fn() -> bool>));
    let n = steps.load(Ordering::Relaxed);
    assert_ne!(n, 0, "the progress handler counted no steps");
    n
}

/// Runs `f` on the writer's connection itself, outside a transaction, which setting a progress
/// handler needs.
fn on_writer(
    db: &Database,
    f: impl FnOnce(&mut Connection) -> rusqlite::Result<()> + Send + 'static,
) {
    queue(&db.writer, f).unwrap().blocking_recv().unwrap().unwrap();
}

/// The IDs of album `album`'s tracks, in path order.
fn ids(store: &SqliteStore, album: &'static str) -> Vec<TrackId> {
    store
        .db()
        .read_blocking(move |conn| {
            conn.prepare(
                "SELECT t.id FROM tracks t JOIN albums a ON a.id = t.album_id \
                 WHERE a.title = ?1 ORDER BY t.path",
            )?
            .query_map([album], |r| r.get(0))?
            .collect()
        })
        .unwrap()
}

#[test]
fn a_batch_into_a_large_album_costs_what_one_into_a_small_album_does() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    for start in (0..1000).step_by(250) {
        let upserts = (start..start + 250).map(|i| track(&root, "Large", i)).collect();
        store.apply(1, Batch { upserts, ..Batch::default() }).unwrap();
    }
    let upserts = (0..16).map(|i| track(&root, "Small", i)).collect();
    store.apply(1, Batch { upserts, ..Batch::default() }).unwrap();

    // Each change, made to 16 tracks of each album: adding them, rereading them changed, and
    // marking them missing.
    let added = |album: &str| {
        let upserts = (5000..5016).map(|i| track(&root, album, i)).collect();
        Batch { upserts, ..Batch::default() }
    };
    let changed = |album: &str, ids: &[TrackId]| {
        let upserts = (0..16)
            .map(|i| TrackRecord { id: Some(ids[i]), size: 7, ..track(&root, album, i) })
            .collect();
        Batch { upserts, ..Batch::default() }
    };
    let missing = |ids: &[TrackId]| Batch { missing: ids[..16].to_vec(), ..Batch::default() };
    let (large, small) = (ids(&store, "Large"), ids(&store, "Small"));
    let costs = [
        ("added", cost(&store, added("Large")), cost(&store, added("Small"))),
        ("changed", cost(&store, changed("Large", &large)), cost(&store, changed("Small", &small))),
        ("missing", cost(&store, missing(&large)), cost(&store, missing(&small))),
    ];
    for (change, large, small) in costs {
        // Reading every track of the large album, even once, would take at least 1,000 steps more.
        assert!(large < small + 500, "{change}: {large} steps against {small}");
    }
}

#[test]
fn emptying_a_group_costs_what_keeping_it_does() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    // An album of 1,000 groups, one per track total: tracks 0 to 999 each in a group of their
    // own, but for the first 16, which share theirs with tracks 1,000 to 1,015.
    let scattered = |i: usize| {
        let mut rec = track(&root, "Scattered", i);
        rec.tags.track_total = Some((i % 1000) as u32);
        rec
    };
    for start in (0..1000).step_by(250) {
        let upserts = (start..start + 250).map(scattered).collect();
        store.apply(1, Batch { upserts, ..Batch::default() }).unwrap();
    }
    let upserts = (1000..1016).map(scattered).collect();
    store.apply(1, Batch { upserts, ..Batch::default() }).unwrap();

    // Marking a track missing moves it out of its group and back in, which empties the group
    // only when the track was alone in it.
    let ids = ids(&store, "Scattered");
    let kept = cost(&store, Batch { missing: ids[..16].to_vec(), ..Batch::default() });
    let emptied = cost(&store, Batch { missing: ids[16..32].to_vec(), ..Batch::default() });
    // Reading the album's groups for each group emptied would take at least 16,000 steps more.
    assert!(emptied < kept + 500, "{emptied} steps against {kept}");
}

/// Track `i` of album `album` by `artist`, offering the artist an image and a biography.
fn offering(root: &Path, artist: &str, album: &str, i: usize) -> TrackRecord {
    let mut rec = track(root, album, i);
    rec.path = root.join(format!("{artist}/{album}/{i:05}.flac"));
    rec.tags.artists = vec![artist.to_owned()];
    rec.sort.artist = artist.to_lowercase();
    rec.sort.album_artist = artist.to_lowercase();
    rec.artist_image = Some(SidecarImage {
        path: root.join(format!("{artist}/artist.jpg")),
        info: ImageInfo { hash: artist.as_bytes().to_vec(), width: 1, height: 1 },
    });
    rec.artist_biography = Some(Biography::new(&format!("About {artist}")));
    rec
}

/// The statement that resolves an artist's image and biography stops at the first album that
/// offers one and reads only the tracks that do, so planner statistics gathered before any track
/// offered an artist image, over a library of two tracks, don't send it through the whole
/// library. An artist offered nothing is the case that would show it, having no match to stop at.
#[test]
fn early_statistics_leave_a_batch_costing_what_it_changes() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    // Planner statistics gathered over two tracks of one album by one artist, offering it
    // nothing. The writer gathers none for a library this small (`STATISTICS_FROM_TRACKS`); the
    // test does, to show the plan holds even on statistics that small.
    let upserts = (0..2).map(|i| track(&root, "Plain", i)).collect();
    store.apply(1, Batch { upserts, ..Batch::default() }).unwrap();
    store.db().write_blocking(|tx| tx.execute_batch("ANALYZE")).unwrap();
    let upserts = (0..16).map(|i| track(&root, "Mine", i)).collect();
    store.apply(1, Batch { upserts, ..Batch::default() }).unwrap();

    // Rereading 16 tracks of an album whose artist is offered no image or biography, before and
    // after 1,000 albums of other artists that each offer theirs.
    let mine = ids(&store, "Mine");
    let changed = || {
        let upserts = (0..16)
            .map(|i| TrackRecord { id: Some(mine[i]), size: 7, ..track(&root, "Mine", i) })
            .collect();
        Batch { upserts, ..Batch::default() }
    };
    let alone = cost(&store, changed());
    for start in (0..1000).step_by(250) {
        let upserts = (start..start + 250)
            .map(|i| offering(&root, &format!("Other {i}"), &format!("Other {i}"), i))
            .collect();
        store.apply(1, Batch { upserts, ..Batch::default() }).unwrap();
    }
    let among = cost(&store, changed());
    // Reading every track that offers an artist image, or every artist, even once, would take at
    // least 1,000 steps more.
    assert!(among < alone + 500, "{among} steps against {alone}");
}

/// What the identifier rows and match keys add to a batch of 32 upserts, each setting an ISRC and
/// a recording ID, is a fixed number of steps a track, however large the library is: measured as
/// `refresh_track` run on the 32 tracks written, their rows and keys cleared first, as a write
/// finds them new, and as a batch with the identifiers against one without.
#[test]
fn identifier_rows_keep_a_batch_cheap() {
    // Steps a track may cost beyond what its row does today: two rows, two indexes, the keys.
    // Measured at about 320 for the refresh and 130 for the rows alone.
    const PER_TRACK: u64 = 400;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    // The identifiers track `i` carries, distinct per track.
    let identified = |mut rec: TrackRecord, i: usize| {
        rec.tags.isrc = Some(format!("USABC{i:07}"));
        rec.tags.musicbrainz_recording_id = Some(format!("3a1b2c3d-0000-4abc-8def-{i:012}"));
        rec
    };
    // A library to grow, each track with two identifiers, so `identifiers` holds 2,000 rows and a
    // scan of it, which reads at least 2,000 steps a lookup, shows.
    for start in (0..1000).step_by(250) {
        let upserts = (start..start + 250).map(|i| identified(track(&root, "Large", i), i));
        store.apply(1, Batch { upserts: upserts.collect(), ..Batch::default() }).unwrap();
    }
    let batch = |album: &str, tagged: bool| {
        let upserts = (0..32)
            .map(|i| {
                let rec = track(&root, album, i);
                if tagged { identified(rec, 5000 + i) } else { rec }
            })
            .collect();
        Batch { upserts, ..Batch::default() }
    };
    let plain = cost(&store, batch("Plain", false));
    let tagged = cost(&store, batch("Tagged", true));
    let tracks = ids(&store, "Tagged");
    assert_eq!(tracks.len(), 32);
    let cleared = tracks.clone();
    let clear = move |tx: &rusqlite::Transaction<'_>| {
        for id in cleared {
            tx.execute(
                "DELETE FROM identifiers \
                 WHERE library_id = 1 AND entity_kind = 'track' AND entity_id = ?1",
                [id],
            )?;
            tx.execute(
                "UPDATE tracks SET match_key = NULL, match_key_first = NULL, \
                 match_key_version = 0 WHERE id = ?1",
                [id],
            )?;
        }
        Ok(())
    };
    store.db().write_blocking(clear).unwrap();
    let refreshed = steps(&store, || {
        let refresh = move |tx: &rusqlite::Transaction<'_>| {
            for id in tracks {
                crate::db::identifiers::refresh_track(tx, 1, id)?;
            }
            Ok(())
        };
        store.db().write_blocking(refresh).unwrap();
    });
    eprintln!("32 upserts: {plain} steps without identifiers, {tagged} with; refresh {refreshed}");
    assert!(tagged < plain + 32 * PER_TRACK, "{tagged} steps against {plain}");
    assert!(refreshed < 32 * PER_TRACK, "{refreshed} steps to refresh 32 tracks");
}
