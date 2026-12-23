//! The duplicate report: its four kinds, what a recompute reads and writes, and how a reader
//! sees it swapped (`design/identity.md` §2, `design/scanning.md` §14).

use std::cell::{Cell, RefCell};
use std::collections::BTreeSet;
use std::path::Path;
use std::time::Instant;

use jewelcase_scanner::testing::{analyze, encode, write_music_wav};
use jewelcase_scanner::*;
use rusqlite::types::Value;

use super::{count, libraries, make, record};
use crate::db::duplicates::{self, BLOCK_MAX, Kind, Page, Report};
use crate::db::store::SqliteStore;
use crate::db::testing::scale;

/// A song's tags and file, as a test names them.
#[derive(Clone)]
struct Song {
    path: &'static str,
    title: &'static str,
    artist: &'static str,
    album: &'static str,
    number: u32,
    disc: Option<u32>,
    isrc: Option<&'static str>,
    /// The audio key, as one byte repeated; none for 0.
    audio: u8,
    duration_ms: u64,
}

impl Song {
    fn new(path: &'static str, title: &'static str) -> Song {
        Song {
            path,
            title,
            artist: "The Beatles",
            album: "Let It Be",
            number: 1,
            disc: None,
            isrc: None,
            audio: 0,
            duration_ms: 20_000,
        }
    }

    /// The record a scan would make of it under `root`.
    fn record(&self, root: &Path) -> TrackRecord {
        let mut rec = record(root, 0);
        rec.path = root.join(self.path);
        rec.tags.title = Some(self.title.to_owned());
        rec.tags.artists = vec![self.artist.to_owned()];
        rec.tags.album_artists = vec![self.artist.to_owned()];
        rec.tags.album = Some(self.album.to_owned());
        rec.tags.track_number = Some(self.number);
        rec.tags.disc_number = self.disc;
        rec.tags.isrc = self.isrc.map(str::to_owned);
        rec.properties.duration_ms = self.duration_ms;
        if self.audio != 0 {
            rec.audio_key = Some(AudioKey::from_bytes([self.audio; 16]));
            rec.audio_key_version = AUDIO_KEY_VERSION;
        }
        rec
    }
}

/// Scans `songs` into library `lib` under `root`, and returns their track IDs in order.
fn add(store: &SqliteStore, lib: LibraryId, root: &Path, songs: &[Song]) -> Vec<TrackId> {
    let upserts = songs.iter().map(|song| song.record(root)).collect();
    store.apply(lib, Batch { upserts, ..Batch::default() }).unwrap();
    songs.iter().map(|song| track(store, lib, song.path)).collect()
}

/// The ID of library `lib`'s track at `path`.
fn track(store: &SqliteStore, lib: LibraryId, path: &'static str) -> TrackId {
    store
        .db()
        .read_blocking(move |conn| {
            conn.query_row(
                "SELECT id FROM tracks WHERE library_id = ?1 AND path = ?2",
                rusqlite::params![lib, path],
                |r| r.get(0),
            )
        })
        .unwrap()
}

/// Stores `values` as `track`'s fingerprint, at the current analyzer version.
fn fingerprint(store: &SqliteStore, track: TrackId, values: &[u32]) {
    let blob: Vec<u8> = values.iter().flat_map(|value| value.to_le_bytes()).collect();
    store
        .db()
        .write_blocking(move |tx| {
            tx.execute(
                "INSERT OR REPLACE INTO track_fingerprints \
                 (library_id, track_id, analyzer_version, fingerprint) \
                 SELECT library_id, id, ?2, ?3 FROM tracks WHERE id = ?1",
                rusqlite::params![track, ANALYZER_VERSION, blob],
            )
        })
        .unwrap();
}

/// A fingerprint of 300 values drawn from `seed`, unlike any other seed's and not flat: one
/// made-up recording.
fn print(seed: u64) -> Vec<u32> {
    print_of(seed, 300)
}

/// A fingerprint of `len` values drawn from `seed`.
fn print_of(seed: u64, len: usize) -> Vec<u32> {
    let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    (0..len)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 32) as u32
        })
        .collect()
}

/// Marks `tracks` of library `lib` missing, as a scan does.
fn lose(store: &SqliteStore, lib: LibraryId, tracks: Vec<TrackId>) {
    store.apply(lib, Batch { missing: tracks, ..Batch::default() }).unwrap();
}

/// Recomputes library `lib`'s report, never asked to stop.
pub(super) fn recompute(store: &SqliteStore, lib: LibraryId) -> Report {
    let report = duplicates::recompute(store.db(), lib, &|| false).unwrap();
    assert!(!report.stopped());
    report
}

/// One page of library `lib`'s report after `after`, read in one snapshot.
fn page(
    store: &SqliteStore,
    lib: LibraryId,
    kind: Option<Kind>,
    after: Option<duplicates::Cursor>,
    limit: usize,
) -> Option<Page> {
    store.db().read_blocking(move |conn| duplicates::groups(conn, lib, kind, after, limit)).unwrap()
}

