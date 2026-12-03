use axum::Router;
use axum::http::StatusCode;
use serde_json::{Value, json};

use super::super::testing::{
    TOKEN, add_device, add_user, call, catalog, conn, eventually, json, send,
};
use super::*;
use crate::db::testing::{Album, Artist, Track, access, album_artist, library, track_artist};

/// [`catalog::app`], plus an empty library 3.
async fn app_with_catalog() -> (tempfile::TempDir, Arc<Database>, Router) {
    let (temp, db, app) = catalog::app().await;
    db.write(|tx| library(tx, 3, "Empty", "/empty")).await.unwrap();
    (temp, db, app)
}

/// The item with `id` from a browse list, as the list shows it.
async fn listed(app: &Router, list: &str, id: &str) -> Value {
    let (_, page) = json(app, &format!("/api/v1/libraries/1/{list}?limit=1000")).await;
    page["items"].as_array().unwrap().iter().find(|item| item["id"] == id).unwrap().clone()
}

/// Each section's type and item IDs, in order.
fn sections(body: &Value) -> Vec<(String, Vec<String>)> {
    body["sections"]
        .as_array()
        .unwrap()
        .iter()
        .map(|section| {
            let kind = section["type"].as_str().unwrap().to_owned();
            let key = kind.trim_end_matches('s').to_owned();
            let ids = section["items"]
                .as_array()
                .unwrap()
                .iter()
                .map(|item| item[&key]["id"].as_str().unwrap().to_owned())
                .collect();
            (kind, ids)
        })
        .collect()
}

#[tokio::test]
async fn results_look_like_the_browse_lists() {
    let (_temp, _db, app) = app_with_catalog().await;
    let (status, body) = json(&app, "/api/v1/libraries/1/search?q=beatles").await;
    assert_eq!(status, StatusCode::OK);
    let artist = listed(&app, "artists", "10").await;
    assert_eq!(
        body,
        json!({
            "query": "beatles",
            "top": { "type": "artist", "artist": artist },
            "sections": [{ "type": "artists", "items": [{ "type": "artist", "artist": artist }], "total": 1 }],
            "nearMisses": [],
            "libraryEmpty": false,
        })
    );

    // A typo, and a track exactly as `listTracks` shows it.
    let (_, body) = json(&app, "/api/v1/libraries/1/search?q=come%20togther").await;
    assert_eq!(
        body["top"],
        json!({ "type": "track", "track": listed(&app, "tracks", "1001").await })
    );
    // Liked, it shows so here as there.
    let like = "/api/v1/libraries/1/tracks/1001/like";
    assert_eq!(send(app.clone(), "PUT", like).await.0, StatusCode::NO_CONTENT);
    let (_, body) = json(&app, "/api/v1/libraries/1/search?q=come%20togther").await;
    let track = listed(&app, "tracks", "1001").await;
    assert_eq!((&body["top"]["track"], &track["liked"]), (&track, &json!(true)));
}

#[tokio::test]
async fn sections_follow_the_core_and_the_filters() {
    let (_temp, _db, app) = app_with_catalog().await;
    let (_, body) = json(&app, "/api/v1/libraries/1/search?q=kid").await;
    assert_eq!(sections(&body), [("albums".to_owned(), vec!["102".to_owned()])]);
    let (_, body) = json(&app, "/api/v1/libraries/1/search?q=kid&types=tracks,playlists").await;
    assert_eq!(body["sections"], json!([]));
    assert_eq!(body["top"], Value::Null);
    // Equally exact everywhere: tracks, then albums, then artists.
    let (_, body) = json(&app, "/api/v1/libraries/2/search?q=elsewhere&sectionLimit=1").await;
    assert_eq!(
        sections(&body),
        [
            ("tracks".to_owned(), vec!["2001".to_owned()]),
            ("albums".to_owned(), vec!["201".to_owned()]),
            ("artists".to_owned(), vec!["20".to_owned()]),
        ]
    );
}

#[tokio::test]
async fn only_the_callers_library_is_searched() {
    let (_temp, _db, app) = app_with_catalog().await;
    let (_, body) = json(&app, "/api/v1/libraries/1/search?q=elsewhere").await;
    assert_eq!(body["sections"], json!([]));
    assert_eq!(body["libraryEmpty"], false);
    let (_, body) = json(&app, "/api/v1/libraries/3/search?q=elsewhere").await;
    assert_eq!(body["sections"], json!([]));
    assert_eq!(body["libraryEmpty"], true, "no music yet, not no match");
}

#[tokio::test]
async fn a_name_in_both_libraries_is_counted_once_in_each() {
    let (_temp, db, app) = app_with_catalog().await;
    // Library 1 gets a track, an album, and an artist named as library 2's are.
    db.write(|tx| {
        let title = "Elsewhere".to_owned();
        Track { title: title.clone(), ..Track::new(1007, 1, 101) }.insert(tx)?;
        Album { title: Some(title), ..Album::new(105, 1) }.insert(tx)?;
        Artist::new(14, 1, "Elsewhere").insert(tx)
    })
    .await
    .unwrap();
    let ids = |id: &str| vec![id.to_owned()];
    for (library, track, album, artist) in [(1, "1007", "105", "14"), (2, "2001", "201", "20")] {
        let uri = format!(
            "/api/v1/libraries/{library}/search?q=elsewhere&types=tracks,albums,artists&sectionLimit=1"
        );
        let (_, body) = json(&app, &uri).await;
        let expected = [
            ("tracks".to_owned(), ids(track)),
            ("albums".to_owned(), ids(album)),
            ("artists".to_owned(), ids(artist)),
        ];
        assert_eq!(sections(&body), expected, "library {library}");
        for section in body["sections"].as_array().unwrap() {
            assert_eq!(section["total"], 1, "library {library}: {section}");
        }
    }
}

#[tokio::test]
async fn what_is_gone_since_the_index_was_built_is_left_out() {
    let (_temp, db, app) = app_with_catalog().await;
    let uri = "/api/v1/libraries/1/search?q=untitled";
    let (_, body) = json(&app, uri).await;
    assert_eq!(sections(&body), [("tracks".to_owned(), vec!["1006".to_owned()])]);
    db.write(|tx| tx.execute_batch("DELETE FROM tracks WHERE id = 1006")).await.unwrap();
    // The search that notices the change answers from the index that still names the track.
    let (status, body) = json(&app, uri).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((&body["sections"], &body["top"]), (&json!([]), &Value::Null));
}

