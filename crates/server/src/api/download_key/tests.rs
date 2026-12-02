//! `getDownloadKey` makes an account's key once, gives it only to that account while it is
//! active, and never changes it.

use std::collections::HashSet;

use axum::Router;
use axum::extract::State;
use axum::http::{HeaderMap, Request, StatusCode, header};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use rusqlite::Connection;
use serde_json::{Value, json};

use super::*;
use crate::api::password::hash_new;
use crate::api::scope::Caller;
use crate::api::testing::{
    TOKEN, add_device, add_user, app, call, conn, eventually, hold_next, respond, send_json,
};
use crate::db::Database;
use crate::db::testing::{User, mark_deleting};

const PASSWORD: &str = "correct horse battery staple";
const NEW: &str = "vqp-mfrk-ztlw";
const URI: &str = "/api/v1/me/download-key";

/// What every refusal as signed out is, with no `detail` as the gate's has none.
fn signed_out() -> Value {
    json!({ "type": "about:blank", "title": "Unauthorized", "status": 401, "code": "unauthenticated" })
}

/// The owner (user 1, [`TOKEN`]) with [`PASSWORD`]; user 2 with [`PASSWORD`], signed in on devices
/// 2 (`user-token`) and 3 (`phone-token`); and user 3 (`other-token`).
async fn accounts() -> (tempfile::TempDir, Arc<Database>, Router) {
    let (temp, db, app) = app("");
    let conn = conn(&temp);
    let password = hash_new(PASSWORD.to_owned(), Vec::new()).await.unwrap();
    conn.execute("UPDATE users SET password = ?1 WHERE id = 1", [&password]).unwrap();
    User { password, ..User::new(2, "user") }.insert(&conn).unwrap();
    add_user(&conn, 3, "user");
    add_device(&conn, 2, 2, "user-token");
    add_device(&conn, 2, 3, "phone-token");
    add_device(&conn, 3, 4, "other-token");
    (temp, db, app)
}

/// The status, headers and JSON body of `getDownloadKey` as `token`.
async fn fetch(app: &Router, token: &str) -> (StatusCode, HeaderMap, Value) {
    let request = Request::get(URI)
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .body(axum::body::Body::empty())
        .unwrap();
    let (status, headers, body) = respond(app.clone(), request).await;
    (status, headers, serde_json::from_slice(&body).unwrap())
}

/// The key `token`'s account is given, which must be 32 bytes in standard base64.
async fn key(app: &Router, token: &str) -> String {
    let (status, _, body) = fetch(app, token).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let key = body["key"].as_str().unwrap();
    assert_eq!(STANDARD.decode(key).unwrap().len(), 32);
    assert_eq!(body.as_object().unwrap().len(), 1);
    key.to_owned()
}

/// Account `user`'s stored key.
fn stored(conn: &Connection, user: i64) -> Option<Vec<u8>> {
    conn.query_row("SELECT download_key FROM users WHERE id = ?1", [user], |row| row.get(0))
        .unwrap()
}

/// Sets account `user`'s status through the admin route, as the owner.
async fn set_status(app: &Router, user: i64, status: &str) {
    let uri = format!("/api/v1/admin/users/{user}/status");
    let (code, body) = call(app, TOKEN, "PUT", &uri, Some(json!({ "status": status }))).await;
    assert_eq!(code, StatusCode::OK, "{body}");
}

/// Asserts that `token` is answered as signed out.
async fn refused(app: &Router, token: &str) {
    let (status, headers, body) = fetch(app, token).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(headers[header::WWW_AUTHENTICATE], "Bearer");
    assert_eq!(body, signed_out());
}