/// Library `lib`'s whole report, paged two groups at a time, each group as its kind and its
/// tracks' paths.
pub(super) fn report(store: &SqliteStore, lib: LibraryId) -> Vec<(Kind, Vec<String>)> {
    let mut groups = Vec::new();
    let mut after = None;
    loop {
        let page = page(store, lib, None, after, 2).expect("no recompute ran meanwhile");
        after = page.next();
        let done = page.groups.len() < 2;
        groups
            .extend(page.groups.into_iter().map(|group| (group.kind, paths(store, group.tracks))));
        if done {
            break;
        }
    }
    groups.sort();
    groups
}

/// The groups of `kind` in library `lib`'s report.
pub(super) fn of_kind(store: &SqliteStore, lib: LibraryId, kind: Kind) -> Vec<Vec<String>> {
    report(store, lib).into_iter().filter(|(k, _)| *k == kind).map(|(_, paths)| paths).collect()
}

/// The paths of `tracks`, sorted.
fn paths(store: &SqliteStore, tracks: Vec<TrackId>) -> Vec<String> {
    let mut paths: Vec<String> = store
        .db()
        .read_blocking(move |conn| {
            tracks
                .iter()
                .map(|id| {
                    conn.query_row("SELECT path FROM tracks WHERE id = ?1", [id], |r| r.get(0))
                })
                .collect()
        })
        .unwrap();
    paths.sort();
    paths
}

/// A group of `paths`.
pub(super) fn group(paths: &[&str]) -> Vec<String> {
    let mut paths: Vec<String> = paths.iter().map(|path| (*path).to_owned()).collect();
    paths.sort();
    paths
}

/// Library 2, with a root of its own under `root`.
pub(super) fn add_second_library(store: &SqliteStore, root: &Path) -> std::path::PathBuf {
    let other = root.join("other");
    let at = other.clone();
    store
        .db()
        .write_blocking(move |tx| libraries::create(tx, Some(2), "Other", &[&at], &[]))
        .unwrap();
    store.refresh_roots().unwrap();
    other
}

/// The fingerprints of an MP3 and a FLAC of one recording, and of a different recording, each
/// 20 s, from music the scanner's fixtures synthesise and ffmpeg encodes.
fn real_prints(dir: &Path) -> (Vec<u32>, Vec<u32>, Vec<u32>) {
    let encoded = |seed: u64, ext: &str, args: &[&str]| {
        let wav = dir.join(format!("{seed}.wav"));
        if !wav.exists() {
            write_music_wav(&wav, seed, 20.0);
        }
        let out = dir.join(format!("{seed}.{ext}"));
        encode(&wav, &out, args);
        analyze(&out).fingerprint
    };
    let mp3 = encoded(1, "mp3", &["-c:a", "libmp3lame", "-b:a", "128k"]);
    let flac = encoded(1, "flac", &["-c:a", "flac"]);
    let live = encoded(2, "mp3", &["-c:a", "libmp3lame", "-b:a", "128k"]);
    (mp3, flac, live)
}

#[test]
fn an_mp3_and_a_flac_of_one_song_are_reported() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    let (mp3, flac, _) = real_prints(tmp.path());
    let songs = [
        Song { audio: 1, ..Song::new("Beatles/Let It Be/06 Let It Be.mp3", "Let It Be") },
        Song {
            audio: 2,
            album: "Let It Be (Remastered)",
            ..Song::new("Beatles/Let It Be (Remastered)/06.flac", "Let it Be (Remastered)")
        },
    ];
    let ids = add(&store, 1, &root, &songs);
    fingerprint(&store, ids[0], &mp3);
    fingerprint(&store, ids[1], &flac);

    let done = recompute(&store, 1);
    assert_eq!(done.groups_of(Kind::SameRecording), 1);
    assert_eq!(report(&store, 1), [(Kind::SameRecording, group(&[songs[0].path, songs[1].path]))]);
}

#[test]
fn retagged_copies_are_same_audio() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    // One audio under two albums' tags: the titles share a block, so only the audio rule keeps
    // the pair out of sameRecording.
    let copy = Song { audio: 1, ..Song::new("A/01.flac", "Let It Be") };
    let retagged = Song { album: "Past Masters", number: 7, ..Song::new("B/07.flac", "Let It Be") };
    let retagged = Song { audio: 1, ..retagged };
    let ids = add(&store, 1, &root, &[copy.clone(), retagged.clone()]);
    for id in &ids {
        fingerprint(&store, *id, &print(1));
    }
    recompute(&store, 1);
    assert_eq!(report(&store, 1), [(Kind::SameAudio, group(&[copy.path, retagged.path]))]);

    // Another encoding of the recording joins them in one group: the recording's group holds the
    // copies once each, and they are still sameAudio.
    let flac = Song { audio: 2, album: "Naked", ..Song::new("C/01.flac", "Let It Be") };
    let id = add(&store, 1, &root, std::slice::from_ref(&flac))[0];
    fingerprint(&store, id, &print(1));
    recompute(&store, 1);
    assert_eq!(
        report(&store, 1),
        [
            (Kind::SameAudio, group(&[copy.path, retagged.path])),
            (Kind::SameRecording, group(&[copy.path, retagged.path, flac.path])),
        ]
    );
}