#[tokio::test]
async fn the_index_follows_the_library() {
    let (_temp, db, app) = app_with_catalog().await;
    let uri = "/api/v1/libraries/1/search?q=octopus";
    let (_, body) = json(&app, uri).await;
    assert_eq!(body["sections"], json!([]));
    db.write(|tx| {
        let title = "Octopus's Garden".into();
        Track { title, sort_key: b"o".to_vec(), ..Track::new(1007, 1, 101) }.insert(tx)
    })
    .await
    .unwrap();
    // The search that notices the change answers from the old index while a new one builds.
    let body = eventually("the index catches up", async || {
        let (_, body) = json(&app, uri).await;
        (body["sections"] != json!([])).then_some(body)
    })
    .await;
    assert_eq!(sections(&body), [("tracks".to_owned(), vec!["1007".to_owned()])]);
}

#[tokio::test]
async fn problems() {
    let (_temp, _db, app) = app_with_catalog().await;
    for (uri, status) in [
        ("/api/v1/libraries/9/search?q=a", StatusCode::NOT_FOUND),
        ("/api/v1/libraries/1/search", StatusCode::UNPROCESSABLE_ENTITY),
        ("/api/v1/libraries/1/search?q=", StatusCode::UNPROCESSABLE_ENTITY),
        ("/api/v1/libraries/1/search?q=a&sectionLimit=0", StatusCode::UNPROCESSABLE_ENTITY),
        ("/api/v1/libraries/1/search?q=a&sectionLimit=51", StatusCode::UNPROCESSABLE_ENTITY),
        ("/api/v1/libraries/1/search?q=a&types=songs", StatusCode::UNPROCESSABLE_ENTITY),
        // Filters and sections not built yet are refused rather than ignored.
        ("/api/v1/libraries/1/search?q=a&types=lyrics", StatusCode::UNPROCESSABLE_ENTITY),
        ("/api/v1/libraries/1/search?q=a&types=tracks,lyrics", StatusCode::UNPROCESSABLE_ENTITY),
        ("/api/v1/libraries/1/search?q=a&genre=rock", StatusCode::UNPROCESSABLE_ENTITY),
    ] {
        let (actual, content_type, _) = send(app.clone(), "GET", uri).await;
        assert_eq!(actual, status, "{uri}");
        assert_eq!(content_type.as_deref(), Some("application/problem+json"), "{uri}");
    }
}

/// A search with tags finds only what carries them, of every kind, and counts only that. Library
/// 1 gets three tracks called "Elsewhere": 1008, on the album "Elsewhere" (105) by the artist
/// "Elsewhere" (14), is Rock and Calm, which its album and artist take; 1009 is Calm; 1007 is
/// neither.
#[tokio::test]
async fn a_search_with_tags_finds_what_carries_them() {
    let (_temp, db, app) = app_with_catalog().await;
    db.write(|tx| {
        let title = || "Elsewhere".to_owned();
        Album { title: Some(title()), ..Album::new(105, 1) }.insert(tx)?;
        Artist::new(14, 1, "Elsewhere").insert(tx)?;
        for (id, album) in [(1007, 101), (1008, 105), (1009, 101)] {
            Track { title: title(), ..Track::new(id, 1, album) }.insert(tx)?;
        }
        tx.execute_batch(
            "INSERT INTO track_artists (library_id, track_id, position, artist_id, artist_name)
             VALUES (1, 1008, 0, 14, 'Elsewhere');
             INSERT INTO track_tags (library_id, track_id, tag_id, tag_name)
             VALUES (1, 1008, 30, 'Rock'), (1, 1008, 32, 'Calm'), (1, 1009, 32, 'Calm');",
        )
    })
    .await
    .unwrap();
    let ids = |ids: &[&str]| ids.iter().map(|&id| id.to_owned()).collect::<Vec<_>>();
    let all = [
        ("tracks".to_owned(), ids(&["1008"])),
        ("albums".to_owned(), ids(&["105"])),
        ("artists".to_owned(), ids(&["14"])),
    ];
    let base = "/api/v1/libraries/1/search?q=elsewhere";
    for query in ["tagAny=30", "tagAny=30,32", "tagAny=32&sectionLimit=1"] {
        let (status, body) = json(&app, &format!("{base}&{query}")).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(sections(&body), all, "{query}");
    }
    let (_, body) = json(&app, &format!("{base}&tagAny=32")).await;
    assert_eq!(body["sections"][0]["total"], 2, "1008 and 1009");
    let (_, body) = json(&app, &format!("{base}&tagAny=30&types=tracks")).await;
    assert_eq!(sections(&body), all[..1]);
    for query in ["tagAny=31", "tagAll=30,31", "tagAny=nope"] {
        let (_, body) = json(&app, &format!("{base}&{query}")).await;
        assert_eq!(body["sections"], json!([]), "{query}");
    }
    let (_, body) = json(&app, "/api/v1/libraries/2/search?q=elsewhere&tagAny=30").await;
    assert_eq!(body["sections"], json!([]), "another library's tag");
}

/// Track `id` of library 1 on album 101 called `title`, sorting by it as the scanner sorts it.
fn titled(id: i64, title: &str) -> Track {
    let sort_key = jewelcase_core::sort_key(title, None).into_bytes();
    Track { title: title.to_owned(), sort_key, ..Track::new(id, 1, 101) }
}

/// Library 1 gets five tracks called "Lullaby" and a letter, 1101 to 1105, A to E.
async fn app_with_lullabies() -> (tempfile::TempDir, Arc<Database>, Router) {
    let (temp, db, app) = app_with_catalog().await;
    db.write(|tx| {
        for (id, letter) in (1101..).zip(["A", "B", "C", "D", "E"]) {
            titled(id, &format!("Lullaby {letter}")).insert(tx)?;
        }
        Ok::<_, rusqlite::Error>(())
    })
    .await
    .unwrap();
    (temp, db, app)
}

/// Every page of the tracks section for `q`, read `limit` at a time from library 1, as each
/// page's track IDs.
async fn pages(app: &Router, q: &str, limit: u32) -> Vec<Vec<String>> {
    section_pages(app, "tracks", &format!("q={q}&limit={limit}")).await
}

/// Every page of library 1's `section` for `query`, as each page's item IDs.
async fn section_pages(app: &Router, section: &str, query: &str) -> Vec<Vec<String>> {
    let mut pages = Vec::new();
    let mut cursor = String::new();
    loop {
        let uri = format!("/api/v1/libraries/1/search/{section}?{query}{cursor}");
        let (status, page) = json(app, &uri).await;
        assert_eq!(status, StatusCode::OK, "{page}");
        pages.push(item_ids(&page));
        match page["nextCursor"].as_str() {
            Some(next) => cursor = format!("&cursor={next}"),
            None => return pages,
        }
    }
}

/// The track IDs of a section page's items.
fn track_ids(page: &Value) -> Vec<String> {
    let items = page["items"].as_array().unwrap();
    items.iter().map(|item| item["track"]["id"].as_str().unwrap().to_owned()).collect()
}

/// The IDs of a section page's items, of whatever type.
fn item_ids(page: &Value) -> Vec<String> {
    let items = page["items"].as_array().unwrap();
    let id = |item: &Value| item[item["type"].as_str().unwrap()]["id"].as_str().unwrap().to_owned();
    items.iter().map(id).collect()
}