/// Logs in as `username` with `password` and returns the new device's token.
async fn login(app: &Router, username: &str, password: &str) -> String {
    let body = json!({
        "username": username,
        "password": password,
        "device": { "name": "Firefox on Linux", "type": "desktop" }
    });
    let (status, _, session) = send_json(app.clone(), "POST", "/api/v1/auth/login", &body).await;
    assert_eq!(status, StatusCode::OK, "{session}");
    session["token"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn each_account_gets_its_own_key_and_the_same_again() {
    let (temp, _db, app) = accounts().await;
    let conn = conn(&temp);

    let owner = key(&app, TOKEN).await;
    let user = key(&app, "user-token").await;
    let other = key(&app, "other-token").await;

    assert_eq!(HashSet::from([&owner, &user, &other]).len(), 3, "no key reaches another account");
    for (token, expected) in [(TOKEN, &owner), ("user-token", &user), ("other-token", &other)] {
        assert_eq!(&key(&app, token).await, expected);
    }
    assert_eq!(key(&app, "phone-token").await, user, "every device of an account");
    assert_eq!(STANDARD.encode(stored(&conn, 2).unwrap()), user);
    assert_eq!(STANDARD.encode(stored(&conn, 3).unwrap()), other);
}

#[tokio::test]
async fn no_account_has_a_key_until_it_asks() {
    let (temp, _db, app) = accounts().await;
    let conn = conn(&temp);
    assert_eq!(stored(&conn, 2), None);
    key(&app, "other-token").await;
    assert_eq!(stored(&conn, 2), None, "another account's request makes none");
}

#[tokio::test]
async fn a_request_with_no_credentials_is_signed_out() {
    let (_temp, _db, app) = accounts().await;
    let request = Request::get(URI).body(axum::body::Body::empty()).unwrap();
    let (status, _, body) = respond(app.clone(), request).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(serde_json::from_slice::<Value>(&body).unwrap(), signed_out());
    refused(&app, "unknown-token").await;
}

#[tokio::test]
async fn the_answer_is_never_stored() {
    let (_temp, _db, app) = accounts().await;
    let (_, headers, _) = fetch(&app, "user-token").await;
    assert_eq!(headers[header::CACHE_CONTROL], "no-store");
}

#[tokio::test]
async fn a_password_change_keeps_the_key() {
    let (_temp, _db, app) = accounts().await;
    let before = key(&app, "user-token").await;

    let body = json!({ "currentPassword": PASSWORD, "newPassword": NEW });
    let (status, _) = call(&app, "phone-token", "PUT", "/api/v1/me/password", Some(body)).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, problem) = call(&app, "user-token", "GET", URI, None).await;
    assert_eq!((status, &problem["code"]), (StatusCode::UNAUTHORIZED, &json!("session_revoked")));

    let again = login(&app, "user2", NEW).await;
    assert_eq!(key(&app, &again).await, before);
}

#[tokio::test]
async fn a_redeemed_reset_link_keeps_the_key() {
    let (_temp, _db, app) = accounts().await;
    let before = key(&app, "user-token").await;

    let uri = "/api/v1/admin/users/2/password-reset";
    let (status, issued) =
        call(&app, TOKEN, "POST", uri, Some(json!({ "password": PASSWORD }))).await;
    assert_eq!(status, StatusCode::CREATED, "{issued}");
    let body = json!({ "code": issued["code"], "password": NEW });
    let redeem = Request::post("/api/v1/auth/password-resets/redeem")
        .header(header::CONTENT_TYPE, "application/json")
        .body(axum::body::Body::from(body.to_string()))
        .unwrap();
    assert!(respond(app.clone(), redeem).await.0.is_success());
    refused_as_revoked(&app, "user-token").await;

    let again = login(&app, "user2", NEW).await;
    assert_eq!(key(&app, &again).await, before);
}

/// Asserts that `token`'s device was signed out.
async fn refused_as_revoked(app: &Router, token: &str) {
    let (status, problem) = call(app, token, "GET", URI, None).await;
    assert_eq!((status, &problem["code"]), (StatusCode::UNAUTHORIZED, &json!("session_revoked")));
}

#[tokio::test]
async fn two_first_requests_racing_get_the_one_key() {
    let (temp, db, app) = accounts().await;
    let conn = conn(&temp);

    // The first request's write is held after it stored a key; the second is sent once it is.
    let (held, release) = hold_next(&db, "AFTER UPDATE OF download_key ON users").await;
    let first = tokio::spawn({
        let app = app.clone();
        async move { fetch(&app, "user-token").await }
    });
    held.await.unwrap();
    let second = tokio::spawn({
        let app = app.clone();
        async move { fetch(&app, "phone-token").await }
    });
    drop(release);

    let (first, second) = (first.await.unwrap().2, second.await.unwrap().2);
    assert_eq!(first, second);
    assert_eq!(STANDARD.encode(stored(&conn, 2).unwrap()), first["key"]);
}

/// Calls the handler for `user`, as a request the gate let through, and returns its status and
/// body.
async fn past_the_gate(db: &Arc<Database>, user: i64) -> (StatusCode, Value) {
    let caller = Caller { user, device: user, admin: false, owner: false };
    let response = get(State(db.clone()), caller).await.unwrap_or_else(IntoResponse::into_response);
    let status = response.status();
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap())
}

#[tokio::test]
async fn a_first_request_past_the_gate_of_a_suspended_account_stores_no_key() {
    let (temp, db, _app) = accounts().await;
    let conn = conn(&temp);
    conn.execute("UPDATE users SET status = 'suspended' WHERE id = 2", []).unwrap();

    assert_eq!(past_the_gate(&db, 2).await, (StatusCode::UNAUTHORIZED, signed_out()));
    assert_eq!(stored(&conn, 2), None);
}

#[tokio::test]
async fn a_first_request_past_the_gate_of_an_account_being_deleted_stores_no_key() {
    let (temp, db, _app) = accounts().await;
    let conn = conn(&temp);
    mark_deleting(&conn, 2).unwrap();

    assert_eq!(past_the_gate(&db, 2).await, (StatusCode::UNAUTHORIZED, signed_out()));
    assert_eq!(stored(&conn, 2), None);
}

#[tokio::test]
async fn a_request_past_the_gate_of_an_account_suspended_after_it_has_a_key_is_not_given_it() {
    let (temp, db, app) = accounts().await;
    let conn = conn(&temp);
    key(&app, "user-token").await;
    let made = stored(&conn, 2);
    conn.execute("UPDATE users SET status = 'suspended' WHERE id = 2", []).unwrap();

    assert_eq!(past_the_gate(&db, 2).await, (StatusCode::UNAUTHORIZED, signed_out()));
    assert_eq!(stored(&conn, 2), made);
}

#[tokio::test]
async fn a_request_dropped_after_its_write_began_leaves_the_key_for_the_next() {
    let (temp, db, app) = accounts().await;
    let conn = conn(&temp);

    let (held, release) = hold_next(&db, "AFTER UPDATE OF download_key ON users").await;
    let request = tokio::spawn({
        let app = app.clone();
        async move { fetch(&app, "user-token").await }
    });
    held.await.unwrap();
    request.abort();
    assert!(request.await.unwrap_err().is_cancelled());
    drop(release);

    let stored = eventually("the key is stored", async || stored(&conn, 2)).await;
    assert_eq!(key(&app, "user-token").await, STANDARD.encode(stored));
}

#[tokio::test]
async fn a_suspended_account_is_refused_and_gets_the_same_key_once_restored() {
    let (_temp, _db, app) = accounts().await;
    let before = key(&app, "user-token").await;

    set_status(&app, 2, "suspended").await;
    refused(&app, "user-token").await;

    set_status(&app, 2, "active").await;
    let again = login(&app, "user2", PASSWORD).await;
    assert_eq!(key(&app, &again).await, before);
}