/// A recording found by two blocks is one group: A and B share a match key, B and C only an
/// ISRC, and all three are one recording, so the group is all three and B is in no other.
#[test]
fn a_recording_found_by_two_blocks_is_one_group() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    let isrc = Some("GBAYE0601690");
    let a = Song { audio: 1, ..Song::new("A/06.flac", "Let It Be") };
    let b = Song { audio: 2, album: "Past Masters", isrc, ..Song::new("B/06.flac", "Let It Be") };
    // Another title and artist, so C shares no match key with A or B: only B's ISRC.
    let c = Song {
        audio: 3,
        artist: "Beatles, The",
        album: "Anthology",
        isrc,
        ..Song::new("C/06.flac", "Let It Be (Single Version)")
    };
    let ids = add(&store, 1, &root, &[a.clone(), b.clone(), c.clone()]);
    for id in &ids {
        fingerprint(&store, *id, &print(1));
    }
    let keys: Vec<(String, String)> = store
        .db()
        .read_blocking(|conn| {
            conn.prepare("SELECT match_key, match_key_first FROM tracks ORDER BY path")?
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect()
        })
        .unwrap();
    assert_eq!(keys[0], keys[1], "A and B share a block");
    assert!(keys[2].0 != keys[0].0 && keys[2].1 != keys[0].1, "C shares no key: {keys:?}");

    recompute(&store, 1);
    assert_eq!(report(&store, 1), [(Kind::SameRecording, group(&[a.path, b.path, c.path]))]);
}

#[test]
fn a_live_take_is_not_a_duplicate() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    let (mp3, flac, live) = real_prints(tmp.path());
    // The live take carries the studio take's ISRC, a tagging mistake that puts it in the studio
    // take's block, so its fingerprint is what keeps it out.
    let isrc = Some("GBAYE0601690");
    let studio = Song { audio: 1, isrc, ..Song::new("Studio/06.mp3", "Let It Be") };
    let remaster =
        Song { audio: 2, album: "1", isrc, ..Song::new("Remaster/06.flac", "Let It Be") };
    let concert =
        Song { audio: 3, album: "Live", isrc, ..Song::new("Live/06.mp3", "Let It Be (Live)") };
    let ids = add(&store, 1, &root, &[studio.clone(), remaster.clone(), concert]);
    fingerprint(&store, ids[0], &mp3);
    fingerprint(&store, ids[1], &flac);
    fingerprint(&store, ids[2], &live);
    let shared = count(
        &store,
        "SELECT count(DISTINCT entity_id) FROM identifiers WHERE value = 'GBAYE0601690'",
    );
    assert_eq!(shared, 3, "the three share a block");

    recompute(&store, 1);
    assert_eq!(report(&store, 1), [(Kind::SameRecording, group(&[studio.path, remaster.path]))]);
}

#[test]
fn missing_tracks_are_left_out() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    // An exact copy of an album track in a second folder: the same audio, the same tags and the
    // album in two places.
    let one = Song { audio: 1, ..Song::new("A/Let It Be/06.flac", "Let It Be") };
    let two = Song { path: "B/Let It Be/06.flac", ..one.clone() };
    let flac = Song { audio: 2, album: "Naked", ..Song::new("C/06.flac", "Let It Be") };
    let ids = add(&store, 1, &root, &[one.clone(), two.clone(), flac.clone()]);
    for id in &ids {
        fingerprint(&store, *id, &print(1));
    }
    recompute(&store, 1);
    let both = group(&[one.path, two.path]);
    assert_eq!(
        report(&store, 1),
        [
            (Kind::SameAudio, both.clone()),
            (Kind::SameRecording, group(&[one.path, two.path, flac.path])),
            (Kind::SameTags, both.clone()),
            (Kind::AlbumTwice, both),
        ]
    );

    lose(&store, 1, vec![ids[1]]);
    recompute(&store, 1);
    assert_eq!(report(&store, 1), [(Kind::SameRecording, group(&[one.path, flac.path]))]);
    lose(&store, 1, vec![ids[2]]);
    recompute(&store, 1);
    assert!(report(&store, 1).is_empty());
}

#[test]
fn a_common_key_is_skipped() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    // One more than the most a block may hold, each an encoding of one recording on its own
    // album, sharing one title and artist and so one block.
    let paths: Vec<&'static str> = (0..=BLOCK_MAX)
        .map(|i| &*Box::leak(format!("Album {i}/01.flac").into_boxed_str()))
        .collect();
    let songs: Vec<Song> = paths
        .iter()
        .enumerate()
        .map(|(i, path)| Song {
            audio: i as u8 + 1,
            album: Box::leak(format!("Album {i}").into_boxed_str()),
            ..Song::new(path, "Intro")
        })
        .collect();
    let ids = add(&store, 1, &root, &songs);
    for id in &ids {
        fingerprint(&store, *id, &print(1));
    }
    recompute(&store, 1);
    assert!(report(&store, 1).is_empty(), "a block of {} is skipped", BLOCK_MAX + 1);

    // A missing track is no member of a block: at exactly the most, the block is compared.
    lose(&store, 1, vec![ids[0]]);
    recompute(&store, 1);
    assert_eq!(report(&store, 1), [(Kind::SameRecording, group(&paths[1..]))]);
}