#[tokio::test]
async fn a_section_pages_through_every_match_in_the_searchs_ranking() {
    let (_temp, _db, app) = app_with_lullabies().await;
    let (_, search) = json(&app, "/api/v1/libraries/1/search?q=lullaby&sectionLimit=50").await;
    assert_eq!(sections(&search)[0].1, ["1101", "1102", "1103", "1104", "1105"]);
    let pages = pages(&app, "lullaby", 2).await;
    assert_eq!(pages, [vec!["1101", "1102"], vec!["1103", "1104"], vec!["1105"]]);

    // Each page is the whole section's total, and its items are as `search` shows them.
    let (_, page) = json(&app, "/api/v1/libraries/1/search/tracks?q=lullaby&limit=1").await;
    assert_eq!(page["query"], "lullaby");
    assert_eq!(page["total"], 5);
    assert_eq!(page["items"][0], search["sections"][0]["items"][0]);
    let (_, page) = json(&app, "/api/v1/libraries/1/search/tracks?q=lullaby").await;
    assert_eq!((track_ids(&page).len(), &page["nextCursor"]), (5, &Value::Null), "100 by default");
}

#[tokio::test]
async fn a_page_continues_after_the_last_match_once_the_index_is_rebuilt() {
    let (_temp, db, app) = app_with_lullabies().await;
    let (_, first) = json(&app, "/api/v1/libraries/1/search/tracks?q=lullaby&limit=2").await;
    assert_eq!(track_ids(&first), ["1101", "1102"]);
    let cursor = first["nextCursor"].as_str().unwrap().to_owned();
    // One that ranks before the cursor is added, and one after it removed.
    db.write(|tx| {
        titled(1106, "Lullaby AA").insert(tx)?;
        tx.execute_batch("DELETE FROM tracks WHERE id = 1104")
    })
    .await
    .unwrap();
    // Once the index is rebuilt, which finding the new track shows.
    eventually("the index catches up", async || {
        let (_, page) = json(&app, "/api/v1/libraries/1/search/tracks?q=lullaby%20aa").await;
        (track_ids(&page) == ["1106"]).then_some(())
    })
    .await;
    let uri = format!("/api/v1/libraries/1/search/tracks?q=lullaby&limit=10&cursor={cursor}");
    let (_, page) = json(&app, &uri).await;
    assert_eq!(page["total"], 5);
    assert_eq!(
        track_ids(&page),
        ["1103", "1105"],
        "nothing twice, nothing still there passed over"
    );
}

#[tokio::test]
async fn a_section_leaves_out_what_the_caller_hid_and_what_lacks_the_tags() {
    let (_temp, db, app) = app_with_lullabies().await;
    let hide = "/api/v1/libraries/1/tracks/1102/hidden";
    assert_eq!(send(app.clone(), "PUT", hide).await.0, StatusCode::NO_CONTENT);
    let (_, page) = json(&app, "/api/v1/libraries/1/search/tracks?q=lullaby").await;
    assert_eq!(
        (track_ids(&page), &page["total"]),
        (vec!["1101", "1103", "1104", "1105"].into_iter().map(String::from).collect(), &json!(4))
    );

    db.write(|tx| {
        tx.execute_batch(
            "INSERT INTO track_tags (library_id, track_id, tag_id, tag_name)
             VALUES (1, 1103, 30, 'Rock'), (1, 1105, 30, 'Rock');",
        )
    })
    .await
    .unwrap();
    let (_, page) = json(&app, "/api/v1/libraries/1/search/tracks?q=lullaby&tagAny=30").await;
    assert_eq!(
        (track_ids(&page), &page["total"]),
        (vec!["1103".to_owned(), "1105".to_owned()], &json!(2))
    );
}

#[tokio::test]
async fn section_problems() {
    let (_temp, _db, app) = app_with_lullabies().await;
    let (_, page) = json(&app, "/api/v1/libraries/1/search/albums?q=lullaby&limit=1").await;
    let albums = page["nextCursor"].as_str().map(str::to_owned);
    assert_eq!(albums, None, "no album matches");
    let (_, page) = json(&app, "/api/v1/libraries/1/search/tracks?q=lullaby&limit=1").await;
    let tracks = page["nextCursor"].as_str().unwrap().to_owned();
    let base = "/api/v1/libraries/1/search";
    for (uri, status) in [
        ("/api/v1/libraries/9/search/tracks?q=a".to_owned(), StatusCode::NOT_FOUND),
        (format!("{base}/songs?q=a"), StatusCode::NOT_FOUND),
        (format!("{base}/lyrics?q=a"), StatusCode::UNPROCESSABLE_ENTITY),
        (format!("{base}/tracks"), StatusCode::UNPROCESSABLE_ENTITY),
        (format!("{base}/tracks?q="), StatusCode::UNPROCESSABLE_ENTITY),
        (format!("{base}/tracks?q=a&limit=0"), StatusCode::UNPROCESSABLE_ENTITY),
        (format!("{base}/tracks?q=a&limit=1001"), StatusCode::UNPROCESSABLE_ENTITY),
        (format!("{base}/tracks?q=a&cursor=nope"), StatusCode::UNPROCESSABLE_ENTITY),
        (format!("{base}/albums?q=a&cursor={tracks}"), StatusCode::UNPROCESSABLE_ENTITY),
        (format!("{base}/tracks?q=a&sectionLimit=5"), StatusCode::UNPROCESSABLE_ENTITY),
    ] {
        let (actual, content_type, _) = send(app.clone(), "GET", &uri).await;
        assert_eq!(actual, status, "{uri}");
        assert_eq!(content_type.as_deref(), Some("application/problem+json"), "{uri}");
    }
    // A list cursor's sort values are not a rank.
    let list = crate::api::cursor::encode("search.tracks", &[rusqlite::types::Value::Integer(1)]);
    let (status, _, _) =
        send(app.clone(), "GET", &format!("{base}/tracks?q=a&cursor={list}")).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    let (status, page) = json(&app, &format!("{base}/playlists?q=lullaby")).await;
    assert_eq!(status, StatusCode::OK);
    let empty = json!({ "query": "lullaby", "items": [], "nextCursor": null, "total": 0, "nearMisses": [] });
    assert_eq!(page, empty);
}

