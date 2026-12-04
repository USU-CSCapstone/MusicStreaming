//! `getDownloadKey` (`api/openapi.yaml`): the account's key for what a device downloads.

use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderValue, header};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use rusqlite::Error::ToSqlConversionFailure;
use rusqlite::OptionalExtension;
use serde_json::json;

use super::Problem;
use super::authenticate::unauthenticated;
use super::scope::Caller;
use crate::db::Database;

/// `getDownloadKey`: the caller's key, made by the first request for it. An account suspended or
/// marked for deletion since the gate let the request through stores no key and is answered as
/// the gate now would, `401 unauthenticated`. The write and the read are one transaction, queued
/// before the first await, so a client that gives up leaves the key written for its next request.
pub async fn get(State(db): State<Arc<Database>>, caller: Caller) -> Result<Response, Problem> {
    let key = db
        .write(move |tx| {
            let mut fresh = [0; 32];
            getrandom::fill(&mut fresh).map_err(|error| ToSqlConversionFailure(Box::new(error)))?;
            tx.prepare_cached(
                "UPDATE users SET download_key = ?2 \
                 WHERE id = ?1 AND download_key IS NULL AND status = 'active'",
            )?
            .execute(rusqlite::params![caller.user, fresh])?;
            tx.prepare_cached(
                "SELECT download_key FROM users \
                 WHERE id = ?1 AND status = 'active' AND download_key IS NOT NULL",
            )?
            .query_row([caller.user], |row| row.get::<_, Vec<u8>>(0))
            .optional()
        })
        .await?;
    let Some(key) = key else {
        return Ok(unauthenticated());
    };
    let headers = [(header::CACHE_CONTROL, HeaderValue::from_static("no-store"))];
    Ok((headers, Json(json!({ "key": STANDARD.encode(key) }))).into_response())
}

#[cfg(test)]
mod tests;