#[test]
fn discs_are_not_an_album_twice() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    let abbey =
        |path, title, number| Song { album: "Abbey Road", number, ..Song::new(path, title) };
    // Discs in folders named as discs, untagged; and discs in folders of any name, tagged.
    let discs = [
        abbey("Beatles/Abbey Road/CD1/01.flac", "Come Together", 1),
        abbey("Beatles/Abbey Road/CD1/02.flac", "Something", 2),
        abbey("Beatles/Abbey Road/CD2/01.flac", "Here Comes the Sun", 1),
        Song { disc: Some(1), ..Song::new("Beatles/Let It Be, the first/01.flac", "Two of Us") },
        Song { disc: Some(2), ..Song::new("Beatles/Let It Be, the second/01.flac", "Get Back") },
    ];
    add(&store, 1, &root, &discs);
    recompute(&store, 1);
    assert!(report(&store, 1).is_empty(), "{:?}", report(&store, 1));

    // A copy of one disc of each is the album twice, its every track the group.
    let copies = [
        abbey("Copies/Abbey Road/CD2/01.flac", "Here Comes the Sun", 1),
        Song { disc: Some(2), ..Song::new("Copies/Let It Be/01.flac", "Get Back") },
    ];
    add(&store, 1, &root, &copies);
    recompute(&store, 1);
    assert_eq!(
        of_kind(&store, 1, Kind::AlbumTwice),
        [
            group(&[discs[0].path, discs[1].path, discs[2].path, copies[0].path]),
            group(&[discs[3].path, discs[4].path, copies[1].path]),
        ]
    );
}

#[test]
fn the_same_track_on_another_disc_is_not_the_same_tags() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    // Track 1 of each disc of one album, under one title and artist.
    let first = Song { disc: Some(1), ..Song::new("Live/CD1/01.flac", "Intro") };
    let second = Song { disc: Some(2), ..Song::new("Live/CD2/01.flac", "Intro") };
    add(&store, 1, &root, &[first.clone(), second]);
    recompute(&store, 1);
    assert_eq!(of_kind(&store, 1, Kind::SameTags), Vec::<Vec<String>>::new());

    // A copy of the first with no disc tag is the first disc's: the same tags.
    let untagged = Song { disc: None, ..Song::new("Copy/01.flac", "Intro") };
    add(&store, 1, &root, std::slice::from_ref(&untagged));
    recompute(&store, 1);
    assert_eq!(of_kind(&store, 1, Kind::SameTags), [group(&[first.path, untagged.path])]);
}

#[test]
fn duplicates_stay_inside_a_library() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    let other = add_second_library(&store, &root);
    // The same file in each library, under the same tags: alone in each, a duplicate of nothing.
    let song = Song { audio: 1, ..Song::new("Let It Be/06.flac", "Let It Be") };
    let flac = Song { audio: 2, album: "Naked", ..Song::new("Naked/06.flac", "Let It Be") };
    let ids = [
        add(&store, 1, &root, std::slice::from_ref(&song)),
        add(&store, 2, &other, std::slice::from_ref(&flac)),
    ];
    for id in ids.concat() {
        fingerprint(&store, id, &print(1));
    }
    recompute(&store, 1);
    recompute(&store, 2);
    assert!(report(&store, 1).is_empty());
    assert!(report(&store, 2).is_empty());

    // A copy in each makes a group in each, of its own tracks.
    let copy = Song { path: "Copy/06.flac", ..song.clone() };
    add(&store, 1, &root, std::slice::from_ref(&copy));
    let flac_copy = Song { path: "Copy/06.flac", ..flac.clone() };
    add(&store, 2, &other, &[flac_copy]);
    recompute(&store, 1);
    assert_eq!(report(&store, 1)[0], (Kind::SameAudio, group(&[song.path, copy.path])));
    assert_eq!(report(&store, 2), []);
    recompute(&store, 2);
    assert_eq!(report(&store, 2)[0], (Kind::SameAudio, group(&[flac.path, "Copy/06.flac"])));
    for lib in [1, 2] {
        for (_, paths) in report(&store, lib) {
            assert_eq!(paths.len(), 2, "library {lib}: {paths:?}");
        }
    }
    let across = count(
        &store,
        "SELECT count(*) FROM duplicate_members m JOIN tracks t ON t.id = m.track_id \
         JOIN duplicate_groups g ON g.id = m.group_id \
         WHERE t.library_id <> m.library_id OR g.library_id <> m.library_id",
    );
    assert_eq!(across, 0);
    // Each library holds one run, its older ones deleted.
    let runs =
        count(&store, "SELECT count(DISTINCT library_id || ' ' || run) FROM duplicate_groups");
    assert_eq!(runs, 2);
}