#[tokio::test]
async fn a_section_sorts_its_matches_as_its_list_does() {
    let (_temp, db, app) = app_with_lullabies().await;
    // Longest first, and the last added shortest; two albums, and a track that does not match.
    db.write(|tx| {
        for (id, seconds) in (1101..).zip([3, 5, 1, 4, 2]) {
            tx.execute(
                "UPDATE tracks SET duration_us = ?2 WHERE id = ?1",
                (id, seconds * 1_000_000),
            )?;
        }
        for (id, title) in [(106, "Lullaby Two"), (107, "Lullaby One")] {
            let sort_key = jewelcase_core::sort_key(title, None).into_bytes();
            Album { title: Some(title.into()), sort_key, ..Album::new(id, 1) }.insert(tx)?;
        }
        Ok(())
    })
    .await
    .unwrap();
    let ids = |ids: &[&str]| ids.iter().map(|&id| id.to_owned()).collect::<Vec<_>>();
    let pages = section_pages(&app, "tracks", "q=lullaby&sort=name&order=desc&limit=2").await;
    assert_eq!(pages, [ids(&["1105", "1104"]), ids(&["1103", "1102"]), ids(&["1101"])]);
    let pages = section_pages(&app, "tracks", "q=lullaby&sort=duration&limit=3").await;
    assert_eq!(pages, [ids(&["1103", "1105", "1101"]), ids(&["1104", "1102"])]);
    let pages = section_pages(&app, "albums", "q=lullaby&sort=name").await;
    assert_eq!(pages, [ids(&["107", "106"])]);

    // The total is the section's, and the items are as the ranked section shows them.
    let base = "/api/v1/libraries/1/search/tracks?q=lullaby";
    let (_, sorted) = json(&app, &format!("{base}&sort=name&limit=1")).await;
    let (_, ranked) = json(&app, &format!("{base}&limit=1")).await;
    assert_eq!(sorted["total"], 5);
    assert_eq!(sorted["items"], ranked["items"], "A is first both ways");

    // What the caller hid is left out of a sorted section, and out of its total.
    let hide = "/api/v1/libraries/1/tracks/1103/hidden";
    assert_eq!(send(app.clone(), "PUT", hide).await.0, StatusCode::NO_CONTENT);
    let (_, page) = json(&app, &format!("{base}&sort=duration")).await;
    assert_eq!(
        (item_ids(&page), &page["total"]),
        (ids(&["1105", "1101", "1104", "1102"]), &json!(4))
    );
}

#[tokio::test]
async fn a_sorted_section_takes_only_its_lists_sorts_and_cursors() {
    let (_temp, _db, app) = app_with_lullabies().await;
    let base = "/api/v1/libraries/1/search";
    let cursor = |uri: String| {
        let app = app.clone();
        async move { json(&app, &uri).await.1["nextCursor"].as_str().unwrap().to_owned() }
    };
    let ranked = cursor(format!("{base}/tracks?q=lullaby&limit=1")).await;
    let sorted = cursor(format!("{base}/tracks?q=lullaby&sort=name&limit=1")).await;
    for uri in [
        format!("{base}/tracks?q=a&sort=nope"),
        format!("{base}/tracks?q=a&sort=playCount"),
        format!("{base}/albums?q=a&sort=album"),
        format!("{base}/artists?q=a&sort=releaseDate"),
        format!("{base}/tracks?q=a&order=desc"),
        format!("{base}/tracks?q=a&sort=name&cursor={ranked}"),
        format!("{base}/tracks?q=a&sort=name&order=desc&cursor={sorted}"),
        format!("{base}/tracks?q=a&cursor={sorted}"),
    ] {
        let (status, _, _) = send(app.clone(), "GET", &uri).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{uri}");
    }
}

#[tokio::test]
async fn a_sorted_section_reads_the_same_walked_or_led() {
    let (_temp, db, app) = app_with_lullabies().await;
    // "Lullaby F" has no sortable title, so it sorts last either way. Fillers sort ahead of every
    // lullaby by name, so a walk's first read is all fillers and it reads again.
    let fill = |ids: std::ops::Range<i64>| {
        let db = db.clone();
        async move {
            db.write(move |tx| {
                for id in ids {
                    titled(id, &format!("Filler {id}")).insert(tx)?;
                }
                Ok::<_, rusqlite::Error>(())
            })
            .await
            .unwrap();
        }
    };
    db.write(|tx| Track { sort_key: Vec::new(), ..titled(1106, "Lullaby F") }.insert(tx))
        .await
        .unwrap();
    fill(5000..5300).await;
    let ids = |ids: [&str; 2]| ids.map(str::to_owned).to_vec();
    let asc = [ids(["1101", "1102"]), ids(["1103", "1104"]), ids(["1105", "1106"])];
    let desc = [ids(["1105", "1104"]), ids(["1103", "1102"]), ids(["1101", "1106"])];
    // Six matches in some 300 tracks walk; in some 1,000, one in 128 at most, they lead.
    for way in ["walked", "led"] {
        let pages = section_pages(&app, "tracks", "q=lullaby&sort=name&limit=2").await;
        assert_eq!(pages, asc, "{way}");
        let pages = section_pages(&app, "tracks", "q=lullaby&sort=name&order=desc&limit=2").await;
        assert_eq!(pages, desc, "{way}");
        let (_, page) = json(&app, "/api/v1/libraries/1/search/tracks?q=lullaby&sort=name").await;
        assert_eq!(page["total"], 6, "{way}");
        if way == "walked" {
            fill(5300..6000).await;
        }
    }
}

#[tokio::test]
async fn a_walk_that_finds_the_matches_bunched_together_gives_way_to_the_lead() {
    let (_temp, db, app) = app_with_lullabies().await;
    // Two hundred lullabies in some 25,200 tracks, more than one in 128, so they walk; but every
    // filler sorts ahead of them by name, more than a walk reads before it gives up.
    db.write(|tx| {
        for n in 0..195 {
            titled(1201 + n, &format!("Lullaby {n:03}")).insert(tx)?;
        }
        for id in 10_000..35_000 {
            titled(id, &format!("Filler {id}")).insert(tx)?;
        }
        Ok::<_, rusqlite::Error>(())
    })
    .await
    .unwrap();
    let pages = section_pages(&app, "tracks", "q=lullaby&sort=name&limit=100").await;
    // Digits sort before letters: 000 to 194, then A to E.
    let expected: Vec<String> = (1201..1396).chain(1101..1106).map(|id| id.to_string()).collect();
    assert_eq!(pages, [expected[..100].to_vec(), expected[100..].to_vec()]);
}

/// [`catalog::app`], plus Punk Rock (33) on tracks 1002 and 1003, beside Rock (30) and the mood
/// Calm (32) on track 1001, and the moods Together (34) on Come Together (1001) and Punk (35) on
/// track 1005, once the index holds them.
async fn app_with_tags() -> (tempfile::TempDir, Arc<Database>, Router) {
    let (temp, db, app) = app_with_catalog().await;
    db.write(|tx| {
        tx.execute_batch(
            "INSERT INTO tags (id, library_id, type, name, name_key, sort_key) VALUES
                 (33, 1, 'genre', 'Punk Rock', 'punk rock', CAST('punk rock' AS BLOB)),
                 (34, 1, 'mood', 'Together', 'together', CAST('together' AS BLOB)),
                 (35, 1, 'mood', 'Punk', 'punk', CAST('punk' AS BLOB));
             INSERT INTO track_tags (library_id, track_id, tag_id, tag_name) VALUES
                 (1, 1002, 33, 'Punk Rock'), (1, 1003, 33, 'Punk Rock'),
                 (1, 1001, 34, 'Together'), (1, 1005, 35, 'Punk');",
        )
    })
    .await
    .unwrap();
    eventually("the index holds the tags", async || {
        let (_, body) = json(&app, "/api/v1/libraries/1/search?q=punk").await;
        (body["sections"] != json!([])).then_some(())
    })
    .await;
    (temp, db, app)
}

