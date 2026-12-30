//! A present track absorbing a missing one (`design/identity.md` §2, Absorb): what users attached
//! to the missing track follows, as their own edits would move it, and the missing track's row
//! stays, naming its survivor.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use jewelcase_catalog::mutate::{self, Fate, Writer};
use jewelcase_scanner::testing::{self, InspectStore};
use jewelcase_scanner::{LibraryConfig, TrackId};
use rusqlite::types::Value;
use rusqlite::{Connection, params};

use crate::db::absorb::{Absorbed, Join, PLAYS, absorb, is_replacement};
use crate::db::effects::record;
use crate::db::feed::{self, Feed};
use crate::db::store::SqliteStore;
use crate::db::testing::{Album, Track, User, access, library, open};
use crate::db::{Database, liked_songs, now_ms, queue};

/// The missing track, its survivor, a track of library 1 nothing joins, a second missing track,
/// and library 2's track.
const M: TrackId = 11;
const N: TrackId = 12;
const OTHER: TrackId = 13;
const GONE: TrackId = 14;
const ELSEWHERE: TrackId = 21;

/// A day, in milliseconds.
const DAY: i64 = 24 * 60 * 60 * 1000;
/// When `M` went missing.
const MISSING_AT: i64 = 100 * DAY;
/// When `M` was added, before `N`.
const M_ADDED: i64 = 10 * DAY;

/// Two audio keys.
const KEY: [u8; 16] = [1; 16];
const OTHER_KEY: [u8; 16] = [2; 16];

/// Library 1 holding `M`, missing since [`MISSING_AT`] and added at [`M_ADDED`], `N`, added a day
/// after `M` went missing, and so its replacement, `OTHER` and `GONE`, missing too; library 2
/// holding `ELSEWHERE`. Users 1 (the owner), 2 and 3 reach library 1, each with a Liked Songs.
/// No track has an audio key, and no scan has run.
fn fixture() -> (tempfile::TempDir, Arc<Database>) {
    let (temp, db) = open();
    db.write_blocking(|tx| {
        User::new(1, "owner").insert(tx)?;
        User::new(2, "user").insert(tx)?;
        User::new(3, "user").insert(tx)?;
        library(tx, 1, "Music", "/music")?;
        library(tx, 2, "Other", "/other")?;
        access(tx, 2, 1)?;
        access(tx, 3, 1)?;
        liked_songs::ensure(tx)?;
        Album::new(101, 1).insert(tx)?;
        Album::new(201, 2).insert(tx)?;
        let track = |id, library, album| Track { added_at: id, ..Track::new(id, library, album) };
        Track { missing_since: Some(MISSING_AT), added_at: M_ADDED, ..track(M, 1, 101) }
            .insert(tx)?;
        Track { added_at: MISSING_AT + DAY, ..track(N, 1, 101) }.insert(tx)?;
        track(OTHER, 1, 101).insert(tx)?;
        Track { missing_since: Some(MISSING_AT), ..track(GONE, 1, 101) }.insert(tx)?;
        track(ELSEWHERE, 2, 201).insert(tx)
    })
    .unwrap();
    (temp, db)
}

/// Runs `sql` on the writer.
fn run(db: &Database, sql: &'static str) {
    db.write_blocking(move |tx| tx.execute_batch(sql)).unwrap();
}

/// Gives track `id` audio key `key`.
fn set_key(db: &Database, id: TrackId, key: [u8; 16]) {
    db.write_blocking(move |tx| {
        tx.execute("UPDATE tracks SET audio_key = ?2 WHERE id = ?1", params![id, key.to_vec()])
    })
    .unwrap();
}

/// Makes `f` a write of `user`'s in library 1, as their own request would make it, recorded as
/// the server records it.
fn as_user<T: Send + 'static>(
    db: &Database,
    user: i64,
    f: impl FnOnce(&mut Writer) -> Result<T, mutate::Error> + Send + 'static,
) -> T {
    db.write_blocking(move |tx| {
        let mut effects = |effect| record(tx, user, 1, effect);
        let mut w = Writer::new(tx, user, 1, now_ms(), &mut effects);
        Ok(f(&mut w).map_err(|error| error.to_string()))
    })
    .unwrap()
    .unwrap()
}