/// Every row of every table but the report's, with the library's `duplicates_*` columns left
/// out, each table's rows sorted.
fn everything_else(store: &SqliteStore) -> Vec<(String, Vec<String>)> {
    store
        .db()
        .read_blocking(|conn| {
            let tables: Vec<String> = conn
                .prepare(
                    "SELECT name FROM sqlite_schema WHERE type = 'table' \
                     AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'duplicate_%' ORDER BY name",
                )?
                .query_map([], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            let mut out = Vec::new();
            for table in tables {
                let columns: Vec<String> = conn
                    .prepare(
                        "SELECT name FROM pragma_table_info(?1) \
                         WHERE name NOT LIKE 'duplicates_%' ORDER BY cid",
                    )?
                    .query_map([&table], |r| r.get(0))?
                    .collect::<rusqlite::Result<_>>()?;
                let sql = format!("SELECT {} FROM \"{table}\"", columns.join(", "));
                let mut statement = conn.prepare(&sql)?;
                let mut rows: Vec<String> = statement
                    .query_map([], |r| {
                        let values: Vec<Value> = (0..columns.len())
                            .map(|i| r.get(i))
                            .collect::<rusqlite::Result<_>>()?;
                        Ok(format!("{values:?}"))
                    })?
                    .collect::<rusqlite::Result<_>>()?;
                rows.sort();
                out.push((table, rows));
            }
            Ok(out)
        })
        .unwrap()
}

#[test]
fn recompute_touches_only_its_tables() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    let one = Song { audio: 1, ..Song::new("A/Let It Be/06.flac", "Let It Be") };
    let two = Song { path: "B/Let It Be/06.flac", ..one.clone() };
    let flac = Song { audio: 2, album: "Naked", ..Song::new("C/06.flac", "Let It Be") };
    let ids = add(&store, 1, &root, &[one, two, flac]);
    for id in &ids {
        fingerprint(&store, *id, &print(1));
    }
    let before = everything_else(&store);
    let feed = count(&store, "SELECT count(*) FROM library_changes");
    let done = recompute(&store, 1);
    assert_eq!(Kind::ALL.map(|kind| done.groups_of(kind)), [1, 1, 1, 1]);
    assert_eq!(everything_else(&store), before);
    assert_eq!(count(&store, "SELECT count(*) FROM library_changes"), feed);
    // And again, over a report already there.
    recompute(&store, 1);
    assert_eq!(everything_else(&store), before);
}

/// `pairs` pairs of exact copies under library 1's `root`, each pair its own song, the pair
/// `i` at `audio` key `start + i`: three rows each of the report.
pub(super) fn copies(store: &SqliteStore, root: &Path, start: usize, pairs: usize) {
    let upserts = (start..start + pairs)
        .flat_map(|i| {
            let mut rec = record(root, i);
            let key = AudioKey::from_bytes((i as u128 + 1).to_le_bytes());
            rec.audio_key = Some(key);
            rec.audio_key_version = AUDIO_KEY_VERSION;
            let mut copy = rec.clone();
            copy.path = root.join(format!("Copies/{i}.flac"));
            copy.tags.album = Some(format!("Copies {i}"));
            [rec, copy]
        })
        .collect();
    store.apply(1, Batch { upserts, ..Batch::default() }).unwrap();
}

/// Groups of library 1's report as a set of their tracks, read whole in one snapshot.
fn whole(store: &SqliteStore) -> BTreeSet<Vec<TrackId>> {
    let mut groups = BTreeSet::new();
    let mut after = None;
    while let Some(page) = page(store, 1, None, after, 1_000) {
        after = page.next();
        let done = page.groups.is_empty();
        groups.extend(page.groups.into_iter().map(|group| group.tracks));
        if done {
            break;
        }
    }
    groups
}

/// How many groups a reader paging library 1's report is shown, counting any listed twice.
fn listed(store: &SqliteStore) -> usize {
    let mut listed = 0;
    let mut after = None;
    while let Some(page) = page(store, 1, None, after, 1_000) {
        after = page.next();
        if page.groups.is_empty() {
            break;
        }
        listed += page.groups.len();
    }
    listed
}

#[test]
fn a_stopped_recompute_keeps_the_last_report() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    // 900 rows of report, so its writes take two chunks.
    copies(&store, &root, 0, 300);
    let first = recompute(&store, 1);
    assert_eq!(first.groups_of(Kind::SameAudio), 300);
    assert!(first.writes > 1 && first.most_rows <= 500, "{first:?}");
    let last = whole(&store);
    assert_eq!(last.len(), 300);
    let run = first.run;

    // Stopped at each point in turn, until one is stopped too late to stop it.
    copies(&store, &root, 300, 1);
    let mut partial = false;
    for stop_at in 1.. {
        let asked = Cell::new(0);
        let stop = || {
            asked.set(asked.get() + 1);
            asked.get() >= stop_at
        };
        let stopped = duplicates::recompute(store.db(), 1, &stop).unwrap();
        if !stopped.stopped() {
            break;
        }
        assert_eq!(whole(&store), last, "stopped at the {stop_at}th ask");
        let status = store.db().read_blocking(|conn| duplicates::status(conn, 1)).unwrap().unwrap();
        assert_eq!(Some(status.run), run);
        partial |= count(&store, "SELECT count(*) FROM duplicate_groups WHERE run > 1") > 0;
    }
    assert!(partial, "some stop left a partial run");
    // The recompute that finished wrote its run alone, whatever the stopped ones left.
    assert_eq!(listed(&store), 301);

    // A failed write leaves it the same.
    let fresh = recompute(&store, 1);
    let kept = whole(&store);
    copies(&store, &root, 301, 1);
    store
        .db()
        .write_blocking(|tx| {
            tx.execute_batch(
                "CREATE TRIGGER full BEFORE INSERT ON duplicate_members \
                 WHEN (SELECT count(*) FROM duplicate_members) >= 700 \
                 BEGIN SELECT RAISE(ABORT, 'full'); END",
            )
        })
        .unwrap();
    assert!(duplicates::recompute(store.db(), 1, &|| false).is_err());
    assert_eq!(whole(&store), kept);
    store.db().write_blocking(|tx| tx.execute_batch("DROP TRIGGER full")).unwrap();

    // The next recompute deletes what the failed one wrote, and the old run after its swap.
    let next = recompute(&store, 1);
    assert_eq!(next.groups_of(Kind::SameAudio), 302);
    assert!(next.run > fresh.run && next.most_rows <= 500, "{next:?}");
    assert_eq!(count(&store, "SELECT count(DISTINCT run) FROM duplicate_groups"), 1);
    assert_eq!(count(&store, "SELECT count(*) FROM duplicate_groups"), 302);
    assert_eq!(count(&store, "SELECT count(*) FROM duplicate_members"), 604);
}