/// The tags sections of a search response, as each one's type and tag IDs.
fn tag_sections(body: &Value) -> Vec<(String, Vec<String>)> {
    let sections = body["sections"].as_array().unwrap();
    let tags = sections.iter().filter(|section| section["type"] == "tags");
    tags.map(|section| {
        let ids = section["items"].as_array().unwrap();
        let ids = ids.iter().map(|item| item["tag"]["id"].as_str().unwrap().to_owned()).collect();
        (section["tagType"].as_str().unwrap().to_owned(), ids)
    })
    .collect()
}

#[tokio::test]
async fn tags_are_found_by_name_in_a_section_for_each_type() {
    let (_temp, _db, app) = app_with_tags().await;
    let genre = |ids: &[&str]| ("genre".to_owned(), ids.iter().map(|&id| id.to_owned()).collect());
    let (_, body) = json(&app, "/api/v1/libraries/1/search?q=rock").await;
    // Rock is exact; Punk Rock, on more tracks, follows it.
    assert_eq!(tag_sections(&body), [genre(&["30", "33"])]);
    let section =
        body["sections"].as_array().unwrap().iter().find(|s| s["type"] == "tags").unwrap();
    assert_eq!(section["total"], 2);
    assert_eq!(
        section["items"][0],
        json!({ "type": "tag", "tag": listed(&app, "tags", "30").await })
    );

    let (_, body) = json(&app, "/api/v1/libraries/1/search?q=calm").await;
    assert_eq!(tag_sections(&body), [("mood".to_owned(), vec!["32".to_owned()])]);
    // A type of tag narrows the tags sections, and leaves the others be.
    let (_, body) = json(&app, "/api/v1/libraries/1/search?q=rock&tagType=mood").await;
    assert_eq!(tag_sections(&body), []);
    let (_, body) = json(&app, "/api/v1/libraries/1/search?q=rock&types=tags&tagType=genre").await;
    assert_eq!(sections(&body).len(), 1);
    assert_eq!(tag_sections(&body), [genre(&["30", "33"])]);
    // Under a tag filter, which only music carries, no tag is found.
    let (_, body) = json(&app, "/api/v1/libraries/1/search?q=rock&tagAny=30").await;
    assert_eq!(tag_sections(&body), []);
}

#[tokio::test]
async fn each_type_of_tag_found_is_a_section_placed_by_its_best_match() {
    let (_temp, _db, app) = app_with_tags().await;
    let (_, body) = json(&app, "/api/v1/libraries/1/search?q=punk").await;
    // The mood Punk is exact and the genre Punk Rock is not, so the moods come first.
    let tags = |kind: &str, id: &str| (kind.to_owned(), vec![id.to_owned()]);
    assert_eq!(tag_sections(&body), [tags("mood", "35"), tags("genre", "33")]);
}

#[tokio::test]
async fn a_type_of_tag_leaves_the_music_sections_be() {
    let (_temp, _db, app) = app_with_tags().await;
    let search = async |query: &str| {
        let (status, body) =
            json(&app, &format!("/api/v1/libraries/1/search?q=together{query}")).await;
        assert_eq!(status, StatusCode::OK, "{query}: {body}");
        sections(&body)
    };
    let section = |kind: &str, id: &str| (kind.to_owned(), vec![id.to_owned()]);
    // Come Together, and the mood Together.
    let (song, mood) = (section("tracks", "1001"), section("tags", "34"));
    let all = search("").await;
    assert!(all.contains(&song) && all.contains(&mood), "{all:?}");
    assert_eq!(search("&tagType=mood").await, all);
    assert_eq!(search("&tagType=genre").await, [song]);
}

#[tokio::test]
async fn a_tag_is_found_as_the_caller_sees_it() {
    let (_temp, _db, app) = app_with_tags().await;
    // Every track of Rock and Calm hidden, and one of Punk Rock's two.
    for track in [1001, 1002] {
        let uri = format!("/api/v1/libraries/1/tracks/{track}/hidden");
        assert_eq!(send(app.clone(), "PUT", &uri).await.0, StatusCode::NO_CONTENT);
    }
    let (_, body) = json(&app, "/api/v1/libraries/1/search?q=rock").await;
    assert_eq!(tag_sections(&body), [("genre".to_owned(), vec!["33".to_owned()])]);
    let section =
        body["sections"].as_array().unwrap().iter().find(|s| s["type"] == "tags").unwrap();
    assert_eq!(
        (&section["total"], &section["items"][0]["tag"]["trackCount"]),
        (&json!(1), &json!(1))
    );
    let (_, body) = json(&app, "/api/v1/libraries/1/search?q=calm").await;
    assert_eq!(body["sections"], json!([]));
}