/// Joins `missing` to `present` in library 1, which must not be refused.
fn join(db: &Database, missing: TrackId, present: TrackId) -> Join {
    match absorb(db, 1, missing, present).unwrap() {
        Absorbed::Joined(join) => join,
        Absorbed::Refused => panic!("{missing} into {present} was refused"),
    }
}

/// The rows `sql` selects, each as its values.
fn rows(db: &Database, sql: &'static str) -> Vec<Vec<Value>> {
    db.read_blocking(move |conn| select(conn, sql)).unwrap()
}

/// [`rows`] on `conn`.
fn select(conn: &Connection, sql: &str) -> rusqlite::Result<Vec<Vec<Value>>> {
    let mut statement = conn.prepare(sql)?;
    let width = statement.column_count();
    statement.query_map([], |row| (0..width).map(|i| row.get(i)).collect())?.collect()
}

/// The one integer `sql` selects.
fn number(db: &Database, sql: &'static str) -> i64 {
    db.read_blocking(move |conn| conn.query_row(sql, [], |r| r.get(0))).unwrap()
}

/// `user`'s account feed after position `after`, as (kind, entity, item key, op), in order.
fn account_feed(db: &Database, user: i64, after: i64) -> Vec<(String, i64, i64, String)> {
    db.read_blocking(move |conn| {
        conn.prepare(
            "SELECT kind, entity_id, item_key, op FROM account_changes \
             WHERE user_id = ?1 AND position > ?2 ORDER BY position",
        )?
        .query_map([user, after], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
        .collect()
    })
    .unwrap()
}

/// Where `user`'s account feed is.
fn account_head(db: &Database, user: i64) -> i64 {
    db.read_blocking(move |conn| feed::head(conn, Feed::Account(user))).unwrap()
}

/// `(kind, entity, key, op)` as [`account_feed`] lists it.
fn fed(kind: &str, entity: i64, key: i64, op: &str) -> (String, i64, i64, String) {
    (kind.to_owned(), entity, key, op.to_owned())
}

/// The `(key, track)` of each item of playlist `id`, in key order.
fn items(db: &Database, id: i64) -> Vec<(i64, i64)> {
    db.read_blocking(move |conn| {
        conn.prepare(
            "SELECT key, track_id FROM playlist_items WHERE playlist_id = ?1 ORDER BY key",
        )?
        .query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect()
    })
    .unwrap()
}

/// Playlist `id`'s version.
fn version(db: &Database, id: i64) -> i64 {
    db.read_blocking(move |conn| {
        conn.query_row("SELECT version FROM playlists WHERE id = ?1", [id], |r| r.get(0))
    })
    .unwrap()
}

/// The ID of `user`'s Liked Songs in library 1.
fn liked_id(db: &Database, user: i64) -> i64 {
    db.read_blocking(move |conn| {
        conn.query_row(
            "SELECT id FROM playlists WHERE user_id = ?1 AND library_id = 1 AND kind = 'liked'",
            [user],
            |r| r.get(0),
        )
    })
    .unwrap()
}

/// The tracks `user` hid in library 1.
fn hidden(db: &Database, user: i64) -> Vec<i64> {
    db.read_blocking(move |conn| {
        conn.prepare(
            "SELECT track_id FROM hidden_tracks WHERE user_id = ?1 AND library_id = 1 \
             ORDER BY track_id",
        )?
        .query_map([user], |r| r.get(0))?
        .collect()
    })
    .unwrap()
}

/// Track `id`'s `(missing_since, replaced_by, replaced_exact, added_at)`.
fn state(db: &Database, id: TrackId) -> (Option<i64>, Option<i64>, bool, i64) {
    db.read_blocking(move |conn| {
        conn.query_row(
            "SELECT missing_since, replaced_by, replaced_exact, added_at FROM tracks WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
    })
    .unwrap()
}

/// Playlist items of the missing track follow it onto the survivor in place, in every user's
/// playlists, and each playlist that changed moves on a version and has its rows in its user's
/// account feed, as an edit of theirs would; a playlist without it is left alone.
#[test]
fn playlist_places_follow() {
    let (_temp, db) = fixture();
    as_user(&db, 1, |w| w.create_playlist(501, "Road", None, vec![M, OTHER, M]));
    as_user(&db, 1, |w| w.create_playlist(503, "Without", None, vec![OTHER]));
    as_user(&db, 2, |w| w.create_playlist(502, "Theirs", None, vec![M]));
    let before = [501, 502, 503].map(|id| (items(&db, id), version(&db, id)));
    let heads = [1, 2].map(|user| account_head(&db, user));

    let join = join(&db, M, N);

    let [(road, road_version), (theirs, theirs_version), without] = before;
    let follow = |items: &[(i64, i64)]| -> Vec<(i64, i64)> {
        items.iter().map(|&(key, track)| (key, if track == M { N } else { track })).collect()
    };
    assert_eq!(items(&db, 501), follow(&road));
    assert_eq!(items(&db, 502), follow(&theirs));
    assert_eq!((items(&db, 503), version(&db, 503)), without);
    assert_eq!(version(&db, 501), road_version + 1);
    assert_eq!(version(&db, 502), theirs_version + 1);
    assert_eq!(number(&db, "SELECT count(*) FROM playlist_items WHERE track_id = 11"), 0);

    let (first, last) = (road[0].0, road[2].0);
    assert_eq!(
        account_feed(&db, 1, heads[0]),
        [
            fed("playlistItem", 501, first, "upsert"),
            fed("playlistItem", 501, last, "upsert"),
            fed("playlist", 501, 0, "upsert"),
        ]
    );
    assert_eq!(
        account_feed(&db, 2, heads[1]),
        [fed("playlistItem", 502, theirs[0].0, "upsert"), fed("playlist", 502, 0, "upsert")]
    );
    let moved: Vec<(i64, Vec<(i64, i64)>)> = join
        .users
        .iter()
        .map(|(user, done)| (*user, done.items.iter().map(|p| (p.playlist, p.key)).collect()))
        .collect();
    assert_eq!(moved, [(1, vec![(501, first), (501, last)]), (2, vec![(502, theirs[0].0)])]);
}

/// One way a track is found missing and another track added, and whether the other is the
/// missing one's replacement.
struct Case {
    name: &'static str,
    /// The library's scans, each as when it was created and started.
    scans: &'static [(i64, i64)],
    /// When the other track was added.
    added_at: i64,
    /// Whether it holds the missing track's audio key.
    same_key: bool,
    replacement: bool,
}

/// A hide moves onto a replacement and is dropped onto a kept copy. A replacement is a track
/// added since the scan that marked the missing one missing started, before the mark too, or,
/// with no such scan row left, since the mark; or an exact copy added within 7 days before it.
/// An MP3 replaced by a FLAC in one scan is a replacement whichever of them the walk reaches
/// first.
#[test]
fn a_hide_follows_a_replacement_only() {
    const HOUR: i64 = 60 * 60 * 1000;
    // The scan that marked it missing started an hour before; another started a day after.
    const MARKING: (i64, i64) = (MISSING_AT - HOUR, MISSING_AT - HOUR);
    const LATER: (i64, i64) = (MISSING_AT + DAY, MISSING_AT + DAY);
    let cases = [
        Case {
            name: "added in a later scan",
            scans: &[MARKING, LATER],
            added_at: MISSING_AT + DAY + 1,
            same_key: false,
            replacement: true,
        },
        Case {
            name: "added in the marking scan before the mark",
            scans: &[MARKING, LATER],
            added_at: MISSING_AT - HOUR / 2,
            same_key: false,
            replacement: true,
        },
        Case {
            name: "an exact copy added 6 days before the mark",
            scans: &[MARKING],
            added_at: MISSING_AT - 6 * DAY,
            same_key: true,
            replacement: true,
        },
        Case {
            name: "an exact copy added 8 days before the mark",
            scans: &[MARKING],
            added_at: MISSING_AT - 8 * DAY,
            same_key: true,
            replacement: false,
        },
        Case {
            name: "a fingerprint match added the day before the mark",
            scans: &[MARKING],
            added_at: MISSING_AT - DAY,
            same_key: false,
            replacement: false,
        },
        Case {
            name: "with no scan row left, added after the mark",
            scans: &[],
            added_at: MISSING_AT,
            same_key: false,
            replacement: true,
        },
        Case {
            name: "with no scan row left, added in its scan before the mark",
            scans: &[],
            added_at: MISSING_AT - HOUR / 2,
            same_key: false,
            replacement: false,
        },
    ];
    for Case { name, scans, added_at, same_key, replacement } in cases {
        let (_temp, db) = fixture();
        db.write_blocking(move |tx| {
            for (id, &(created, started)) in (1..).zip(scans) {
                tx.execute(
                    "INSERT INTO scans (id, library_id, trigger, state, scopes, created_at, \
                     started_at, finished_at) VALUES (?1, 1, 'watch', 'completed', '[]', ?2, ?3, ?3)",
                    params![id, created, started],
                )?;
            }
            tx.execute("UPDATE tracks SET added_at = ?2 WHERE id = ?1", params![N, added_at])
        })
        .unwrap();
        set_key(&db, M, KEY);
        set_key(&db, N, if same_key { KEY } else { OTHER_KEY });
        as_user(&db, 1, |w| w.hide(M));
        let hidden_at: i64 = number(&db, "SELECT hidden_at FROM hidden_tracks WHERE track_id = 11");

        let asked = db.read_blocking(|conn| Ok(is_replacement(conn, 1, M, N))).unwrap();
        assert_eq!(asked.unwrap(), replacement, "{name}");
        let join = join(&db, M, N);

        assert_eq!(join.replacement, replacement, "{name}");
        let (expected, fate) = if replacement {
            (vec![N], Fate::Moved(hidden_at))
        } else {
            (vec![], Fate::Dropped(hidden_at))
        };
        assert_eq!(hidden(&db, 1), expected, "{name}");
        assert_eq!(join.users, [(1, mutate::Repointed { hide: Some(fate), ..Default::default() })]);
    }

    for flac_first in [true, false] {
        mp3_replaced_by_flac(flac_first);
    }
}

/// The store a scan of `lib` writes to, its database beside the library's root, holding the
/// library as library 1 and user 1, the owner.
fn store_for(lib: &LibraryConfig) -> SqliteStore {
    let dir = lib.roots[0].parent().unwrap().join("state");
    std::fs::create_dir_all(&dir).unwrap();
    let db = Arc::new(Database::open(&dir.join("jewelcase.db")).unwrap());
    let roots = lib.roots.clone();
    db.write_blocking(move |tx| {
        User::new(1, "owner").insert(tx)?;
        library(tx, 1, "Test", &roots[0])
    })
    .unwrap();
    SqliteStore::new(db).unwrap()
}

/// The ID of library 1's track whose path ends with `name`.
fn track_at(store: &SqliteStore, name: &str) -> TrackId {
    let found: Vec<TrackId> = store
        .inspect_tracks(1)
        .into_iter()
        .filter(|t| t.path.ends_with(name))
        .map(|t| t.id)
        .collect();
    assert_eq!(found.len(), 1, "{name}: {found:?}");
    found[0]
}

/// An MP3 in one folder, hidden by its user, is deleted and a FLAC of the same song added in
/// another, both found by one scan: the FLAC's folder walked first, or the MP3's. Either way the
/// FLAC is the MP3's replacement, and the hide moves onto it.
fn mp3_replaced_by_flac(flac_first: bool) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let (mp3_folder, flac_folder) = if flac_first { ("b", "a") } else { ("a", "b") };
    let wav = tmp.path().join("song.wav");
    testing::write_music_wav(&wav, 7, 4.0);
    let mp3 = root.join(mp3_folder).join("Song.mp3");
    std::fs::create_dir_all(mp3.parent().unwrap()).unwrap();
    testing::encode(&wav, &mp3, &["-c:a", "libmp3lame", "-b:a", "128k"]);
    let lib = testing::library(&root);
    let store = store_for(&lib);
    testing::scan_library(&store, &lib);
    let old = track_at(&store, "Song.mp3");
    as_user(store.db(), 1, move |w| w.hide(old));

    std::fs::remove_file(&mp3).unwrap();
    let flac = root.join(flac_folder).join("Song.flac");
    std::fs::create_dir_all(flac.parent().unwrap()).unwrap();
    testing::encode(&wav, &flac, &["-c:a", "flac"]);
    testing::scan_library(&store, &lib);
    let new = track_at(&store, "Song.flac");
    let case = if flac_first { "the FLAC walked first" } else { "the MP3 walked first" };
    assert!(state(store.db(), old).0.is_some(), "{case}: the MP3 is missing");

    let asked = store.db().read_blocking(move |conn| Ok(is_replacement(conn, 1, old, new)));
    assert!(asked.unwrap().unwrap(), "{case}");
    assert!(join(store.db(), old, new).replacement, "{case}");
    assert_eq!(hidden(store.db(), 1), [new], "{case}");
}

/// The marks plugins read are appended to, never rewritten: what each user had of the missing
/// track stays as it was recorded, and each like or hide the survivor gains is a new mark, as
/// the user's own would be. A user who liked both gains nothing, and nothing says the missing
/// track was unliked or unhidden. Devices still hear of each change, through the account feed.
#[test]
fn the_outbox_is_appended_not_rewritten() {
    let (_temp, db) = fixture();
    as_user(&db, 1, |w| w.like(M, None));
    as_user(&db, 2, |w| w.hide(M));
    as_user(&db, 3, |w| w.like(N, None));
    as_user(&db, 3, |w| w.like(M, None));
    const MARKS: &str =
        "SELECT seq, user_id, library_id, track_id, kind, created_at FROM mark_events ORDER BY seq";
    let before = rows(&db, MARKS);
    let heads = [1, 2, 3].map(|user| account_head(&db, user));
    let (liked_1, liked_3) = (liked_id(&db, 1), liked_id(&db, 3));
    let key_of = |liked, track| items(&db, liked).iter().find(|&&(_, t)| t == track).unwrap().0;
    let (moved, dropped) = (key_of(liked_1, M), key_of(liked_3, M));

    assert!(join(&db, M, N).replacement);

    let after = rows(&db, MARKS);
    assert_eq!(after[..before.len()], before[..], "the marks there were are as they were");
    let added: Vec<(i64, i64, i64, String)> = db
        .read_blocking(move |conn| {
            conn.prepare(
                "SELECT user_id, library_id, track_id, kind FROM mark_events \
                 ORDER BY seq LIMIT -1 OFFSET ?1",
            )?
            .query_map([before.len()], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
            .collect()
        })
        .unwrap();
    assert_eq!(added, [(1, 1, N, "liked".to_owned()), (2, 1, N, "hidden".to_owned())]);

    assert_eq!(items(&db, liked_1), [(moved, N)]);
    assert_eq!(
        account_feed(&db, 1, heads[0]),
        [fed("playlistItem", liked_1, moved, "upsert"), fed("playlist", liked_1, 0, "upsert")]
    );
    assert_eq!(
        account_feed(&db, 2, heads[1]),
        [fed("hiddenTrack", M, 0, "delete"), fed("hiddenTrack", N, 0, "upsert")]
    );
    assert_eq!(items(&db, liked_3).iter().map(|&(_, t)| t).collect::<Vec<_>>(), [N]);
    assert_eq!(
        account_feed(&db, 3, heads[2]),
        [fed("playlistItem", liked_3, dropped, "delete"), fed("playlist", liked_3, 0, "upsert")]
    );
}

/// Inserts play `id` of `user` in `library` of `track`, with a snapshot of its own.
fn play(
    conn: &Connection,
    id: &str,
    user: i64,
    library: i64,
    track: TrackId,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO plays (id, user_id, library_id, track_id, title, artists, artist_keys, \
         album, album_title_key, album_artists_key, genre_keys, release_date, duration_us, \
         started_at, listen_time_ms, ended, context, origin, updated_at) \
         VALUES (?1, ?2, ?3, ?4, 'Title ' || ?1, '[\"A\"]', '[\"a\"]', 'Album', 'album', 'a', \
                 '[]', '1999', 1000, 5, 10, 'finished', '{}', 'manual', 6)",
        params![id, user, library, track],
    )
    .map(drop)
}

/// Every play, ordered by user and ID, with its track ID last.
const PLAYS_SNAPSHOT: &str = "SELECT user_id, id, device_id, library_id, title, artists, \
     artist_keys, album, album_title_key, album_artists_key, genre_keys, release_date, \
     duration_us, started_at, listen_time_ms, ended, context, origin, reason, updated_at, \
     track_id FROM plays ORDER BY user_id, id";

/// Plays of the missing track count under the survivor, each user's, and keep the snapshot they
/// had; the survivor's own stay, and a play of another library naming the same ID is left alone.
#[test]
fn plays_follow() {
    let (_temp, db) = fixture();
    db.write_blocking(|tx| {
        play(tx, "a", 1, 1, M)?;
        play(tx, "b", 2, 1, M)?;
        play(tx, "c", 1, 1, N)?;
        play(tx, "d", 1, 2, M)?;
        play(tx, "e", 3, 1, OTHER)
    })
    .unwrap();
    let before = rows(&db, PLAYS_SNAPSHOT);

    assert_eq!(join(&db, M, N).plays, 2);

    let after = rows(&db, PLAYS_SNAPSHOT);
    let expected: Vec<Vec<Value>> = before
        .into_iter()
        .map(|mut row| {
            let in_library_1 = row[3] == Value::Integer(1);
            if in_library_1 && row.last() == Some(&Value::Integer(M)) {
                *row.last_mut().unwrap() = Value::Integer(N);
            }
            row
        })
        .collect();
    assert_eq!(after, expected);
    assert_eq!(number(&db, "SELECT count(*) FROM plays WHERE library_id = 1 AND track_id = 12"), 3);
}

/// The steps of the plan for re-pointing the plays.
fn plays_plan(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    conn.prepare(&format!("EXPLAIN QUERY PLAN {PLAYS}"))?
        .query_map(params![1, M, N], |row| row.get(3))?
        .collect()
}

/// Re-pointing the plays seeks `plays_by_track` on both columns, before statistics are gathered
/// and after, with thousands of plays of other tracks: no play of another track is read.
#[test]
fn plays_follow_by_index() {
    let (_temp, db) = fixture();
    let before = db.read_blocking(plays_plan).unwrap();
    let after = db
        .write_blocking(|tx| {
            for (n, (user, track)) in
                [(1, N), (2, OTHER), (3, M)].into_iter().cycle().take(2_000).enumerate()
            {
                play(tx, &n.to_string(), user, 1, track)?;
            }
            tx.execute_batch("ANALYZE")?;
            plays_plan(tx)
        })
        .unwrap();
    for steps in [before, after] {
        assert_eq!(
            steps,
            ["SEARCH plays USING INDEX plays_by_track (library_id=? AND track_id=?)"]
        );
    }
}

/// The absorbed track keeps its row, still missing, with its identifier rows and its
/// fingerprint, and names its survivor. The survivor takes the earlier of the two times added,
/// and keeps its own when it is the earlier. The library is due a new duplicate report.
#[test]
fn the_absorbed_track_stays_and_names_its_survivor() {
    for survivor_older in [false, true] {
        let (_temp, db) = fixture();
        if survivor_older {
            run(&db, "UPDATE tracks SET added_at = 5 WHERE id = 12");
        }
        run(
            &db,
            "INSERT INTO identifiers (library_id, entity_kind, entity_id, scheme, value, source) \
             VALUES (1, 'track', 11, 'isrc', 'GBAYE0601690', ''); \
             INSERT INTO track_fingerprints (library_id, track_id, analyzer_version, fingerprint) \
             VALUES (1, 11, 3, x'01020304');",
        );
        // Its row but for the two columns a join sets, which come last, its identifiers and its
        // fingerprint.
        let identity = |db: &Database| {
            let mut row = rows(db, "SELECT * FROM tracks WHERE id = 11").remove(0);
            row.truncate(row.len() - 2);
            (
                row,
                rows(db, "SELECT * FROM identifiers WHERE entity_id = 11"),
                rows(db, "SELECT * FROM track_fingerprints WHERE track_id = 11"),
            )
        };
        let kept = identity(&db);
        let stamp = number(&db, "SELECT identity_changed_at FROM libraries WHERE id = 1");
        let n_added = state(&db, N).3;

        join(&db, M, N);

        let case = if survivor_older { "the survivor older" } else { "the survivor newer" };
        assert_eq!(state(&db, M), (Some(MISSING_AT), Some(N), false, M_ADDED), "{case}");
        assert_eq!(identity(&db), kept, "{case}");
        assert_eq!(state(&db, N), (None, None, false, n_added.min(M_ADDED)), "{case}");
        let restamped = number(&db, "SELECT identity_changed_at FROM libraries WHERE id = 1");
        assert!(restamped > stamp, "{case}");
    }
}

/// Both tracks are updates in the library feed, and nothing else is: nothing is removed.
#[test]
fn the_feed_says_what_happened() {
    let (_temp, db) = fixture();
    as_user(&db, 1, |w| w.create_playlist(501, "Road", None, vec![M]));
    let head = db.read_blocking(|conn| feed::head(conn, Feed::Library(1))).unwrap();

    join(&db, M, N);

    let fed: Vec<(String, i64, String)> = db
        .read_blocking(move |conn| {
            conn.prepare(
                "SELECT entity_type, entity_id, op FROM library_changes \
                 WHERE library_id = 1 AND position > ?1 ORDER BY position",
            )?
            .query_map([head], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect()
        })
        .unwrap();
    let upsert = |id| ("track".to_owned(), id, "upsert".to_owned());
    assert_eq!(fed, [upsert(M), upsert(N)]);
    assert_eq!(number(&db, "SELECT count(*) FROM library_changes WHERE op = 'delete'"), 0);
}

/// A join of two tracks holding one audio key says it was exact; one of a fingerprint match,
/// each holding a key of its own, does not.
#[test]
fn an_exact_join_says_so() {
    for (key, exact) in [(KEY, true), (OTHER_KEY, false)] {
        let (_temp, db) = fixture();
        set_key(&db, M, KEY);
        set_key(&db, N, key);

        assert_eq!(join(&db, M, N).exact, exact);
        assert_eq!(state(&db, M).2, exact);
    }
}

/// Writes a sine of `hz` at `path`, its folders made.
fn sine(path: &Path, hz: f32) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    testing::write_sine_wav(path, hz, 0.2, 0.5);
}

/// A library at `root` scanned with `files`, each a sine of its frequency at its path.
fn scanned(root: &Path, files: &[(&str, f32)]) -> (LibraryConfig, SqliteStore) {
    for &(path, hz) in files {
        sine(&root.join(path), hz);
    }
    let lib = testing::library(root);
    let store = store_for(&lib);
    testing::scan_library(&store, &lib);
    (lib, store)
}

/// A track whose file returns is present again as itself and names no survivor: by its own path,
/// after an exact join, and by a move, after a fingerprint join.
#[test]
fn a_returned_track_is_no_longer_replaced() {
    for by_its_path in [true, false] {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("lib");
        // A copy of the absorbed track's audio, at the survivor's path when the join is exact.
        let survivor_hz = if by_its_path { 440.0 } else { 660.0 };
        let (lib, store) =
            scanned(&root, &[("Old/Song.wav", 440.0), ("New/Copy.wav", survivor_hz)]);
        let (m, n) = (track_at(&store, "Old/Song.wav"), track_at(&store, "New/Copy.wav"));
        let backup: PathBuf = tmp.path().join("backup.wav");
        std::fs::rename(root.join("Old/Song.wav"), &backup).unwrap();
        testing::scan_library(&store, &lib);
        assert_eq!(join(store.db(), m, n).exact, by_its_path);

        let back = root.join(if by_its_path { "Old/Song.wav" } else { "Moved/Song.wav" });
        std::fs::create_dir_all(back.parent().unwrap()).unwrap();
        std::fs::copy(&backup, &back).unwrap();
        testing::scan_library(&store, &lib);

        let case = if by_its_path { "by its own path" } else { "by a move" };
        let (missing, replaced_by, exact, _) = state(store.db(), m);
        assert_eq!((missing, replaced_by, exact), (None, None, false), "{case}");
        assert_eq!(track_at(&store, if by_its_path { "Old/Song.wav" } else { "Song.wav" }), m);
        assert_eq!(state(store.db(), n).0, None, "{case}: the survivor stays");
    }
}

/// After an exact join, the survivor's file moved, to a name the absorbed track's file had, is
/// the survivor moved: the absorbed track, which holds the same audio and would win the tie on
/// the name, is not a candidate, and stays missing where it was, naming the survivor.
#[test]
fn a_moved_survivor_is_not_taken_for_the_track_it_absorbed() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let (lib, store) = scanned(&root, &[("Old/Song.wav", 440.0), ("New/Copy.wav", 440.0)]);
    let (m, n) = (track_at(&store, "Old/Song.wav"), track_at(&store, "New/Copy.wav"));
    std::fs::remove_file(root.join("Old/Song.wav")).unwrap();
    testing::scan_library(&store, &lib);
    assert!(join(store.db(), m, n).exact);
    let absorbed = rows(store.db(), "SELECT * FROM tracks WHERE replaced_by IS NOT NULL");

    std::fs::create_dir_all(root.join("Moved")).unwrap();
    std::fs::rename(root.join("New/Copy.wav"), root.join("Moved/Song.wav")).unwrap();
    testing::scan_library(&store, &lib);

    assert_eq!(track_at(&store, "Moved/Song.wav"), n);
    assert_eq!(state(store.db(), n).0, None);
    assert_eq!(rows(store.db(), "SELECT * FROM tracks WHERE replaced_by IS NOT NULL"), absorbed);
    assert_eq!(state(store.db(), m).1, Some(n));
}