#[test]
fn a_reader_sees_one_run() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    copies(&store, &root, 0, 300);
    recompute(&store, 1);
    let before = whole(&store);
    copies(&store, &root, 300, 20);

    // A reader pages 50 groups at a time, a page each time the recompute asks whether to stop,
    // which it does between each of its reads and writes, the swap among them.
    let seen: RefCell<Vec<BTreeSet<Vec<TrackId>>>> = RefCell::new(Vec::new());
    let reading = RefCell::new((None, BTreeSet::new()));
    let restarts = Cell::new(0);
    let read_a_page = || {
        let mut reading = reading.borrow_mut();
        let (after, groups) = &mut *reading;
        match page(&store, 1, None, *after, 50) {
            None => {
                // The run was replaced between pages: start again.
                restarts.set(restarts.get() + 1);
                *after = None;
                groups.clear();
            }
            Some(page) => {
                *after = page.next();
                if page.groups.is_empty() {
                    seen.borrow_mut().push(std::mem::take(groups));
                    *after = None;
                } else {
                    groups.extend(page.groups.into_iter().map(|group| group.tracks));
                }
            }
        }
        false
    };
    let report = duplicates::recompute(store.db(), 1, &read_a_page).unwrap();
    assert!(!report.stopped());
    let after = whole(&store);
    assert_eq!(after.len(), 320);
    let seen = seen.into_inner();
    assert!(!seen.is_empty());
    for whole_run in &seen {
        assert!(*whole_run == before || *whole_run == after, "{} groups", whole_run.len());
    }
    assert!(restarts.get() > 0, "a reader was paging as the run was swapped");

    // A cursor from the old run is refused once the new one is in.
    let first = page(&store, 1, None, None, 1).unwrap();
    copies(&store, &root, 320, 1);
    recompute(&store, 1);
    assert_eq!(page(&store, 1, None, first.next(), 1), None);
}

#[test]
fn a_kind_is_paged_alone() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    let one = Song { audio: 1, ..Song::new("A/Let It Be/06.flac", "Let It Be") };
    let two = Song { path: "B/Let It Be/06.flac", ..one.clone() };
    add(&store, 1, &root, &[one, two]);
    copies(&store, &root, 0, 3);
    recompute(&store, 1);
    let mut after = None;
    let mut found = Vec::new();
    while let Some(page) = page(&store, 1, Some(Kind::SameAudio), after, 1) {
        after = page.next();
        if page.groups.is_empty() {
            break;
        }
        found.extend(page.groups.into_iter().map(|group| group.kind));
    }
    assert_eq!(found, [Kind::SameAudio; 4]);
    let tags = page(&store, 1, Some(Kind::SameTags), None, 10).unwrap();
    assert_eq!(tags.groups.len(), 1);
    assert_eq!(page(&store, 1, Some(Kind::SameRecording), None, 10).unwrap().groups, []);
}

/// Paging every kind a group at a time crosses from one kind to the next and lists each group of
/// the run once, as one read of them all does.
#[test]
fn every_kind_pages_across_the_kinds() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    let one = Song { audio: 1, ..Song::new("A/Let It Be/06.flac", "Let It Be") };
    let two = Song { path: "B/Let It Be/06.flac", ..one.clone() };
    let flac = Song { audio: 2, album: "Naked", ..Song::new("C/06.flac", "Let It Be") };
    let ids = add(&store, 1, &root, &[one, two, flac]);
    for id in &ids {
        fingerprint(&store, *id, &print(1));
    }
    copies(&store, &root, 0, 3);
    recompute(&store, 1);
    let mut after = None;
    let mut paged = Vec::new();
    while let Some(page) = page(&store, 1, None, after, 1) {
        after = page.next();
        if page.groups.is_empty() {
            break;
        }
        paged.extend(page.groups.into_iter().map(|group| (group.kind, group.id)));
    }
    let all: Vec<(Kind, i64)> = page(&store, 1, None, None, 100)
        .unwrap()
        .groups
        .into_iter()
        .map(|group| (group.kind, group.id))
        .collect();
    assert_eq!(paged, all);
    let kinds: BTreeSet<Kind> = paged.iter().map(|(kind, _)| *kind).collect();
    assert_eq!(kinds.len(), 4, "{paged:?}");
    // By kind as stored, then by ID: four sameAudio groups, then the others one each.
    assert_eq!(paged.len(), 7);
}

