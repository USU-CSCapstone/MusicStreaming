//! A present track absorbing a missing one (`design/identity.md` §2, Absorb): what users attached
//! to the missing track follows, as their own edits would move it, and the missing track's row
//! stays, naming its survivor. The join writes down what it moved, and an undo puts it back.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use jewelcase_catalog::mutate::{self, Fate, Place, Writer};
use jewelcase_scanner::testing::{self, InspectStore};
use jewelcase_scanner::{LibraryConfig, TrackId};
use rusqlite::types::Value;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::json;

use crate::db::absorb::{
    Absorbed, Join, MOVE_PLAY, Moved, PENDING, PLAYS_CHUNK, PLAYS_OF, Restore, Undone, absorb,
    absorb_in, is_replacement, move_plays, undo, undo_in,
};
use crate::db::effects::record;
use crate::db::feed::{self, Feed};
use crate::db::store::SqliteStore;
use crate::db::testing::{Album, Track, User, access, library, open, scale};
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
/// holding `ELSEWHERE`. Users 1 (the owner), 2, 3 and 4 reach library 1, each with a Liked Songs.
/// No track has an audio key, and no scan has run.
fn fixture() -> (tempfile::TempDir, Arc<Database>) {
    let (temp, db) = open();
    db.write_blocking(|tx| {
        User::new(1, "owner").insert(tx)?;
        for user in 2..=4 {
            User::new(user, "user").insert(tx)?;
        }
        library(tx, 1, "Music", "/music")?;
        library(tx, 2, "Other", "/other")?;
        for user in 2..=4 {
            access(tx, user, 1)?;
        }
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

/// The steps of the plan of `sql` with `params`.
fn plan(conn: &Connection, sql: &str, params: &[&dyn rusqlite::ToSql]) -> Vec<String> {
    conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .unwrap()
        .query_map(params, |row| row.get(3))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

/// The steps of the plans for reading a chunk of a track's plays and for moving one play.
fn plays_plan(conn: &Connection) -> rusqlite::Result<[Vec<String>; 2]> {
    Ok([plan(conn, PLAYS_OF, params![1, M, 500]), plan(conn, MOVE_PLAY, params![1, "a", 1, N, M])])
}

/// A chunk of a track's plays is read by seeking `plays_by_track` on both columns, and each play
/// is moved by its key, before statistics are gathered and after, with thousands of plays of
/// other tracks: no play of another track is read.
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
    for [read, moved] in [before, after] {
        assert_eq!(read, ["SEARCH plays USING INDEX plays_by_track (library_id=? AND track_id=?)"]);
        assert_eq!(
            moved,
            ["SEARCH plays USING INDEX sqlite_autoindex_plays_1 (user_id=? AND id=?)"]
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

/// Every row of the tables an absorb or an undo could write, by table.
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
            "SELECT * FROM absorbed_moves ORDER BY track_id, kind, a, b",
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

/// Undoes the join of `absorbed` in library 1, from `survivor`, which must not be refused.
fn undone(db: &Database, absorbed: TrackId, survivor: TrackId) -> Restore {
    match undo(db, 1, absorbed, survivor).unwrap() {
        Undone::Restored(restore) => restore,
        Undone::Refused => panic!("the undo of {absorbed} from {survivor} was refused"),
    }
}

/// One row of a record: its kind, `a`, `b` and time.
type Move = (String, i64, Value, Option<i64>);

/// The record of track `id`, in key order.
fn moves(db: &Database, id: TrackId) -> Vec<Move> {
    db.read_blocking(move |conn| {
        conn.prepare(
            "SELECT kind, a, b, at FROM absorbed_moves WHERE track_id = ?1 ORDER BY kind, a, b",
        )?
        .query_map([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
        .collect()
    })
    .unwrap()
}

/// A row of a record, as [`moves`] lists it.
fn moved(kind: &str, a: i64, b: impl Into<Value>, at: Option<i64>) -> Move {
    (kind.to_owned(), a, b.into(), at)
}

/// `rows` in one order, whatever order they came in.
fn sorted(mut rows: Vec<Move>) -> Vec<Move> {
    rows.sort_by_key(|row| format!("{row:?}"));
    rows
}

/// Applies the write `name` with `args` for `user` in library 1, as a device's write is applied
/// on the server, recorded as the server records it.
fn apply(db: &Database, user: i64, name: &'static str, args: serde_json::Value) {
    db.write_blocking(move |tx| {
        let mut effects = |effect| record(tx, user, 1, effect);
        let done = mutate::apply_in(tx, user, 1, name, &args.to_string(), now_ms(), &mut effects);
        Ok(done.map(drop).map_err(|error| error.to_string()))
    })
    .unwrap()
    .unwrap();
}

/// `(key, added_at)` of the item of playlist `id` holding `track`, which must be one.
fn item_of(db: &Database, id: i64, track: TrackId) -> (i64, i64) {
    db.read_blocking(move |conn| {
        conn.query_row(
            "SELECT key, added_at FROM playlist_items WHERE playlist_id = ?1 AND track_id = ?2",
            [id, track],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
    })
    .unwrap()
}

/// When `user` hid `track` in library 1, if they did.
fn hidden_at(db: &Database, user: i64, track: TrackId) -> Option<i64> {
    db.read_blocking(move |conn| {
        conn.query_row(
            "SELECT hidden_at FROM hidden_tracks WHERE user_id = ?1 AND library_id = 1 \
             AND track_id = ?2",
            [user, track],
            |r| r.get(0),
        )
        .optional()
    })
    .unwrap()
}

/// Playlist `id`'s `(track_count, duration_us, image_key, version)`.
fn totals(db: &Database, id: i64) -> (i64, i64, Option<String>, i64) {
    db.read_blocking(move |conn| {
        conn.query_row(
            "SELECT track_count, duration_us, image_key, version FROM playlists WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
    })
    .unwrap()
}

/// What each user has of `M` before a join: user 1 two items of a playlist and a like, which
/// move; user 2 a hide, which moves onto the replacement; user 3 a like, dropped since they like
/// `N`; user 4 a hide, dropped since they hid `N`. Plays of user 1 and user 2.
fn attach_everything(db: &Database) {
    as_user(db, 1, |w| w.create_playlist(501, "Road", None, vec![M, OTHER, M]));
    as_user(db, 1, |w| w.like(M, None));
    as_user(db, 2, |w| w.hide(M));
    as_user(db, 3, |w| w.like(N, None));
    as_user(db, 3, |w| w.like(M, None));
    as_user(db, 4, |w| w.hide(N));
    as_user(db, 4, |w| w.hide(M));
    db.write_blocking(|tx| {
        play(tx, "a", 1, 1, M)?;
        play(tx, "b", 2, 1, M)?;
        play(tx, "c", 1, 1, N)
    })
    .unwrap();
}

/// The join writes down each item it re-pointed, a like it moved among them, each like it
/// dropped, each hide it moved or dropped, each play it re-pointed, and the survivor's own time
/// added, each with the time it carried, under the absorbed track; the survivor has no record.
#[test]
fn a_join_records_what_it_moved() {
    let (_temp, db) = fixture();
    attach_everything(&db);
    let (liked_1, liked_3) = (liked_id(&db, 1), liked_id(&db, 3));
    let road = items(&db, 501);
    let added = |key| {
        db.read_blocking(move |conn| {
            conn.query_row(
                "SELECT added_at FROM playlist_items WHERE playlist_id = 501 AND key = ?1",
                [key],
                |r| r.get(0),
            )
        })
        .unwrap()
    };
    let ((first, last), (first_at, last_at)) =
        ((road[0].0, road[2].0), (added(road[0].0), added(road[2].0)));
    let (like_key, like_at) = item_of(&db, liked_1, M);
    let (dropped_key, dropped_at) = item_of(&db, liked_3, M);
    let (hide_2, hide_4) = (hidden_at(&db, 2, M).unwrap(), hidden_at(&db, 4, M).unwrap());
    let n_added = state(&db, N).3;

    join(&db, M, N);

    let expected = vec![
        moved("added_at", 0, 0, Some(n_added)),
        moved("hide_dropped", 4, 0, Some(hide_4)),
        moved("hide_moved", 2, 0, Some(hide_2)),
        moved("item", 501, first, Some(first_at)),
        moved("item", 501, last, Some(last_at)),
        moved("item", liked_1, like_key, Some(like_at)),
        moved("like_dropped", liked_3, dropped_key, Some(dropped_at)),
        moved("play", 1, "a".to_owned(), None),
        moved("play", 2, "b".to_owned(), None),
    ];
    assert_eq!(sorted(moves(&db, M)), sorted(expected));
    assert_eq!(moves(&db, N), []);
}

/// Absorbing a track again replaces what its first join wrote down: here, a place it was given
/// since, and the second survivor's time.
#[test]
fn a_second_join_forgets_the_first() {
    let (_temp, db) = fixture();
    attach_everything(&db);
    join(&db, M, N);
    as_user(&db, 2, |w| w.create_playlist(502, "Later", None, vec![M]));
    let (key, at) = item_of(&db, 502, M);
    let other_added = state(&db, OTHER).3;

    join(&db, M, OTHER);

    assert_eq!(
        moves(&db, M),
        [moved("added_at", 0, 0, Some(other_added)), moved("item", 502, key, Some(at))]
    );
}

/// Deleting the absorbed track's row, as the purge does, deletes its record.
#[test]
fn the_record_goes_with_its_track() {
    let (_temp, db) = fixture();
    attach_everything(&db);
    join(&db, M, N);
    assert!(!moves(&db, M).is_empty());

    run(&db, "DELETE FROM tracks WHERE id = 11");

    assert_eq!(number(&db, "SELECT count(*) FROM absorbed_moves"), 0);
}

/// A track whose file returned, absorbing its old survivor once that goes missing, keeps no
/// record of the earlier join: what it wrote down is back with it.
#[test]
fn a_join_back_forgets_the_earlier_join() {
    let (_temp, db) = fixture();
    attach_everything(&db);
    join(&db, M, N);
    run(
        &db,
        "UPDATE tracks SET missing_since = NULL WHERE id = 11; \
         UPDATE tracks SET missing_since = 200 WHERE id = 12;",
    );
    assert_eq!(state(&db, M).1, None, "the returned track names no survivor");

    join(&db, N, M);

    assert_eq!(moves(&db, M), []);
    assert!(moves(&db, N).iter().any(|(kind, ..)| kind == "item"), "{:?}", moves(&db, N));
}

/// Gives track `M` album 102, whose art is image 40, and a duration of 2 s, and `N` one of 3 s,
/// so a playlist's artwork and duration follow which of them it holds.
fn art_and_durations(db: &Database) {
    db.write_blocking(|tx| {
        Album::new(102, 1).insert(tx)?;
        crate::db::testing::Image::new(40, 1, "cover.png").insert(tx)?;
        tx.execute_batch(
            "UPDATE albums SET image_id = 40 WHERE id = 102; \
             UPDATE tracks SET album_id = 102, duration_us = 2000000 WHERE id = 11; \
             UPDATE tracks SET duration_us = 3000000 WHERE id = 12;",
        )
    })
    .unwrap();
}

/// The items a join re-pointed hold the absorbed track again, in place, in every user's
/// playlists, each with its count, duration, artwork and a version moved on, and their rows in
/// each user's account feed; a playlist of the survivor's own is left alone. The survivor has its
/// own time added back, and the absorbed track names no survivor.
#[test]
fn places_go_back() {
    let (_temp, db) = fixture();
    art_and_durations(&db);
    as_user(&db, 1, |w| w.create_playlist(501, "Road", None, vec![M, OTHER, M]));
    as_user(&db, 1, |w| w.create_playlist(503, "Own", None, vec![N]));
    as_user(&db, 2, |w| w.create_playlist(502, "Theirs", None, vec![M]));
    let before = [501, 502, 503].map(|id| (items(&db, id), totals(&db, id)));
    let (n_before, m_before) = (state(&db, N), state(&db, M));

    join(&db, M, N);
    assert_ne!(totals(&db, 501).2, before[0].1.2, "the join changed the artwork");
    assert_eq!(state(&db, N).3, M_ADDED, "the survivor took the earlier time");
    let heads = [1, 2].map(|user| account_head(&db, user));

    let restore = undone(&db, M, N);

    for (id, (items_before, (count, duration, image, version))) in
        [501, 502].into_iter().zip(&before)
    {
        assert_eq!(&items(&db, id), items_before, "{id}");
        assert_eq!(totals(&db, id), (*count, *duration, image.clone(), version + 2), "{id}");
    }
    assert_eq!((items(&db, 503), totals(&db, 503)), before[2]);
    assert_eq!(state(&db, N), n_before);
    assert_eq!(state(&db, M), m_before);
    assert_eq!(moves(&db, M), []);

    let road = &before[0].0;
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
        [fed("playlistItem", 502, before[1].0[0].0, "upsert"), fed("playlist", 502, 0, "upsert")]
    );
    let went_back: Vec<(i64, Vec<(i64, i64)>)> = restore
        .users
        .iter()
        .map(|(user, back)| (*user, back.items.items.iter().map(|p| (p.playlist, p.key)).collect()))
        .collect();
    assert_eq!(
        went_back,
        [(1, vec![(501, first), (501, last)]), (2, vec![(502, before[1].0[0].0)])]
    );
    assert_eq!(restore.plays, 0);
}

/// What users changed since the join stays: an item removed is not made again, and an item of
/// the survivor added since stays with it.
#[test]
fn what_changed_since_is_left() {
    let (_temp, db) = fixture();
    as_user(&db, 1, |w| w.create_playlist(501, "Road", None, vec![M, OTHER, M]));
    let road = items(&db, 501);
    join(&db, M, N);
    let remove = json!({ "playlistId": "501", "baseVersion": version(&db, 501),
                         "ops": [{ "op": "remove", "positions": [0] }] });
    apply(&db, 1, "editPlaylist", remove);
    apply(&db, 1, "appendToPlaylist", json!({ "playlistId": "501", "items": [N.to_string()] }));
    let added = items(&db, 501)[2];
    assert_eq!(added.1, N);

    let restore = undone(&db, M, N);

    assert_eq!(items(&db, 501), [road[1], road[2], added]);
    assert_eq!(totals(&db, 501).0, 3);
    let back: Vec<_> = restore.users[0].1.items.items.iter().map(|p| (p.playlist, p.key)).collect();
    assert_eq!((restore.users.len(), restore.users[0].0, back), (1, 1, vec![(501, road[2].0)]));
}

/// A like the join moved goes back. One it dropped is given back with its time at its place, or
/// just after a like that took its key since; and a like the user gave the survivor themselves
/// stays.
#[test]
fn likes_go_back() {
    let (_temp, db) = fixture();
    as_user(&db, 1, |w| w.like(M, None));
    // User 3 likes N, and then M, which takes the key before N's.
    as_user(&db, 3, |w| w.like(N, None));
    as_user(&db, 3, |w| w.like(M, None));
    // User 4 likes M and then N, so M's key is after N's.
    as_user(&db, 4, |w| w.like(M, None));
    as_user(&db, 4, |w| w.like(N, None));
    let liked = [1, 3, 4].map(|user| liked_id(&db, user));
    let before = liked.map(|id| (items(&db, id), totals(&db, id)));
    let dropped = [item_of(&db, liked[1], M), item_of(&db, liked[2], M)];
    join(&db, M, N);
    assert_eq!(items(&db, liked[1]).len(), 1, "user 3's like of M was dropped");
    // User 3 likes OTHER, which takes the key M's like had.
    as_user(&db, 3, |w| w.like(OTHER, None));
    let other = item_of(&db, liked[1], OTHER);
    assert_eq!(other.0, dropped[0].0);

    let restore = undone(&db, M, N);

    assert_eq!(items(&db, liked[0]), before[0].0, "the moved like is back");
    let (count, duration, image, version) = before[0].1.clone();
    assert_eq!(totals(&db, liked[0]), (count, duration, image, version + 2));
    let (n_key, _) = item_of(&db, liked[1], N);
    let after_other = other.0 + (n_key - other.0) / 2;
    assert_eq!(items(&db, liked[1]), [(other.0, OTHER), (after_other, M), (n_key, N)]);
    assert_eq!(item_of(&db, liked[1], M), (after_other, dropped[0].1));
    assert_eq!(totals(&db, liked[1]).0, 3);
    assert_eq!(items(&db, liked[2]), before[2].0, "given back at its place");
    assert_eq!(item_of(&db, liked[2], M), dropped[1]);
    assert_eq!(totals(&db, liked[2]).0, 2);

    let likes: Vec<(i64, Vec<Place>)> =
        restore.users.into_iter().map(|(user, back)| (user, back.likes)).collect();
    let place = |playlist, (key, added_at)| Place { playlist, key, added_at };
    assert_eq!(
        likes,
        [
            (1, vec![]),
            (3, vec![place(liked[1], (after_other, dropped[0].1))]),
            (4, vec![place(liked[2], dropped[1])]),
        ]
    );
}

/// A hide the join moved goes back, leaving the survivor, while the survivor's hide carries the
/// time it was given; one the user gave the survivor again since stays, and the absorbed track
/// is not hidden. A hide the join dropped is given back with its time, and the survivor's own
/// hide stays.
#[test]
fn hides_go_back() {
    let (_temp, db) = fixture();
    as_user(&db, 2, |w| w.hide(M));
    as_user(&db, 3, |w| w.hide(M));
    as_user(&db, 4, |w| w.hide(N));
    as_user(&db, 4, |w| w.hide(M));
    let at = [2, 3, 4].map(|user| hidden_at(&db, user, M).unwrap());
    let own = hidden_at(&db, 4, N).unwrap();
    assert!(join(&db, M, N).replacement);
    // User 3 hid N again, later.
    as_user(&db, 3, |w| w.unhide(N).map_err(mutate::Error::from));
    as_user(&db, 3, |w| w.hide(N));
    run(&db, "UPDATE hidden_tracks SET hidden_at = hidden_at + 1 WHERE user_id = 3");
    let again = hidden_at(&db, 3, N).unwrap();

    let restore = undone(&db, M, N);

    assert_eq!((hidden_at(&db, 2, M), hidden_at(&db, 2, N)), (Some(at[0]), None));
    assert_eq!((hidden_at(&db, 3, M), hidden_at(&db, 3, N)), (None, Some(again)));
    assert_eq!((hidden_at(&db, 4, M), hidden_at(&db, 4, N)), (Some(at[2]), Some(own)));
    let hides: Vec<(i64, Option<i64>, bool)> =
        restore.users.iter().map(|(user, back)| (*user, back.hide, back.unhid)).collect();
    assert_eq!(hides, [(2, Some(at[0]), true), (3, None, false), (4, Some(at[2]), false)]);
}

/// The plays the join re-pointed count under the absorbed track again, their snapshots as they
/// were; a play of the survivor's own, one made since and one of another library stay.
#[test]
fn plays_go_back() {
    let (_temp, db) = fixture();
    db.write_blocking(|tx| {
        play(tx, "a", 1, 1, M)?;
        play(tx, "b", 2, 1, M)?;
        play(tx, "c", 1, 1, N)?;
        play(tx, "d", 1, 2, M)
    })
    .unwrap();
    join(&db, M, N);
    db.write_blocking(|tx| play(tx, "e", 1, 1, N)).unwrap();
    let joined = rows(&db, PLAYS_SNAPSHOT);

    assert_eq!(undone(&db, M, N).plays, 2);

    let expected: Vec<Vec<Value>> = joined
        .into_iter()
        .map(|mut row| {
            if [Value::Text("a".into()), Value::Text("b".into())].contains(&row[1]) {
                *row.last_mut().unwrap() = Value::Integer(M);
            }
            row
        })
        .collect();
    assert_eq!(rows(&db, PLAYS_SNAPSHOT), expected);
    assert_eq!(number(&db, "SELECT count(*) FROM plays WHERE library_id = 1 AND track_id = 12"), 2);
}

/// The marks plugins read are appended to, never rewritten. Every like or hide an undo changes
/// is a new mark, as the user's own would be: what the survivor loses withdraws the mark the join
/// wrote for it, which a plugin would otherwise keep, and what the absorbed track has back is
/// marked after it, so a plugin that keeps one state for the two tracks' recording ends where the
/// user is. A like given back that the join dropped is marked too, though the join wrote no
/// unlike, as the user's own like would be.
#[test]
fn an_undo_appends_to_the_outbox() {
    let (_temp, db) = fixture();
    as_user(&db, 1, |w| w.like(M, None));
    as_user(&db, 2, |w| w.hide(M));
    as_user(&db, 3, |w| w.like(N, None));
    as_user(&db, 3, |w| w.like(M, None));
    join(&db, M, N);
    const MARKS: &str =
        "SELECT seq, user_id, library_id, track_id, kind, created_at FROM mark_events ORDER BY seq";
    let before = rows(&db, MARKS);
    let heads = [1, 2].map(|user| account_head(&db, user));
    let liked_1 = liked_id(&db, 1);
    let key = items(&db, liked_1)[0].0;

    undone(&db, M, N);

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
    let mark = |user, track, kind: &str| (user, 1, track, kind.to_owned());
    assert_eq!(
        added,
        [
            mark(1, N, "unliked"),
            mark(1, M, "liked"),
            mark(2, N, "unhidden"),
            mark(2, M, "hidden"),
            mark(3, M, "liked"),
        ]
    );
    assert_eq!(
        account_feed(&db, 1, heads[0]),
        [fed("playlistItem", liked_1, key, "upsert"), fed("playlist", liked_1, 0, "upsert")]
    );
    assert_eq!(
        account_feed(&db, 2, heads[1]),
        [fed("hiddenTrack", N, 0, "delete"), fed("hiddenTrack", M, 0, "upsert")]
    );
}

/// After the absorbed track's file returned, and so it is present and names no survivor, its
/// join can still be undone: its places come back to it from the survivor.
#[test]
fn undo_after_the_file_returned() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    let (lib, store) = scanned(&root, &[("Old/Song.wav", 440.0), ("New/Copy.wav", 660.0)]);
    let (m, n) = (track_at(&store, "Old/Song.wav"), track_at(&store, "New/Copy.wav"));
    let db = store.db();
    as_user(db, 1, move |w| w.create_playlist(501, "Road", None, vec![m, n]));
    as_user(db, 1, move |w| w.like(m, None));
    let road = items(db, 501);
    let backup = tmp.path().join("backup.wav");
    std::fs::rename(root.join("Old/Song.wav"), &backup).unwrap();
    testing::scan_library(&store, &lib);
    join(db, m, n);
    std::fs::rename(&backup, root.join("Old/Song.wav")).unwrap();
    testing::scan_library(&store, &lib);
    let (missing, replaced_by, ..) = state(db, m);
    assert_eq!((missing, replaced_by), (None, None), "the file returned");

    let restore = undone(db, m, n);

    assert_eq!(items(db, 501), road);
    assert_eq!(items(db, liked_id(db, 1)).iter().map(|&(_, t)| t).collect::<Vec<_>>(), [m]);
    assert_eq!(restore.users.len(), 1);
    assert_eq!(state(db, m).0, None, "it stays present");
}

/// A user whose account was deleted since the join is passed over: their hide is not given back,
/// and the undo puts back what the others had.
#[test]
fn an_undo_passes_over_a_deleted_account() {
    let (_temp, db) = fixture();
    attach_everything(&db);
    let at = hidden_at(&db, 2, M).unwrap();
    join(&db, M, N);
    assert!(moves(&db, M).iter().any(|(kind, a, ..)| kind == "hide_dropped" && *a == 4));
    db.write_blocking(|tx| crate::db::testing::mark_deleting(tx, 4)).unwrap();
    tokio::runtime::Runtime::new().unwrap().block_on(crate::db::retention::accounts::empty(&db, 4));
    assert_eq!(number(&db, "SELECT count(*) FROM users WHERE id = 4"), 0);

    let restore = undone(&db, M, N);

    assert_eq!(hidden_at(&db, 2, M), Some(at));
    assert_eq!(items(&db, 501).iter().filter(|&&(_, t)| t == M).count(), 2);
    assert_eq!(number(&db, "SELECT count(*) FROM hidden_tracks WHERE user_id = 4"), 0);
    let users: Vec<i64> = restore.users.iter().map(|(user, _)| *user).collect();
    assert_eq!(users, [1, 2, 3]);
}

/// An undo of a track whose record is gone after an undo, of a track with no record, in another
/// library, from a track of another library, from itself or naming a track no library has, is
/// refused, and changes nothing.
#[test]
fn undo_is_refused_outside_its_rules() {
    let (_temp, db) = fixture();
    attach_everything(&db);
    join(&db, M, N);
    let before = everything(&db);

    let refusals = [
        (2, M, N, "in another library"),
        (1, M, ELSEWHERE, "from another library's track"),
        (1, OTHER, N, "of a track with no record"),
        (1, 999, N, "of an unknown track"),
        (1, M, 999, "from an unknown track"),
        (1, M, M, "from itself"),
    ];
    for (library, absorbed, survivor, why) in refusals {
        assert_eq!(undo(&db, library, absorbed, survivor).unwrap(), Undone::Refused, "{why}");
        assert_eq!(everything(&db), before, "{why}");
    }

    undone(&db, M, N);
    let after = everything(&db);
    assert_eq!(undo(&db, 1, M, N).unwrap(), Undone::Refused, "a second undo");
    assert_eq!(everything(&db), after, "a second undo");
}

/// Gives track `track` of `library` `count` plays of user 1, named `{prefix}{n}`.
fn many_plays(db: &Database, prefix: &'static str, library: i64, track: TrackId, count: usize) {
    db.write_blocking(move |tx| {
        for n in 0..count {
            play(tx, &format!("{prefix}{n}"), 1, library, track)?;
        }
        Ok(())
    })
    .unwrap();
}

/// How many plays of library `library` name track `track`.
fn plays_on(db: &Database, library: i64, track: TrackId) -> usize {
    db.read_blocking(move |conn| {
        conn.query_row(
            "SELECT count(*) FROM plays WHERE library_id = ?1 AND track_id = ?2",
            [library, track],
            |r| r.get(0),
        )
    })
    .unwrap()
}

/// The rows saying what plays are still to move, as `(track, kind, other track)`.
fn pending(db: &Database) -> Vec<(TrackId, String, TrackId)> {
    db.read_blocking(|conn| {
        conn.prepare(
            "SELECT track_id, kind, a FROM absorbed_moves \
             WHERE kind IN ('plays_to', 'plays_back') ORDER BY track_id",
        )?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect()
    })
    .unwrap()
}

/// How many `play` rows track `track`'s record holds.
fn play_rows(db: &Database, track: TrackId) -> usize {
    db.read_blocking(move |conn| {
        conn.query_row(
            "SELECT count(*) FROM absorbed_moves WHERE track_id = ?1 AND kind = 'play'",
            [track],
            |r| r.get(0),
        )
    })
    .unwrap()
}

/// Calls [`move_plays`] on library `library` until it is done, each call moving at most
/// [`PLAYS_CHUNK`], and returns how many plays moved and in how many calls.
fn finish(db: &Database, library: i64) -> (usize, usize) {
    let (mut plays, mut calls) = (0, 0);
    loop {
        let Moved { plays: moved, done } = move_plays(db, library, PLAYS_CHUNK).unwrap();
        assert!(moved <= PLAYS_CHUNK);
        (plays, calls) = (plays + moved, calls + 1);
        if done {
            return (plays, calls);
        }
    }
}

/// A join's plays have all arrived under the survivor, each written down, when `absorb` returns,
/// though they move in chunks of their own; nothing is left to move.
#[test]
fn a_joins_plays_all_arrive() {
    let (_temp, db) = fixture();
    many_plays(&db, "m", 1, M, 2 * PLAYS_CHUNK + 1);

    assert_eq!(join(&db, M, N).plays, 2 * PLAYS_CHUNK + 1);

    assert_eq!((plays_on(&db, 1, M), plays_on(&db, 1, N)), (0, 2 * PLAYS_CHUNK + 1));
    assert_eq!(play_rows(&db, M), 2 * PLAYS_CHUNK + 1);
    assert_eq!(pending(&db), []);
}

/// A join stopped after its own transaction, as a crash would leave it, has its plays moved by
/// the finisher, a chunk at a time, each written down; meanwhile no other join or undo of the
/// library starts. One whose absorbed track's file returns part way leaves the rest of the plays
/// with it, and those moved with the survivor, written down.
#[test]
fn a_stopped_join_is_finished() {
    let (_temp, db) = fixture();
    many_plays(&db, "m", 1, M, 2 * PLAYS_CHUNK + 1);
    db.write_blocking(|tx| absorb_in(tx, 1, M, N)).unwrap();
    assert_eq!(plays_on(&db, 1, M), 2 * PLAYS_CHUNK + 1, "no play moved in the join's write");
    assert_eq!(pending(&db), [(M, "plays_to".to_owned(), N)]);
    let refused = db.write_blocking(|tx| absorb_in(tx, 1, GONE, OTHER)).unwrap();
    assert_eq!(refused, Absorbed::Refused, "a join waits for the plays");

    assert_eq!(finish(&db, 1), (2 * PLAYS_CHUNK + 1, 3));

    assert_eq!((plays_on(&db, 1, M), plays_on(&db, 1, N)), (0, 2 * PLAYS_CHUNK + 1));
    assert_eq!(play_rows(&db, M), 2 * PLAYS_CHUNK + 1);
    assert_eq!(pending(&db), []);

    let (_temp, db) = fixture();
    many_plays(&db, "m", 1, M, 2 * PLAYS_CHUNK);
    db.write_blocking(|tx| absorb_in(tx, 1, M, N)).unwrap();
    assert_eq!(move_plays(&db, 1, PLAYS_CHUNK).unwrap(), Moved { plays: PLAYS_CHUNK, done: false });
    run(&db, "UPDATE tracks SET missing_since = NULL WHERE id = 11");

    assert_eq!(move_plays(&db, 1, PLAYS_CHUNK).unwrap(), Moved { plays: 0, done: true });

    assert_eq!((plays_on(&db, 1, M), plays_on(&db, 1, N)), (PLAYS_CHUNK, PLAYS_CHUNK));
    assert_eq!(play_rows(&db, M), PLAYS_CHUNK);
    assert_eq!(pending(&db), []);
}

/// An undo stopped after its own transaction has its record's plays moved back by the finisher,
/// each `play` row deleted as its play goes, and a play made since stays with the survivor.
/// Meanwhile the record holds only `play` rows, so a second undo is refused, as are a join and
/// the undo of another join of the library.
#[test]
fn a_stopped_undo_is_finished() {
    let (_temp, db) = fixture();
    many_plays(&db, "m", 1, M, 2 * PLAYS_CHUNK + 1);
    join(&db, M, N);
    join(&db, GONE, OTHER);
    db.write_blocking(|tx| play(tx, "since", 1, 1, N)).unwrap();
    let undid = db.write_blocking(|tx| undo_in(tx, 1, M, N)).unwrap();
    assert!(matches!(undid, Undone::Restored(_)));
    assert_eq!(plays_on(&db, 1, N), 2 * PLAYS_CHUNK + 2, "no play moved in the undo's write");
    assert_eq!(pending(&db), [(M, "plays_back".to_owned(), N)]);
    assert_eq!(play_rows(&db, M), 2 * PLAYS_CHUNK + 1);
    assert_eq!(moves(&db, M).len(), 2 * PLAYS_CHUNK + 2, "the play rows and the one saying so");
    for (why, refused) in [
        ("a second undo", db.write_blocking(|tx| undo_in(tx, 1, M, N)).unwrap()),
        ("an undo from another track", db.write_blocking(|tx| undo_in(tx, 1, M, OTHER)).unwrap()),
        ("another join's undo", db.write_blocking(|tx| undo_in(tx, 1, GONE, OTHER)).unwrap()),
    ] {
        assert_eq!(refused, Undone::Refused, "{why}");
    }
    let joined = db.write_blocking(|tx| absorb_in(tx, 1, GONE, N)).unwrap();
    assert_eq!(joined, Absorbed::Refused, "a join waits for the plays");

    assert_eq!(finish(&db, 1), (2 * PLAYS_CHUNK + 1, 3));

    assert_eq!((plays_on(&db, 1, M), plays_on(&db, 1, N)), (2 * PLAYS_CHUNK + 1, 1));
    assert_eq!(moves(&db, M), []);
    assert_eq!(undo(&db, 1, M, N).unwrap(), Undone::Refused, "once its plays are back");
}

/// Finding that a library has no plays to move reads one range of `absorbed_moves_pending`,
/// which holds nothing once every move is finished, whatever records there are.
#[test]
fn nothing_to_move_is_one_read() {
    let (_temp, db) = fixture();
    attach_everything(&db);
    join(&db, M, N);
    assert!(!moves(&db, M).is_empty());

    assert_eq!(move_plays(&db, 1, PLAYS_CHUNK).unwrap(), Moved { plays: 0, done: true });

    let steps = db
        .read_blocking(|conn| Ok(plan(conn, PENDING, params![1, rusqlite::types::Null])))
        .unwrap();
    assert_eq!(
        steps,
        [
            "SEARCH r USING COVERING INDEX absorbed_moves_pending (kind=?)",
            "SEARCH t USING COVERING INDEX sqlite_autoindex_tracks_1 (library_id=? AND id=? AND rowid=?)",
        ]
    );
    assert_eq!(
        number(
            &db,
            "SELECT count(*) FROM absorbed_moves INDEXED BY absorbed_moves_pending \
        WHERE kind IN ('plays_to', 'plays_back')"
        ),
        0
    );
}

/// Plays move only within their library: one library's moves still to finish neither move under
/// another's finisher nor hold back its joins, and a play of another library naming the
/// absorbed track's ID is left alone.
#[test]
fn moving_plays_stays_in_its_library() {
    let (_temp, db) = fixture();
    const AWAY: TrackId = 22;
    db.write_blocking(|tx| {
        Track { missing_since: Some(MISSING_AT), ..Track::new(AWAY, 2, 201) }.insert(tx)
    })
    .unwrap();
    many_plays(&db, "away", 2, AWAY, 3);
    many_plays(&db, "here", 1, AWAY, 2);
    many_plays(&db, "m", 1, M, 2);
    many_plays(&db, "elsewhere", 2, M, 2);
    db.write_blocking(|tx| absorb_in(tx, 2, AWAY, ELSEWHERE)).unwrap();

    assert_eq!(move_plays(&db, 1, PLAYS_CHUNK).unwrap(), Moved { plays: 0, done: true });
    assert_eq!(join(&db, M, N).plays, 2, "library 2's moves hold back no join of library 1");

    assert_eq!(plays_on(&db, 2, AWAY), 3);
    assert_eq!(pending(&db), [(AWAY, "plays_to".to_owned(), ELSEWHERE)]);
    assert_eq!(finish(&db, 2), (3, 1));
    assert_eq!((plays_on(&db, 2, AWAY), plays_on(&db, 2, ELSEWHERE)), (0, 3));
    assert_eq!(plays_on(&db, 1, AWAY), 2, "library 1's plays naming that ID stay");
    assert_eq!(plays_on(&db, 2, M), 2, "library 2's plays naming M stay");
    assert_eq!(plays_on(&db, 1, N), 2);
}

/// Absorbing a track with 10,000 plays, in a table of 500,000, against a scan batch: on a
/// generated library ([`scale::records`]) of `BENCH_TRACKS` tracks (default 500,000), whose cold
/// fill times the store side of each scan batch, a missing track's 10,000 plays are re-pointed,
/// each an update and a row of its record, and then put back by an undo, each in the writes
/// `absorb` and `undo` make: their own, and a chunk of plays at a time. Prints how long each
/// write held the writer, the longest among them, beside the last tenth of the fill's batches,
/// and fails only on a wrong count:
/// `cargo test --release -p jewelcase-server absorb_bench -- --ignored --nocapture`.
#[test]
#[ignore = "benchmark"]
fn absorb_bench() {
    const PLAYS: usize = 500_000;
    const ITS_PLAYS: usize = 10_000;
    let tracks = scale::size();
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    std::fs::create_dir_all(&root).unwrap();
    let lib = testing::library(&root);
    let store = store_for(&lib);
    let started = Instant::now();
    let mut batches = scale::fill(&store, 1, scale::records(&root, tracks));
    eprintln!("{tracks} tracks generated in {:.1?}", started.elapsed());
    let db = store.db();
    let ids: Vec<TrackId> = db
        .read_blocking(|conn| {
            conn.prepare("SELECT id FROM tracks WHERE library_id = 1 ORDER BY id")?
                .query_map([], |r| r.get(0))?
                .collect()
        })
        .unwrap();
    let (m, n) = (ids[0], ids[1]);

    // Every fiftieth play is the first track's, so its plays are spread through the table as a
    // track's plays are over time, and the rest are spread over the others; in transactions of
    // 50,000.
    let started = Instant::now();
    for chunk in (0..PLAYS).collect::<Vec<_>>().chunks(50_000) {
        let (chunk, ids) = (chunk.to_vec(), ids.clone());
        db.write_blocking(move |tx| {
            let mut insert = tx.prepare(
                "INSERT INTO plays (id, user_id, library_id, track_id, title, artists, \
                 artist_keys, album, album_title_key, album_artists_key, genre_keys, \
                 release_date, duration_us, started_at, listen_time_ms, ended, context, origin, \
                 updated_at) \
                 VALUES (?1, 1, 1, ?2, 'Title', '[\"A\"]', '[\"a\"]', 'Album', 'album', 'a', \
                         '[]', '1999', 1000, ?3, 10, 'finished', '{}', 'manual', ?3)",
            )?;
            for i in chunk {
                let track =
                    if i % (PLAYS / ITS_PLAYS) == 0 { m } else { ids[1 + i % (ids.len() - 1)] };
                let at = i64::try_from(i).unwrap();
                insert.execute(params![format!("{i:08x}-play"), track, at])?;
            }
            Ok(())
        })
        .unwrap();
    }
    db.write_blocking(|tx| tx.execute_batch(jewelcase_catalog::statistics::OPTIMIZE)).unwrap();
    let held =
        number(db, "SELECT count(*) FROM plays WHERE track_id = (SELECT min(id) FROM tracks)");
    assert_eq!(usize::try_from(held).unwrap(), ITS_PLAYS);
    eprintln!("{PLAYS} plays, {ITS_PLAYS} of one track, in {:.1?}", started.elapsed());
    db.write_blocking(move |tx| {
        tx.execute("UPDATE tracks SET missing_since = 1 WHERE id = ?1", [m]).map(drop)
    })
    .unwrap();

    // Each write timed alone, as `absorb` and `undo` make them.
    let writes = |first: &dyn Fn() -> bool| {
        let mut times = Vec::new();
        let started = Instant::now();
        assert!(first());
        times.push(started.elapsed());
        let mut plays = 0;
        loop {
            let started = Instant::now();
            let moved = move_plays(db, 1, PLAYS_CHUNK).unwrap();
            times.push(started.elapsed());
            plays += moved.plays;
            if moved.done {
                return (plays, times);
            }
        }
    };
    let (absorbed, mut joining) = writes(&|| {
        let joined = db.write_blocking(move |tx| absorb_in(tx, 1, m, n)).unwrap();
        matches!(joined, Absorbed::Joined(_))
    });
    assert_eq!(absorbed, ITS_PLAYS);
    assert_eq!(play_rows(db, m), ITS_PLAYS);
    let (returned, mut undoing) = writes(&|| {
        let undone = db.write_blocking(move |tx| undo_in(tx, 1, m, n)).unwrap();
        matches!(undone, Undone::Restored(_))
    });
    assert_eq!(returned, ITS_PLAYS);
    assert_eq!(plays_on(db, 1, m), ITS_PLAYS);

    let tenth = batches.len().div_ceil(10);
    let last = batches.len() - tenth;
    let total = |times: &[std::time::Duration]| times.iter().sum::<std::time::Duration>();
    eprintln!("a scan batch, the fill's last tenth: {}", scale::summary(&mut batches[last..]));
    for (what, times) in [("absorb", &mut joining), ("undo", &mut undoing)] {
        let (count, all) = (times.len(), total(times));
        eprintln!(
            "{what} of {ITS_PLAYS} plays: {count} writes, {all:.1?} in all, each: {}",
            scale::summary(times)
        );
    }
}