/// How many tracks the delete's library holds: enough that a delete reading the table would take
/// tens of thousands of steps.
const DELETE_TRACKS: i64 = 5_000;

/// Runs `f` on the writer's connection itself, outside a transaction, which setting a progress
/// handler needs.
fn on_writer(
    db: &Database,
    f: impl FnOnce(&mut Connection) -> rusqlite::Result<()> + Send + 'static,
) {
    queue(&db.writer, f).unwrap().blocking_recv().unwrap().unwrap();
}

/// Deleting a track, as the purge does, finds the tracks naming it as their survivor through
/// `tracks_replaced_by` and clears them, so its cost does not grow with the library: counted in
/// virtual-machine steps, as the batch-cost tests count them, its transaction's included, it
/// stays under 2,000 in a library of 5,000 tracks, where reading the table takes some 36,000.
#[test]
fn a_delete_does_not_scan_for_replacements() {
    const MOST_STEPS: u64 = 2_000;
    let (_temp, db) = fixture();
    db.write_blocking(|tx| {
        for id in 1_000..1_000 + DELETE_TRACKS {
            Track::new(id, 1, 101).insert(tx)?;
        }
        tx.execute_batch("ANALYZE")
    })
    .unwrap();
    join(&db, M, N);
    // Once first, so the count leaves out preparing the statement.
    db.write_blocking(|tx| tx.execute("DELETE FROM tracks WHERE id = 1000", []).map(drop)).unwrap();

    let steps = Arc::new(AtomicU64::new(0));
    let counter = steps.clone();
    let count = move || {
        counter.fetch_add(1, Ordering::Relaxed);
        false
    };
    on_writer(&db, move |conn| conn.progress_handler(1, Some(count)));
    db.write_blocking(|tx| tx.execute("DELETE FROM tracks WHERE id = ?1", [N]).map(drop)).unwrap();
    on_writer(&db, |conn| conn.progress_handler(0, None::<fn() -> bool>));

    let steps = steps.load(Ordering::Relaxed);
    assert!(steps < MOST_STEPS, "{steps} steps");
    assert_eq!(state(&db, M).1, None, "a survivor deleted leaves none named");
}