/// A page deep into a kind costs a seek, not a walk of the groups before it: both of its
/// statements search `duplicate_groups_by_run` up to the cursor, and one run past 1,000 groups
/// takes a handful of steps.
#[test]
fn a_deep_page_seeks_to_its_cursor() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    copies(&store, &root, 0, 1_000);
    recompute(&store, 1);
    let run = status(&store, 1).run;
    let deep = page(&store, 1, Some(Kind::SameAudio), None, 998).unwrap().next().unwrap();
    let (plans, steps) = store
        .db()
        .read_blocking(move |conn| {
            let mut plans = Vec::new();
            let rest = rusqlite::params![1, run, "sameAudio", deep.group, 10];
            let later = rusqlite::params![1, run, "sameAudio", 10];
            for (sql, params) in [(duplicates::PAGE_REST, rest), (duplicates::PAGE_LATER, later)] {
                plans.push(
                    conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?
                        .query_map(params, |r| r.get::<_, String>(3))?
                        .collect::<rusqlite::Result<Vec<_>>>()?
                        .join("; "),
                );
            }
            let mut rest = conn.prepare(duplicates::PAGE_REST)?;
            let found = rest
                .query_map(rusqlite::params![1, run, "sameAudio", deep.group, 10], |r| {
                    r.get::<_, i64>(0)
                })?
                .count();
            assert_eq!(found, 2);
            Ok((plans, rest.get_status(rusqlite::StatementStatus::VmStep)))
        })
        .unwrap();
    assert!(
        plans[0].contains("duplicate_groups_by_run (library_id=? AND run=? AND kind=? AND id>?)"),
        "{plans:?}"
    );
    assert!(
        plans[1].contains("duplicate_groups_by_run (library_id=? AND run=? AND kind>?)"),
        "{plans:?}"
    );
    // Walking the 998 groups before the cursor takes thousands of steps.
    assert!(steps < 200, "{steps} steps");
}

/// The stamp the report is as of: library `lib`'s status.
pub(super) fn status(store: &SqliteStore, lib: LibraryId) -> duplicates::Status {
    store.db().read_blocking(move |conn| duplicates::status(conn, lib)).unwrap().unwrap()
}

#[test]
fn the_report_is_as_of_the_stamp_its_first_read_saw() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    copies(&store, &root, 0, 2);
    assert!(status(&store, 1).dirty(), "no report yet");
    let set = |stamp: i64| {
        store
            .db()
            .write_blocking(move |tx| {
                tx.execute("UPDATE libraries SET identity_changed_at = ?1 WHERE id = 1", [stamp])
            })
            .unwrap();
    };
    set(1_000);
    let done = recompute(&store, 1);
    assert_eq!(done.as_of, 1_000);
    let quiet = status(&store, 1);
    assert_eq!(quiet.as_of, 1_000);
    assert!(!quiet.dirty());
    assert!(quiet.computed_at.is_some());

    // A writer that read its time before the recompute began commits during it, with a stamp
    // far older than the recompute's own clock. The report is dirty all the same, since it
    // records the stamp its first read saw, never a time.
    let asked = Cell::new(0);
    let stamped_meanwhile = || {
        asked.set(asked.get() + 1);
        store
            .db()
            .write_blocking(|tx| {
                tx.execute("UPDATE libraries SET identity_changed_at = identity_changed_at + 1", [])
            })
            .unwrap();
        false
    };
    let done = duplicates::recompute(store.db(), 1, &stamped_meanwhile).unwrap();
    let now = status(&store, 1);
    assert!(done.as_of > 1_000 && done.as_of < now.identity_changed_at, "{done:?} {now:?}");
    assert_eq!(now.as_of, done.as_of);
    assert!(now.identity_changed_at < 1_000_000, "far older than any clock");
    assert!(now.dirty());
    recompute(&store, 1);
    assert!(!status(&store, 1).dirty());
}

