use std::sync::Arc;

use axum::Router;
use axum::http::StatusCode;
use serde_json::{Value, json};

use crate::api::testing::{TOKEN, add_device, add_user, app, call, conn, json};
use crate::db::Database;
use crate::db::duplicates;
use crate::db::testing::{Album, Track, access, library};

const URI: &str = "/api/v1/admin/libraries/1/duplicates";

/// The API with two libraries, and each one's report recomputed. Library 1 holds tracks 1 to 8 on
/// albums 101 to 104, two each: the pairs 1-2 and 3-4 are the same audio (`sameAudio`), and 5-6
/// and 7-8 have the same tags (`sameTags`). Library 2 holds tracks 21 and 22, the same audio.
/// So library 1's report is four groups, two of each of two kinds. The owner is logged in with
/// [`TOKEN`], and user 2, who reaches library 1, with `user-token`.
async fn reported() -> (tempfile::TempDir, Arc<Database>, Router) {
    let (temp, db, app) = app("");
    let conn = conn(&temp);
    add_user(&conn, 2, "user");
    add_device(&conn, 2, 2, "user-token");
    drop(conn);
    db.write(|tx| {
        library(tx, 1, "Music", "/music")?;
        library(tx, 2, "Other", "/other")?;
        access(tx, 2, 1)?;
        for album in [101, 102, 103, 104] {
            Album::new(album, 1).insert(tx)?;
        }
        Album::new(201, 2).insert(tx)?;
        let audio = |key: u8| vec![key; 16];
        // (track, library, album, title, audio key)
        let tracks: [(i64, i64, i64, &str, Option<u8>); 10] = [
            (1, 1, 101, "One", Some(1)),
            (2, 1, 101, "Two", Some(1)),
            (3, 1, 102, "Three", Some(2)),
            (4, 1, 102, "Four", Some(2)),
            (5, 1, 103, "Same", None),
            (6, 1, 103, "Same", None),
            (7, 1, 104, "Alike", None),
            (8, 1, 104, "Alike", None),
            (21, 2, 201, "Secret", Some(3)),
            (22, 2, 201, "Secret copy", Some(3)),
        ];
        for (id, lib, album, title, key) in tracks {
            let track = Track {
                title: title.to_owned(),
                path: format!("Album {album}/{id}.flac"),
                track_number: Some(1),
                sort_key: title.to_lowercase().into_bytes(),
                ..Track::new(id, lib, album)
            };
            track.insert(tx)?;
            if let Some(key) = key {
                tx.execute(
                    "UPDATE tracks SET audio_key = ?2, audio_key_version = 1 WHERE id = ?1",
                    rusqlite::params![id, audio(key)],
                )?;
            }
        }
        Ok(())
    })
    .await
    .unwrap();
    for lib in [1, 2] {
        recompute(&db, lib).await;
    }
    (temp, db, app)
}

/// Recomputes library `lib`'s report, off the async threads.
async fn recompute(db: &Arc<Database>, lib: i64) {
    let db = db.clone();
    let report = tokio::task::spawn_blocking(move || duplicates::recompute(&db, lib, &|| false))
        .await
        .unwrap()
        .unwrap();
    assert!(!report.stopped());
}

/// Pages through the report at `limit` a page, with `query` added to each request, and returns
/// every page.
async fn pages(app: &Router, limit: usize, query: &str) -> Vec<Value> {
    let mut pages = Vec::new();
    let mut cursor = None::<String>;
    loop {
        let after = cursor.map(|c| format!("&cursor={c}")).unwrap_or_default();
        let (status, page) =
            call(app, TOKEN, "GET", &format!("{URI}?limit={limit}{query}{after}"), None).await;
        assert_eq!(status, StatusCode::OK, "{page}");
        assert!(page["items"].as_array().unwrap().len() <= limit, "{page}");
        cursor = page["nextCursor"].as_str().map(str::to_owned);
        pages.push(page);
        if cursor.is_none() {
            return pages;
        }
    }
}

