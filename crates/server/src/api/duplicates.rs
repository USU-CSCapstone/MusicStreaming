//! A library's duplicate report, for admins (`requirements/scanning.md` §9, `design/identity.md`
//! §2): `adminListDuplicates`, a page of its groups at a time. The report is informational: no
//! endpoint here or anywhere deletes, merges or hides a track because of it. Admins and the owner
//! only, as everything under `/admin` is (`authenticate`).

#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use jewelcase_catalog::by_ids::by_ids;
use jewelcase_catalog::cursor;
use jewelcase_catalog::tracks;
use rusqlite::Connection;
use rusqlite::types::Value;
use serde::{Deserialize, Serialize};

use super::extract::Query;
use super::page;
use super::scope::Scope;
use super::tracks::TrackSummary;
use super::{Code, Id, Problem};
use crate::db::Database;
use crate::db::duplicates::{self, Cursor, Kind};

/// What names a duplicates cursor's list. A cursor holds its run, its group's kind and its ID.
const LABEL: &str = "duplicates";

/// The parameters `adminListDuplicates` supports. Any other answers `422`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ListQuery {
    kind: Option<Kind>,
    cursor: Option<String>,
    limit: Option<u32>,
}

/// One track of a group: its summary, and where its file is.
#[derive(Serialize)]
pub struct Member {
    track: TrackSummary,
    /// The file's path relative to its library root, with `/` separators. Which root holds it is
    /// not said, since roots are not served (`requirements/general.md` §3.7).
    path: String,
}

/// The spec's `DuplicateGroup`.
#[derive(Serialize)]
pub struct DuplicateGroup {
    id: Id,
    kind: Kind,
    tracks: Vec<Member>,
}

/// The spec's `DuplicatePage`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicatePage {
    items: Vec<DuplicateGroup>,
    next_cursor: Option<String>,
}

/// `adminListDuplicates`: the library's report, by kind and then group, optionally of one kind,
/// a page at a time. The groups, their tracks' summaries and their paths are read in one
/// snapshot, so a page is of one run. A cursor from a run since replaced is `410 cursor_expired`.
pub async fn list(
    State(db): State<Arc<Database>>,
    Scope { user, library }: Scope,
    Query(query): Query<ListQuery>,
) -> Result<Json<DuplicatePage>, Problem> {
    let limit = page::limit(query.limit)? as usize;
    let after = query.cursor.as_deref().map(decode).transpose()?;
    let kind = query.kind;
    let page = db.try_read(move |conn| read(conn, user, library, kind, after, limit)).await?;
    Ok(Json(page))
}

/// The cursor `text` made by [`encode`], or `422`.
fn decode(text: &str) -> Result<Cursor, Problem> {
    let values = cursor::decode(text, LABEL, 3)?;
    let [Value::Integer(run), Value::Text(kind), Value::Integer(group)] = &values[..] else {
        return Err(Problem::invalid("cursor is not valid for this list"));
    };
    let kind = Kind::ALL
        .into_iter()
        .find(|known| known.as_str() == kind)
        .ok_or_else(|| Problem::invalid("cursor is not valid for this list"))?;
    Ok(Cursor { run: *run, kind, group: *group })
}

/// The cursor for the page after `after`.
fn encode(after: Cursor) -> String {
    cursor::encode(
        LABEL,
        &[after.run.into(), after.kind.as_str().to_owned().into(), after.group.into()],
    )
}

/// One page of library `library`'s report, read in `conn`'s one snapshot.
fn read(
    conn: &Connection,
    user: i64,
    library: i64,
    kind: Option<Kind>,
    after: Option<Cursor>,
    limit: usize,
) -> Result<DuplicatePage, Problem> {
    // One more than the page, to know whether another follows.
    let Some(mut page) = duplicates::groups(conn, library, kind, after, limit + 1)? else {
        return Err(Problem::new(Code::CursorExpired)
            .detail("The report was recomputed since the first page; start again."));
    };
    let more = page.groups.len() > limit;
    page.groups.truncate(limit);
    // Each track once, in the order the groups first name it: a track may be in a group of each
    // kind.
    let mut ids: Vec<i64> = Vec::new();
    let mut seen: std::collections::HashSet<i64> = std::collections::HashSet::new();
    for track in page.groups.iter().flat_map(|group| &group.tracks) {
        if seen.insert(*track) {
            ids.push(*track);
        }
    }
    let paths = by_ids(conn, &["t.id", "t.path"], "tracks t", "", library, &ids, |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
    })?;
    let summaries = tracks::by_ids(conn, user, library, &ids)?.items;
    if paths.len() != summaries.len() {
        tracing::error!(library, "the report's tracks and their summaries differ");
        return Err(Problem::new(Code::Internal));
    }
    let found: std::collections::HashMap<i64, Member> = paths
        .into_iter()
        .zip(summaries)
        .map(|((id, path), track)| (id, Member { track, path }))
        .collect();
    let next_cursor = if more { page.next().map(encode) } else { None };
    let items = page
        .groups
        .into_iter()
        .map(|group| DuplicateGroup {
            id: Id(group.id),
            kind: group.kind,
            tracks: group
                .tracks
                .iter()
                .filter_map(|id| found.get(id))
                .map(|member| Member { track: member.track.clone(), path: member.path.clone() })
                .collect(),
        })
        .collect();
    Ok(DuplicatePage { items, next_cursor })
}