/// A scan batch committed after the recompute's first read leaves the library dirty even with the
/// clock behind the stamp, as when two stamping writes fall in one millisecond: each stamping
/// write raises the stamp, never only keeps it.
#[test]
fn a_write_after_the_first_read_leaves_the_report_dirty_whatever_the_clock() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let store = make(&root);
    copies(&store, &root, 0, 2);
    let aside = add(&store, 1, &root, &[Song::new("Aside/01.flac", "Aside")])[0];
    // A stamp ahead of the clock: no batch's own time is later.
    let future = i64::MAX / 2;
    store
        .db()
        .write_blocking(move |tx| {
            tx.execute("UPDATE libraries SET identity_changed_at = ?1 WHERE id = 1", [future])
        })
        .unwrap();

    // A real scan batch at every ask, marking a track missing or bringing it back.
    let gone = Cell::new(false);
    let scanning_meanwhile = || {
        let batch = if gone.get() {
            Batch { returned: vec![aside], ..Batch::default() }
        } else {
            Batch { missing: vec![aside], ..Batch::default() }
        };
        store.apply(1, batch).unwrap();
        gone.set(!gone.get());
        false
    };
    let done = duplicates::recompute(store.db(), 1, &scanning_meanwhile).unwrap();
    let now = status(&store, 1);
    assert!(done.as_of > future, "the first read saw a batch's stamp: {done:?}");
    assert!(now.identity_changed_at > done.as_of, "{now:?}");
    assert!(now.dirty());
}

/// The duplicates recompute on a generated library ([`scale::records`]) of `BENCH_TRACKS` tracks
/// (default 500,000), with 20,000 candidate blocks (scaled down with the library) of 2 to 8
/// tracks sharing a match key, half of each block one recording, a hundred blocks too large to
/// compare, and an exact copy of every fiftieth track; then a recompute over that report. Prints
/// each recompute's time, groups and writes, and fails only when a write held more than 500 rows:
/// `cargo test --release -p jewelcase-server duplicates_bench -- --ignored --nocapture`.
#[test]
#[ignore = "benchmark"]
fn duplicates_bench() {
    let tracks = scale::size();
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    std::fs::create_dir_all(&root).unwrap();
    let store = make(&root);
    let started = Instant::now();
    scale::fill(&store, 1, scale::records(&root, tracks));
    eprintln!("{tracks} tracks generated in {:.1?}", started.elapsed());

    let blocks = (20_000 * tracks / 500_000).max(1);
    let started = Instant::now();
    // Blocks of 2 to 8 tracks, spread through the library by ID, then 100 of 40.
    let mut members: Vec<(i64, usize, bool)> = Vec::new();
    let ids: Vec<i64> = store
        .db()
        .read_blocking(|conn| {
            conn.prepare("SELECT id FROM tracks WHERE library_id = 1 ORDER BY id")?
                .query_map([], |r| r.get(0))?
                .collect()
        })
        .unwrap();
    let mut next = 0;
    let spread = ids.len() / (blocks * 5 + 4_000).max(1);
    for block in 0..blocks + 100 {
        let size = if block < blocks { 2 + block % 7 } else { BLOCK_MAX + 8 };
        for member in 0..size {
            members.push((ids[next % ids.len()], block, member < size / 2 + 1));
            next += spread.max(1);
        }
    }
    let in_blocks = members.len();
    // Every track its own audio, and every fiftieth's copied by the next one.
    for (chunk, ids) in ids.chunks(500).enumerate() {
        let ids = ids.to_vec();
        store
            .db()
            .write_blocking(move |tx| {
                let mut key = tx.prepare("UPDATE tracks SET audio_key = ?2 WHERE id = ?1")?;
                for (i, id) in ids.into_iter().enumerate() {
                    let n = (chunk * 500 + i) as u128;
                    let audio = if n % 50 == 1 { n - 1 } else { n };
                    key.execute(rusqlite::params![id, (audio + 1).to_le_bytes()])?;
                }
                Ok(())
            })
            .unwrap();
    }
    for chunk in members.chunks(500) {
        let chunk = chunk.to_vec();
        store
            .db()
            .write_blocking(move |tx| {
                let mut key = tx.prepare(
                    "UPDATE tracks SET match_key = ?2, match_key_first = ?2, duration_us = ?3 \
                     WHERE id = ?1",
                )?;
                let mut insert_print = tx.prepare(
                    "INSERT OR REPLACE INTO track_fingerprints \
                     (library_id, track_id, analyzer_version, fingerprint) VALUES (1, ?1, ?2, ?3)",
                )?;
                for (id, block, same) in chunk {
                    key.execute(rusqlite::params![id, format!("block {block}"), 240_000_000])?;
                    // 948 values, a 120 s fingerprint: the block's recording or one of its own.
                    let seed = if same { block as u64 } else { 1_000_000 + id.cast_unsigned() };
                    let blob: Vec<u8> =
                        print_of(seed, 948).iter().flat_map(|value| value.to_le_bytes()).collect();
                    insert_print.execute(rusqlite::params![id, ANALYZER_VERSION, blob])?;
                }
                Ok(())
            })
            .unwrap();
    }
    eprintln!(
        "{blocks} blocks and 100 too large, {in_blocks} tracks in them, set up in {:.1?}",
        started.elapsed()
    );

    for pass in ["first", "over a report"] {
        let started = Instant::now();
        let report = recompute(&store, 1);
        eprintln!(
            "recompute, {pass}: {:.1?}; groups {:?}; {} writes, at most {} rows, the longest {:.1?}",
            started.elapsed(),
            Kind::ALL.map(|kind| (kind, report.groups_of(kind))),
            report.writes,
            report.most_rows,
            report.longest_write,
        );
        assert!(report.most_rows <= 500, "{report:?}");
        assert!(report.groups_of(Kind::SameRecording) > 0);
    }
}