/// The groups of `pages` as `(kind, track IDs)`, in order.
fn groups(pages: &[Value]) -> Vec<(String, Vec<String>)> {
    pages
        .iter()
        .flat_map(|page| page["items"].as_array().unwrap())
        .map(|group| {
            let ids = group["tracks"].as_array().unwrap().iter();
            let ids = ids.map(|member| member["track"]["id"].as_str().unwrap().to_owned());
            (group["kind"].as_str().unwrap().to_owned(), ids.collect())
        })
        .collect()
}

fn group(kind: &str, ids: &[&str]) -> (String, Vec<String>) {
    (kind.to_owned(), ids.iter().map(|id| (*id).to_owned()).collect())
}

#[tokio::test]
async fn an_admin_reads_the_report() {
    let (_temp, _db, app) = reported().await;
    // One page, with no next page: the kinds in order, each kind's groups by rising ID. Which
    // pair a recompute gives the lower ID is its own, so it is read here, and every other read is
    // held to it.
    let (status, all) = json(&app, URI).await;
    assert_eq!(status, StatusCode::OK, "{all}");
    assert_eq!(all["nextCursor"], Value::Null);
    let expected = groups(std::slice::from_ref(&all));
    let mut sorted = expected.clone();
    sorted.sort();
    let mut want = vec![
        group("sameAudio", &["1", "2"]),
        group("sameAudio", &["3", "4"]),
        group("sameTags", &["5", "6"]),
        group("sameTags", &["7", "8"]),
    ];
    want.sort();
    assert_eq!(sorted, want);
    assert_eq!(expected[0].0, "sameAudio");
    assert_eq!(expected[3].0, "sameTags");
    let ids: Vec<i64> = all["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|g| g["id"].as_str().unwrap().parse().unwrap())
        .collect();
    assert!(ids[0] < ids[1] && ids[2] < ids[3], "{ids:?}");
    let items = all["items"].as_array().unwrap();
    let first = items.iter().find(|g| g["tracks"][0]["track"]["id"] == "1").unwrap();
    assert!(first["id"].is_string(), "{first}");
    assert_eq!(first["tracks"][0]["track"]["title"], "One");
    assert_eq!(first["tracks"][0]["track"]["audio"]["codec"], "flac");
    assert_eq!(first["tracks"][0]["path"], "Album 101/1.flac");

    // Any page size gives the same groups in the same order, across the kind boundary, and a
    // page that ends a kind early still ends where the kind changes.
    for limit in [1, 2, 3, 4, 5] {
        let pages = pages(&app, limit, "").await;
        assert_eq!(groups(&pages), expected, "limit {limit}");
        let pages_needed = expected.len().div_ceil(limit);
        assert_eq!(pages.len(), pages_needed, "limit {limit}: a full last page ends the list");
    }

    // A kind keeps only its own groups, paged the same.
    for (kind, want) in [("sameAudio", &expected[..2]), ("sameTags", &expected[2..])] {
        for limit in [1, 2, 3] {
            let pages = pages(&app, limit, &format!("&kind={kind}")).await;
            assert_eq!(groups(&pages), want, "{kind}, limit {limit}");
        }
    }
    let (status, none) = json(&app, &format!("{URI}?kind=albumTwice")).await;
    assert_eq!(
        (status, &none["items"], &none["nextCursor"]),
        (StatusCode::OK, &json!([]), &Value::Null)
    );

    // Parameters the list does not take, and ones out of bounds, are 422.
    for query in ["kind=sameThing", "limit=0", "limit=1001", "cursor=nope", "sort=kind", "cursor="]
    {
        let (status, problem) = json(&app, &format!("{URI}?{query}")).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{query}: {problem}");
        assert_eq!(problem["code"], "validation_failed", "{query}");
    }
}

#[tokio::test]
async fn a_cursor_from_a_replaced_run_is_gone() {
    let (_temp, db, app) = reported().await;
    let (_, first) = json(&app, &format!("{URI}?limit=1")).await;
    let cursor = first["nextCursor"].as_str().unwrap();
    recompute(&db, 1).await;
    let (status, problem) = json(&app, &format!("{URI}?limit=1&cursor={cursor}")).await;
    assert_eq!(status, StatusCode::GONE, "{problem}");
    assert_eq!(problem["code"], "cursor_expired");
    assert!(problem["detail"].is_string(), "{problem}");

    // Starting again reads the new report whole.
    let pages = pages(&app, 1, "").await;
    assert_eq!(groups(&pages).len(), 4);
}

#[tokio::test]
async fn a_library_with_no_report_has_no_groups() {
    let (_temp, db, app) = reported().await;
    db.write(|tx| library(tx, 3, "Fresh", "/fresh")).await.unwrap();
    let (status, page) = json(&app, "/api/v1/admin/libraries/3/duplicates").await;
    assert_eq!(
        (status, &page["items"], &page["nextCursor"]),
        (StatusCode::OK, &json!([]), &Value::Null)
    );
}

#[tokio::test]
async fn the_report_is_for_admins_of_a_real_library() {
    let (_temp, _db, app) = reported().await;

    // A user who reaches the library is refused by the admin gate, with or without parameters.
    for uri in [URI.to_owned(), format!("{URI}?kind=sameAudio&limit=1")] {
        let (status, problem) = call(&app, "user-token", "GET", &uri, None).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{problem}");
        assert_eq!(problem["code"], "forbidden");
    }
    // No token is 401.
    let (status, _) = call(&app, "nobody", "GET", URI, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // A library that does not exist, or whose ID is not one, is 404 for the owner.
    for id in ["9", "0", "x"] {
        let (status, problem) =
            json(&app, &format!("/api/v1/admin/libraries/{id}/duplicates")).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{id}: {problem}");
        assert_eq!(
            (&problem["code"], &problem["status"], &problem["title"]),
            (&json!("not_found"), &json!(404), &json!("Not Found")),
            "{id}: {problem}"
        );
        assert!(problem.get("detail").is_none(), "{problem}");
    }
}

#[tokio::test]
async fn the_report_keeps_libraries_apart() {
    let (_temp, _db, app) = reported().await;
    let uri2 = "/api/v1/admin/libraries/2/duplicates";

    let (_, one) = json(&app, URI).await;
    let (_, two) = json(&app, uri2).await;
    assert_eq!(groups(std::slice::from_ref(&two)), [group("sameAudio", &["21", "22"])]);
    assert!(!one.to_string().contains("Secret"), "{one}");
    assert!(!two.to_string().contains("\"One\""), "{two}");

    let (_, other) = json(&app, &format!("{uri2}?limit=1")).await;
    let group_of_two = other["items"][0]["id"].as_str().unwrap().to_owned();
    // A cursor naming library 2's group, with library 1's run, still pages only library 1.
    let (_, first) = json(&app, &format!("{URI}?limit=1")).await;
    let run = {
        let cursor = first["nextCursor"].as_str().unwrap();
        super::decode(cursor).unwrap().run
    };
    let forged = super::encode(crate::db::duplicates::Cursor {
        run,
        kind: crate::db::duplicates::Kind::SameAudio,
        group: group_of_two.parse().unwrap(),
    });
    let (status, page) = json(&app, &format!("{URI}?cursor={forged}")).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert!(!page.to_string().contains("Secret"), "{page}");
    assert!(
        groups(&[page]).iter().all(|(_, tracks)| tracks.iter().all(|id| id != "21" && id != "22"))
    );
}

#[tokio::test]
async fn paths_are_relative() {
    let (temp, _db, app) = reported().await;
    let mut bodies = Vec::new();
    for uri in [URI, "/api/v1/admin/libraries/2/duplicates", &format!("{URI}?limit=1")] {
        let (_, body) = json(&app, uri).await;
        bodies.push(body.to_string());
    }
    let temp = temp.path().to_string_lossy().into_owned();
    for body in &bodies {
        for root in ["/music", "/other", temp.as_str(), "\\\\"] {
            assert!(!body.contains(root), "{root} in {body}");
        }
        assert!(!body.contains("\"path\":\"/"), "an absolute path in {body}");
        assert!(!body.contains("rootId") && !body.contains("root"), "a root in {body}");
    }
    let (_, page) = json(&app, URI).await;
    for group in page["items"].as_array().unwrap() {
        for member in group["tracks"].as_array().unwrap() {
            let path = member["path"].as_str().unwrap();
            assert!(path.starts_with("Album ") && path.ends_with(".flac"), "{path}");
        }
    }
}