#[tokio::test]
async fn the_tags_section_pages_through_one_type() {
    let (_temp, _db, app) = app_with_tags().await;
    let base = "/api/v1/libraries/1/search/tags?q=rock";
    let (status, first) = json(&app, &format!("{base}&tagType=genre&limit=1")).await;
    assert_eq!(status, StatusCode::OK, "{first}");
    assert_eq!((&first["items"][0]["tag"]["id"], &first["total"]), (&json!("30"), &json!(2)));
    let cursor = first["nextCursor"].as_str().unwrap();
    let (_, rest) = json(&app, &format!("{base}&tagType=genre&limit=1&cursor={cursor}")).await;
    assert_eq!((&rest["items"][0]["tag"]["id"], &rest["nextCursor"]), (&json!("33"), &Value::Null));
    let (_, mood) = json(&app, &format!("{base}&tagType=mood")).await;
    assert_eq!(mood["total"], 0);
    let (_, none) = json(&app, &format!("{base}&tagType=decade")).await;
    assert_eq!(none["total"], 0, "a type the library lacks");

    let (status, _, _) = send(app.clone(), "GET", base).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "the tags of no type");

    // Sorted as the tag list sorts them, among the type's: Punk Rock is on two songs, Rock on one.
    let names = async |query: &str| {
        let (status, body) = json(&app, &format!("{base}&tagType=genre&{query}")).await;
        assert_eq!(status, StatusCode::OK, "{query}: {body}");
        let items = body["items"].as_array().unwrap();
        items
            .iter()
            .map(|item| item["tag"]["name"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(names("sort=name").await, ["Punk Rock", "Rock"]);
    assert_eq!(names("sort=name&order=desc").await, ["Rock", "Punk Rock"]);
    assert_eq!(names("sort=trackCount").await, ["Rock", "Punk Rock"]);
    let (status, _, _) =
        send(app.clone(), "GET", &format!("{base}&tagType=genre&sort=album")).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "a sort the tag list does not take");
}

/// [`catalog::app`], plus user 2, who reaches library 1 with `user-token`; each has a playlist
/// called Road Trip of tracks 1001 and 1002, and the owner Liked Songs, of track 1003. Gives
/// the owner's Road Trip and Liked Songs IDs.
async fn app_with_playlists() -> (tempfile::TempDir, Router, String, String) {
    let (temp, _db, app) = app_with_catalog().await;
    {
        let conn = conn(&temp);
        add_user(&conn, 2, "user");
        add_device(&conn, 2, 2, "user-token");
        access(&conn, 2, 1).unwrap();
    }
    let uri = "/api/v1/libraries/1/playlists";
    let items = json!([{ "type": "track", "id": "1001" }, { "type": "track", "id": "1002" }]);
    let mut ids = Vec::new();
    for token in [TOKEN, "user-token"] {
        let body = json!({ "title": "Road Trip", "items": items });
        let (status, made) = call(&app, token, "POST", uri, Some(body)).await;
        assert_eq!(status, StatusCode::CREATED, "{made}");
        ids.push(made["id"].as_str().unwrap().to_owned());
    }
    let like = "/api/v1/libraries/1/tracks/1003/like";
    assert_eq!(send(app.clone(), "PUT", like).await.0, StatusCode::NO_CONTENT);
    let (_, all) = json(&app, &format!("{uri}?limit=100")).await;
    let liked = all["items"].as_array().unwrap().iter().find(|p| p["kind"] == "liked").unwrap();
    (temp, app, ids[0].clone(), liked["id"].as_str().unwrap().to_owned())
}

/// The playlists section's playlist IDs, of a search for `q` by the holder of `token`.
async fn playlists_found(app: &Router, token: &str, q: &str) -> Vec<String> {
    let uri = format!("/api/v1/libraries/1/search?q={q}&types=playlists");
    let (status, body) = call(app, token, "GET", &uri, None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let sections = body["sections"].as_array().unwrap();
    let items = sections.iter().flat_map(|section| section["items"].as_array().unwrap());
    items.map(|item| item["playlist"]["id"].as_str().unwrap().to_owned()).collect()
}

#[tokio::test]
async fn a_search_finds_the_callers_own_playlists_and_no_one_elses() {
    let (_temp, app, road, liked) = app_with_playlists().await;
    assert_eq!(playlists_found(&app, TOKEN, "road").await, std::slice::from_ref(&road));
    let (_, body) = json(&app, "/api/v1/libraries/1/search?q=road%20trip").await;
    assert_eq!(
        body["top"],
        json!({ "type": "playlist", "playlist": listed(&app, "playlists", &road).await })
    );
    assert_eq!(playlists_found(&app, TOKEN, "liked").await, [liked]);

    // User 2 finds theirs alone, though it is named the same, and has no Liked Songs to find.
    let theirs = playlists_found(&app, "user-token", "road").await;
    assert_eq!(theirs.len(), 1);
    assert_ne!(theirs, [road]);
    assert!(playlists_found(&app, "user-token", "liked").await.is_empty());
}

#[tokio::test]
async fn a_playlist_is_found_as_its_list_shows_it() {
    let (_temp, app, road, _) = app_with_playlists().await;
    let hide = "/api/v1/libraries/1/tracks/1001/hidden";
    assert_eq!(send(app.clone(), "PUT", hide).await.0, StatusCode::NO_CONTENT);
    let (_, body) = json(&app, "/api/v1/libraries/1/search?q=road&types=playlists").await;
    let listed = listed(&app, "playlists", &road).await;
    assert_eq!(body["sections"][0]["items"][0], json!({ "type": "playlist", "playlist": listed }));
    assert_eq!(listed["trackCount"], 1, "less the track hidden");
}

#[tokio::test]
async fn the_playlists_section_pages_through_the_callers_playlists() {
    let (_temp, app, road, liked) = app_with_playlists().await;
    let uri = "/api/v1/libraries/1/playlists";
    let body = json!({ "title": "Road Songs" });
    let (status, _) = call(&app, TOKEN, "POST", uri, Some(body)).await;
    assert_eq!(status, StatusCode::CREATED);
    let base = "/api/v1/libraries/1/search/playlists?q=road";
    // As good a match each, so by name: Road Songs, then Road Trip.
    let (_, first) = json(&app, &format!("{base}&limit=1")).await;
    assert_eq!(
        (&first["items"][0]["playlist"]["title"], &first["total"]),
        (&json!("Road Songs"), &json!(2))
    );
    let cursor = first["nextCursor"].as_str().unwrap();
    let (_, rest) = json(&app, &format!("{base}&limit=1&cursor={cursor}")).await;
    assert_eq!(
        (&rest["items"][0]["playlist"]["id"], &rest["nextCursor"]),
        (&json!(road), &Value::Null)
    );
    let (_, found) = json(&app, "/api/v1/libraries/1/search/playlists?q=liked").await;
    assert_eq!(found["items"][0]["playlist"]["id"], json!(liked));

    // Sorted as the playlist list sorts them: Road Trip was made first.
    let titles = async |query: &str| {
        let (status, body) = json(&app, &format!("{base}&{query}")).await;
        assert_eq!(status, StatusCode::OK, "{query}: {body}");
        let items = body["items"].as_array().unwrap();
        let titles = items.iter().map(|item| item["playlist"]["title"].as_str().unwrap());
        titles.map(str::to_owned).collect::<Vec<_>>()
    };
    assert_eq!(titles("sort=name").await, ["Road Songs", "Road Trip"]);
    assert_eq!(titles("sort=name&order=desc").await, ["Road Trip", "Road Songs"]);
    assert_eq!(titles("sort=created").await, ["Road Trip", "Road Songs"]);
    let (status, _, _) = send(app.clone(), "GET", &format!("{base}&sort=album")).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "a sort the playlist list does not take");
}

/// [`app_with_lullabies`], plus the album Lullabies (105), owned by artist 11, of Lullaby F and G
/// (1106, 1107) by them; Rock on Lullaby A and F; and the owner's playlist of Lullaby B and G,
/// whose ID it gives, once the index holds the new names.
async fn app_with_containers() -> (tempfile::TempDir, Arc<Database>, Router, String) {
    let (temp, db, app) = app_with_lullabies().await;
    db.write(|tx| {
        Album { title: Some("Lullabies".into()), ..Album::new(105, 1) }.insert(tx)?;
        album_artist(tx, 1, 105, 11)?;
        for (id, letter) in [(1106, "F"), (1107, "G")] {
            Track { album: 105, ..titled(id, &format!("Lullaby {letter}")) }.insert(tx)?;
            track_artist(tx, 1, id, 0, 11, "Radiohead")?;
        }
        tx.execute_batch(
            "INSERT INTO track_tags (library_id, track_id, tag_id, tag_name)
             VALUES (1, 1101, 30, 'Rock'), (1, 1106, 30, 'Rock');",
        )
    })
    .await
    .unwrap();
    let body = json!({ "title": "Night", "items": [
        { "type": "track", "id": "1102" }, { "type": "track", "id": "1107" }
    ] });
    let (status, made) =
        call(&app, TOKEN, "POST", "/api/v1/libraries/1/playlists", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{made}");
    eventually("the index holds the new names", async || {
        let (_, body) = json(&app, "/api/v1/libraries/1/search?q=lullaby%20g").await;
        (sections(&body).first().is_some_and(|(_, ids)| ids == &["1107"])).then_some(())
    })
    .await;
    (temp, db, app, made["id"].as_str().unwrap().to_owned())
}

/// Each section of a search for `q` within `within`, as its type and IDs.
async fn within(app: &Router, q: &str, within: &str) -> Vec<(String, Vec<String>)> {
    let uri = format!("/api/v1/libraries/1/search?q={q}&within={within}&sectionLimit=50");
    let (status, body) = json(app, &uri).await;
    assert_eq!(status, StatusCode::OK, "{within}: {body}");
    sections(&body)
}

/// Owned IDs, for comparing with [`sections`].
fn strings(ids: &[&str]) -> Vec<String> {
    ids.iter().map(|&id| id.to_owned()).collect()
}

#[tokio::test]
async fn a_search_narrows_to_what_a_container_holds() {
    let (_temp, _db, app, night) = app_with_containers().await;
    let tracks = |ids: &[&str]| ("tracks".to_owned(), strings(ids));
    let albums = |ids: &[&str]| ("albums".to_owned(), strings(ids));
    // Unnarrowed, the album Lullabies is found as well as every lullaby.
    let (_, body) = json(&app, "/api/v1/libraries/1/search?q=lullaby&sectionLimit=50").await;
    assert!(sections(&body).contains(&albums(&["105"])), "{body}");

    // An album holds only its tracks, so not even itself is found.
    assert_eq!(
        within(&app, "lullaby", "album:101").await,
        [tracks(&["1101", "1102", "1103", "1104", "1105"])]
    );
    assert_eq!(within(&app, "lullaby", "album:105").await, [tracks(&["1106", "1107"])]);
    // An artist holds the tracks and albums credited to them.
    assert_eq!(
        within(&app, "lullaby", "artist:11").await,
        [tracks(&["1106", "1107"]), albums(&["105"])]
    );
    // A playlist holds its tracks.
    let playlist = format!("playlist:{night}");
    assert_eq!(within(&app, "lullaby", &playlist).await, [tracks(&["1102", "1107"])]);
    // A tag holds the tracks, albums and artists that carry it.
    assert_eq!(
        within(&app, "lullaby", "tag:30").await,
        [tracks(&["1101", "1106"]), albums(&["105"])]
    );
    let artists = |ids: &[&str]| ("artists".to_owned(), strings(ids));
    assert_eq!(within(&app, "radiohead", "tag:30").await, [artists(&["11"])]);
    // Narrowing composes with the type and the tags.
    let (_, body) =
        json(&app, "/api/v1/libraries/1/search?q=lullaby&within=artist:11&types=albums").await;
    assert_eq!(sections(&body), [albums(&["105"])]);
    let (_, body) =
        json(&app, "/api/v1/libraries/1/search?q=lullaby&within=album:105&tagAny=30").await;
    assert_eq!(sections(&body), [tracks(&["1106"])]);
}

#[tokio::test]
async fn a_container_holds_nothing_the_caller_reaches_it_by_only_through_hidden_songs() {
    let (_temp, _db, app, _) = app_with_containers().await;
    let hide = async |track: i64| {
        let uri = format!("/api/v1/libraries/1/tracks/{track}/hidden");
        assert_eq!(send(app.clone(), "PUT", &uri).await.0, StatusCode::NO_CONTENT);
    };
    let tagged = async |q: &str| {
        let uri = format!("/api/v1/libraries/1/search?q={q}&tagAny=30&sectionLimit=50");
        sections(&json(&app, &uri).await.1)
    };
    // Lullaby F alone brings Rock to the album Lullabies and to Radiohead, as the filter by Rock
    // also says.
    hide(1106).await;
    assert_eq!(
        within(&app, "lullaby", "tag:30").await,
        [("tracks".to_owned(), strings(&["1101"]))]
    );
    assert_eq!(within(&app, "radiohead", "tag:30").await, []);
    for q in ["lullaby", "radiohead"] {
        assert_eq!(within(&app, q, "tag:30").await, tagged(q).await, "{q}");
    }

    // Bonus alone credits Radiohead on Abbey Road, as their list of appearances also says.
    assert_eq!(
        within(&app, "abbey", "artist:11").await,
        [("albums".to_owned(), strings(&["101"]))]
    );
    hide(1004).await;
    assert_eq!(within(&app, "abbey", "artist:11").await, []);
    let (_, featured) =
        json(&app, "/api/v1/libraries/1/albums?artistId=11&artistCredit=featured").await;
    assert_eq!(featured["items"], json!([]));
}

#[tokio::test]
async fn a_section_narrows_to_a_container_a_page_at_a_time() {
    let (_temp, _db, app, _) = app_with_containers().await;
    let base = "/api/v1/libraries/1/search/tracks?q=lullaby&within=album:101";
    let (_, first) = json(&app, &format!("{base}&limit=2")).await;
    assert_eq!((track_ids(&first), &first["total"]), (strings(&["1101", "1102"]), &json!(5)));
    let (_, sorted) = json(&app, &format!("{base}&sort=name&order=desc&limit=2")).await;
    assert_eq!(track_ids(&sorted), ["1105", "1104"]);
    let (_, tags) =
        json(&app, "/api/v1/libraries/1/search/tags?q=rock&tagType=genre&within=album:101").await;
    assert_eq!(tags["total"], 0, "an album holds no tags");
}

#[tokio::test]
async fn a_container_out_of_reach_is_not_found() {
    let (temp, _db, app, night) = app_with_containers().await;
    {
        let conn = conn(&temp);
        add_user(&conn, 2, "user");
        add_device(&conn, 2, 2, "user-token");
        access(&conn, 2, 1).unwrap();
    }
    let search = |token: &'static str, within: String| {
        let app = app.clone();
        async move {
            let uri = format!("/api/v1/libraries/1/search?q=lullaby&within={within}");
            call(&app, token, "GET", &uri, None).await.0
        }
    };
    // Another account's playlist, and things the library does not hold.
    assert_eq!(search("user-token", format!("playlist:{night}")).await, StatusCode::NOT_FOUND);
    for missing in ["album:999", "artist:999", "tag:999", "playlist:999", "album:201", "album:nope"]
    {
        assert_eq!(search(TOKEN, missing.to_owned()).await, StatusCode::NOT_FOUND, "{missing}");
    }
    for malformed in ["song:1101", "album", "1101"] {
        let status = search(TOKEN, malformed.to_owned()).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{malformed}");
    }
    // An album, artist or tag every track of which the caller hid is out of their reach: the
    // album Lullabies, the unknown artist of untitled, and Rock, on Come Together and Lullaby A
    // and F.
    let reached = ["album:105", "artist:13", "tag:30"];
    for within in reached {
        assert_eq!(search(TOKEN, within.to_owned()).await, StatusCode::OK, "{within}");
    }
    for track in [1106, 1107, 1006, 1001, 1101] {
        let uri = format!("/api/v1/libraries/1/tracks/{track}/hidden");
        assert_eq!(send(app.clone(), "PUT", &uri).await.0, StatusCode::NO_CONTENT);
    }
    for within in reached {
        assert_eq!(search(TOKEN, within.to_owned()).await, StatusCode::NOT_FOUND, "{within}");
        let section = format!("/api/v1/libraries/1/search/tracks?q=lullaby&within={within}");
        assert_eq!(send(app.clone(), "GET", &section).await.0, StatusCode::NOT_FOUND, "{within}");
    }
}

/// What a search for `q` by the holder of `token` in library `library` nearly found, having found
/// nothing.
async fn near_misses(app: &Router, token: &str, library: i64, q: &str) -> Vec<String> {
    let uri = format!("/api/v1/libraries/{library}/search?q={}", q.replace(' ', "%20"));
    let (status, body) = call(app, token, "GET", &uri, None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let misses = body["nearMisses"].as_array().unwrap();
    if !misses.is_empty() {
        assert_eq!(body["sections"], json!([]), "{q}: only when nothing was found");
    }
    misses.iter().map(|miss| miss.as_str().unwrap().to_owned()).collect()
}

#[tokio::test]
async fn a_search_that_finds_nothing_offers_what_it_nearly_found() {
    let (_temp, _db, app) = app_with_catalog().await;
    // A wrong first letter, and a word the name lacks.
    assert_eq!(near_misses(&app, TOKEN, 1, "bome together").await, ["Come Together"]);
    assert_eq!(near_misses(&app, TOKEN, 1, "abbey road live").await, ["Abbey Road"]);
    // Found, there is nothing to offer.
    assert_eq!(near_misses(&app, TOKEN, 1, "come together").await, Vec::<String>::new());
    // Nothing near anything, and a library with no music, offer nothing.
    assert_eq!(near_misses(&app, TOKEN, 1, "qqqqqqqq").await, Vec::<String>::new());
    assert_eq!(near_misses(&app, TOKEN, 3, "bome together").await, Vec::<String>::new());
}

#[tokio::test]
async fn a_section_that_finds_nothing_offers_what_it_nearly_found_of_its_own() {
    let (_temp, _db, app) = app_with_catalog().await;
    let near = async |uri: &str| {
        let (status, body) = json(&app, &format!("/api/v1/libraries/1/search/{uri}")).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body["nearMisses"].clone()
    };
    assert_eq!(near("albums?q=abbey%20boad").await, json!(["Abbey Road"]));
    // Of the section alone: Come Together is a song, and the sorted songs offer it too.
    assert_eq!(near("albums?q=bome%20together").await, json!([]));
    assert_eq!(near("tracks?q=bome%20together").await, json!(["Come Together"]));
    assert_eq!(near("tracks?q=bome%20together&sort=name").await, json!(["Come Together"]));
    // A tags section, of its type of tag alone: Rock is a genre.
    assert_eq!(near("tags?q=bock&tagType=genre").await, json!(["Rock"]));
    let moods = near("tags?q=bock&tagType=mood").await;
    assert!(!moods.as_array().unwrap().contains(&json!("Rock")), "{moods}");
    // Found, there is nothing to offer.
    assert_eq!(near("albums?q=abbey").await, json!([]));
}

#[tokio::test]
async fn a_type_of_tag_is_kept_to_before_the_nearest_are_chosen() {
    let (_temp, _db, app) = app_with_tags().await;
    // Punk Rock, a genre, matches both words; Punk, a mood, leaves `rock` unmatched, and is still
    // the nearest mood.
    let near = async |tag_type: &str| {
        let uri = format!("/api/v1/libraries/1/search?q=qunk%20rock&types=tags&tagType={tag_type}");
        json(&app, &uri).await.1["nearMisses"].clone()
    };
    assert_eq!(near("mood").await, json!(["Punk"]));
    assert_eq!(near("genre").await, json!(["Punk Rock"]));
}

#[tokio::test]
async fn a_near_miss_is_only_what_the_search_could_have_found() {
    let (temp, _db, app) = app_with_catalog().await;
    {
        let conn = conn(&temp);
        add_user(&conn, 2, "user");
        add_device(&conn, 2, 2, "user-token");
        access(&conn, 2, 1).unwrap();
    }
    let body = json!({ "title": "Road Trip" });
    let (status, _) = call(&app, TOKEN, "POST", "/api/v1/libraries/1/playlists", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(near_misses(&app, TOKEN, 1, "boad trip").await, ["Road Trip"]);
    let theirs = near_misses(&app, "user-token", 1, "boad trip").await;
    assert!(!theirs.contains(&"Road Trip".to_owned()), "another's playlist: {theirs:?}");

    // Narrowed to Kid A, which Come Together is not on.
    let uri = "/api/v1/libraries/1/search?q=bome%20together&within=album:102";
    let (_, body) = json(&app, uri).await;
    assert_eq!(body["nearMisses"], json!([]));
    // A type of tag keeps to that type: Rock is a genre.
    let (_, body) = json(&app, "/api/v1/libraries/1/search?q=bock&types=tags&tagType=mood").await;
    assert!(!body["nearMisses"].as_array().unwrap().contains(&json!("Rock")), "{body}");
    let (_, body) = json(&app, "/api/v1/libraries/1/search?q=bock&types=tags&tagType=genre").await;
    assert_eq!(body["nearMisses"], json!(["Rock"]));

    // Hidden, Come Together is no longer near anything.
    let hide = "/api/v1/libraries/1/tracks/1001/hidden";
    assert_eq!(send(app.clone(), "PUT", hide).await.0, StatusCode::NO_CONTENT);
    assert!(
        !near_misses(&app, TOKEN, 1, "bome together").await.contains(&"Come Together".to_owned())
    );
}
