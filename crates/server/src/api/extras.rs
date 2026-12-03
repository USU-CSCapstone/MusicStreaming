//! Lyrics and waveforms for many tracks at once: `getTrackExtras` (`api/openapi.yaml`).

use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use jewelcase_scanner::SyncedLine;
use serde::{Deserialize, Serialize};

use super::extract::Query;
use super::lyrics::Lyrics;
use super::scope::Scope;
use super::waveform::Waveform;
use super::{AnyId, Id, Problem};
use crate::db::{self, Database};

/// The most `ids` one request may name, as `listTracks` allows.
const MAX_IDS: usize = 100;

/// The query: comma-separated track IDs, as the spec's `ids` says.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExtrasQuery {
    ids: String,
}

/// An item of the spec's `TrackExtrasPage`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TrackExtras {
    track_id: Id,
    extras_rev: i64,
    lyrics: Lyrics,
    waveform: Option<Waveform>,
}

/// The spec's `TrackExtrasPage`.
#[derive(Serialize)]
pub struct TrackExtrasPage {
    items: Vec<TrackExtras>,
}

/// A track's row as read: its ID, `extras_rev`, and the stored lyrics and waveform columns.
type Row = (i64, i64, Option<String>, Option<db::Json<Vec<SyncedLine>>>, Option<Vec<u8>>);