/// Every row of the tables an absorb could write, by table.
fn everything(db: &Database) -> Vec<Vec<Vec<Value>>> {
    db.read_blocking(|conn| {
        [
            "SELECT * FROM tracks ORDER BY id",
            "SELECT * FROM playlists ORDER BY id",
            "SELECT * FROM playlist_items ORDER BY playlist_id, key",
            "SELECT * FROM hidden_tracks ORDER BY user_id, track_id",
            "SELECT * FROM plays ORDER BY user_id, id",
            "SELECT * FROM mark_events ORDER BY seq",
            "SELECT * FROM account_changes ORDER BY user_id, position",
            "SELECT * FROM library_changes ORDER BY library_id, position",
            "SELECT * FROM libraries ORDER BY id",
        ]
        .into_iter()
        .map(|sql| select(conn, sql))
        .collect()
    })
    .unwrap()
}

/// An absorb across libraries, into a missing track, of a present track, or naming a track no
/// library has, is refused, and changes nothing.
#[test]
fn absorb_is_refused_outside_its_rules() {
    let (_temp, db) = fixture();
    as_user(&db, 1, |w| w.create_playlist(501, "Road", None, vec![M, GONE, N, OTHER]));
    as_user(&db, 1, |w| w.hide(M));
    db.write_blocking(|tx| play(tx, "a", 1, 1, M)).unwrap();
    let before = everything(&db);

    for (library, missing, present, why) in [
        (1, M, ELSEWHERE, "into another library's track"),
        (2, M, ELSEWHERE, "of another library's track"),
        (1, M, GONE, "into a missing track"),
        (1, OTHER, N, "of a present track"),
        (1, 999, N, "of an unknown track"),
        (1, M, 999, "into an unknown track"),
        (1, M, M, "into itself"),
    ] {
        assert_eq!(absorb(&db, library, missing, present).unwrap(), Absorbed::Refused, "{why}");
        assert_eq!(everything(&db), before, "{why}");
    }
}