/// `getTrackExtras`: the lyrics, waveform and `extras_rev` of the library's tracks that `ids`
/// names, in the order named, each track once. An ID that is malformed, unknown, or in another
/// library is left out. More than [`MAX_IDS`] IDs is `422`.
pub async fn get(
    State(db): State<Arc<Database>>,
    Scope { library, .. }: Scope,
    Query(query): Query<ExtrasQuery>,
) -> Result<Json<TrackExtrasPage>, Problem> {
    if query.ids.split(',').count() > MAX_IDS {
        return Err(Problem::invalid(format!("ids names at most {MAX_IDS} tracks")));
    }
    let mut ids: Vec<i64> = Vec::new();
    for id in query.ids.split(',').filter_map(|id| AnyId::from(id).0) {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    let rows: Vec<Row> = db
        .read(move |conn| {
            db::by_ids(
                conn,
                &["t.id", "t.extras_rev", "l.plain", "l.synced", "w.data"],
                "tracks t",
                "LEFT JOIN track_lyrics l ON l.track_id = t.id \
                 LEFT JOIN track_waveforms w ON w.track_id = t.id",
                library,
                &ids,
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
            )
        })
        .await?;
    let items = rows
        .into_iter()
        .map(|(id, extras_rev, plain, synced, blob)| TrackExtras {
            track_id: Id(id),
            extras_rev,
            lyrics: Lyrics::from_columns(plain, synced),
            waveform: Waveform::from_blob(blob.as_deref()),
        })
        .collect();
    Ok(Json(TrackExtrasPage { items }))
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use serde_json::{Value, json};

    use super::super::testing::{add_device, add_user, app_with_tracks, call, conn, respond, send};
    use crate::db::testing::Track;
    use crate::db::waveform;

    /// `uri`'s JSON body, which must be `200`, as the owner.
    async fn ok(app: &axum::Router, uri: &str) -> Value {
        let (status, _, body) = send(app.clone(), "GET", uri).await;
        assert_eq!(status, StatusCode::OK, "{uri}");
        serde_json::from_slice(&body).unwrap()
    }

    /// Library 1 with track 1 synced with a waveform, track 2 plain with a waveform this server
    /// cannot read, and track 4 with neither, at extras revisions 7, 8 and 10.
    async fn app_with_extras() -> (tempfile::TempDir, axum::Router) {
        let (temp, db, app) = app_with_tracks().await;
        let blob = waveform::encode(&[[175; 4], [243; 4]].concat());
        db.write(move |tx| {
            Track { title: "A".into(), sort_key: b"a".to_vec(), ..Track::new(4, 1, 101) }
                .insert(tx)?;
            tx.execute_batch(
                r#"INSERT INTO track_lyrics (library_id, track_id, plain, synced) VALUES
                       (1, 1, NULL, '[{"startMs":1000,"text":"Hello"}]'),
                       (1, 2, 'Hello', NULL);
                   INSERT INTO track_waveforms (library_id, track_id, data) VALUES (1, 2, x'09');
                   UPDATE tracks SET extras_rev = id + 6 WHERE id IN (1, 2, 4);"#,
            )?;
            tx.execute(
                "INSERT INTO track_waveforms (library_id, track_id, data) VALUES (1, 1, ?1)",
                [blob],
            )
        })
        .await
        .unwrap();
        (temp, app)
    }

    #[tokio::test]
    async fn each_item_is_what_the_single_endpoints_answer() {
        let (_temp, app) = app_with_extras().await;
        let page = ok(&app, "/api/v1/libraries/1/track-extras?ids=1,2,4").await;
        let items = page["items"].as_array().unwrap();
        assert_eq!(items.len(), 3);
        for (item, (track, rev)) in items.iter().zip([(1, 7), (2, 8), (4, 10)]) {
            let single = format!("/api/v1/libraries/1/tracks/{track}");
            assert_eq!(item["trackId"], track.to_string());
            assert_eq!(item["extrasRev"], rev);
            assert_eq!(item["lyrics"], ok(&app, &format!("{single}/lyrics")).await);
            let (status, _, body) = send(app.clone(), "GET", &format!("{single}/waveform")).await;
            let expected = match status {
                StatusCode::OK => serde_json::from_slice(&body).unwrap(),
                _ => Value::Null,
            };
            assert_eq!(item["waveform"], expected, "track {track}");
        }
        assert_eq!(items[0]["lyrics"]["kind"], "synced");
        assert_eq!(items[1]["lyrics"]["kind"], "plain");
        assert_eq!(items[2]["lyrics"]["kind"], "none");
        assert_eq!(items[0]["waveform"]["pointCount"], 8);
        assert_eq!(items[1]["waveform"], Value::Null);
        assert_eq!(items[2]["waveform"], Value::Null);
    }

    #[tokio::test]
    async fn the_order_is_kept_and_unusable_ids_are_dropped() {
        let (_temp, app) = app_with_extras().await;
        let uri = "/api/v1/libraries/1/track-extras?ids=4,3,x,404,-1,01,,2,4,1";
        let page = ok(&app, uri).await;
        let ids: Vec<_> = page["items"].as_array().unwrap().iter().map(|i| &i["trackId"]).collect();
        // Track 3 is in library 2, and track 4 named twice comes back once.
        assert_eq!(ids, ["4", "2", "1"]);
        assert_eq!(ok(&app, "/api/v1/libraries/1/track-extras?ids=").await, json!({ "items": [] }));
    }

    #[tokio::test]
    async fn a_hundred_ids_are_answered_and_more_are_refused() {
        let (_temp, app) = app_with_extras().await;
        let many = |count: usize| vec!["1"; count].join(",");
        let page = ok(&app, &format!("/api/v1/libraries/1/track-extras?ids={}", many(100))).await;
        assert_eq!(page["items"].as_array().unwrap().len(), 1);
        let uri = format!("/api/v1/libraries/1/track-extras?ids={}", many(101));
        let (status, body) = call(&app, super::super::testing::TOKEN, "GET", &uri, None).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(body["code"], "validation_failed");
        assert_eq!(body["detail"], "ids names at most 100 tracks");
        let (status, body) = call(
            &app,
            super::super::testing::TOKEN,
            "GET",
            "/api/v1/libraries/1/track-extras",
            None,
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(body["code"], "validation_failed");
        assert!(body["detail"].as_str().unwrap().contains("ids"), "{body}");
    }

    #[tokio::test]
    async fn only_the_callers_library_is_reachable() {
        let (temp, app) = app_with_extras().await;
        // Track 3 is library 2's: absent from library 1's answer.
        let page = ok(&app, "/api/v1/libraries/1/track-extras?ids=3,1").await;
        assert_eq!(page["items"].as_array().unwrap().len(), 1);
        assert_eq!(page["items"][0]["trackId"], "1");
        // A second account with no access to library 1 finds it as an unknown library.
        let conn = conn(&temp);
        add_user(&conn, 2, "user");
        add_device(&conn, 2, 2, "user2");
        for library in ["1", "404"] {
            let uri = format!("/api/v1/libraries/{library}/track-extras?ids=1");
            let (status, body) = call(&app, "user2", "GET", &uri, None).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
            assert_eq!(body["code"], "not_found", "{uri}");
        }
    }

    #[tokio::test]
    async fn unauthenticated_is_refused() {
        let (_temp, app) = app_with_extras().await;
        let request = Request::builder()
            .uri("/api/v1/libraries/1/track-extras?ids=1")
            .body(Body::empty())
            .unwrap();
        let (status, _, _) = respond(app, request).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }
}
