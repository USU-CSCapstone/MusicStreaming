//! Writing the device database from the feeds: changes staged a page at a time and applied at the
//! head a chunk at a time (`design/general.md` §3), with the position each feed has reached, the
//! epoch of the server's run it was given in, and a mark while an apply is part-way. The staging,
//! the positions and the marks are tables of the database file but not of the device schema, which
//! a downloaded snapshot replaces whole.

use std::collections::BTreeMap;

use jewelcase_catalog::downloads::Touched;
use jewelcase_catalog::liked;
use jewelcase_catalog::query::number;
use jewelcase_catalog::sync::{self, Kind, Row, Rows};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

use super::Catalog;

/// What a database file keeps besides the device schema: each feed's last applied position and
/// the epoch of its latest page, the changes pulled past it that are not applied yet, and the
/// position an apply that is part-way goes to. A change to these raises the schema version too.
pub(crate) const FEED_STATE: &str = "\
    CREATE TABLE IF NOT EXISTS feed_cursors ( \
        feed TEXT PRIMARY KEY, position INTEGER NOT NULL, epoch TEXT \
    ) WITHOUT ROWID; \
    CREATE TABLE IF NOT EXISTS staged_changes ( \
        feed TEXT NOT NULL, position INTEGER NOT NULL, change TEXT NOT NULL, PRIMARY KEY (feed, position) \
    ); \
    CREATE TABLE IF NOT EXISTS feed_applying (feed TEXT PRIMARY KEY, through INTEGER NOT NULL) \
        WITHOUT ROWID;";

/// A feed's change as the library and account feeds send it.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Change {
    position: i64,
    op: Op,
    kind: Kind,
    id: String,
    /// A playlist item's key; the library feed has none.
    #[serde(default)]
    key: i64,
    /// An upsert's rows by table.
    rows: Option<BTreeMap<String, Vec<Row>>>,
}

/// What a staged change does to its entity, as the feed's JSON names it.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Op {
    Upsert,
    Delete,
}

#[wasm_bindgen]
impl Catalog {
    /// Keeps `changes` (a JSON array of a feed's changes, such as a page of the feed's response)
    /// for `feed` to apply later, replacing any already kept at the same positions, and keeps
    /// `epoch`, the page's, as the epoch the feed's positions are now asked in (see `epoch`).
    /// Nothing a reader sees changes until `commit`.
    pub fn stage(&self, feed: &str, epoch: &str, changes: &str) -> Result<(), JsError> {
        self.totals.clear();
        let changes: Vec<Change> = serde_json::from_str(changes)?;
        let tx = self.conn.unchecked_transaction()?;
        // The server answered in `epoch` from this file's position, so its earlier positions go
        // on in it too.
        tx.prepare_cached(
            "INSERT INTO feed_cursors (feed, position, epoch) VALUES (?1, 0, ?2) \
             ON CONFLICT (feed) DO UPDATE SET epoch = excluded.epoch",
        )?
        .execute(params![feed, epoch])?;
        for change in &changes {
            tx.prepare_cached(
                "INSERT OR REPLACE INTO staged_changes (feed, position, change) VALUES (?1, ?2, ?3)",
            )?
            .execute(params![feed, change.position, serde_json::to_string(change)?])?;
        }
        Ok(tx.commit()?)
    }

    /// Applies the oldest `limit` changes kept for `feed` in one transaction that also deletes
    /// them, and says whether none is left. Until the last is applied, the file marks `feed` as
    /// applying through `through` (see `applying`); the transaction that applies the last moves
    /// the feed's position to `through` and clears the mark. Between two calls a reader sees part
    /// of the changes, so the caller keeps readers off the file until this says it is done.
    /// Throws on a change that does not fit the schema, which leaves that chunk as it was. The last
    /// commit gathers the planner's statistics where the library has grown to need them
    /// (`jewelcase_catalog::statistics`). The IDs of the tracks, albums and artists the changes
    /// upserted or deleted are kept for `reconcile`, in place of those of the commit before.
    pub fn commit(&self, feed: &str, through: i64, limit: u32) -> Result<bool, JsError> {
        self.totals.clear();
        let tx = self.conn.unchecked_transaction()?;
        let mut last = None;
        let mut touched = Touched::default();
        {
            let mut select = tx.prepare_cached(
                "SELECT position, change FROM staged_changes WHERE feed = ?1 ORDER BY position LIMIT ?2",
            )?;
            let mut staged = select.query(params![feed, limit])?;
            while let Some(row) = staged.next()? {
                last = Some(row.get::<_, i64>(0)?);
                let text = row.get_ref(1)?.as_str().map_err(rusqlite::Error::from)?;
                let Change { op, kind, id, key, rows, .. } = serde_json::from_str(text)?;
                let ids = match kind {
                    Kind::Track => Some(&mut touched.tracks),
                    Kind::Album => Some(&mut touched.albums),
                    Kind::Artist => Some(&mut touched.artists),
                    _ => None,
                };
                if let Some(ids) = ids {
                    ids.push(id.parse().map_err(|_| JsError::new("a staged ID is not an ID"))?);
                }
                match (op, rows) {
                    (Op::Upsert, Some(tables)) => {
                        sync::apply(&tx, &Rows { kind, id, key, tables })?;
                    }
                    (Op::Upsert, None) => {
                        return Err(JsError::new("a staged upsert carries no rows"));
                    }
                    (Op::Delete, _) => {
                        let id =
                            id.parse().map_err(|_| JsError::new("a staged ID is not an ID"))?;
                        sync::delete(&tx, kind, id, key)?;
                    }
                }
            }
        }
        if let Some(last) = last {
            tx.execute(
                "DELETE FROM staged_changes WHERE feed = ?1 AND position <= ?2",
                params![feed, last],
            )?;
        }
        let done = !tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM staged_changes WHERE feed = ?1)",
            [feed],
            |row| row.get::<_, bool>(0),
        )?;
        if done {
            tx.execute("DELETE FROM feed_applying WHERE feed = ?1", [feed])?;
            tx.execute(
                "INSERT INTO feed_cursors (feed, position) VALUES (?1, ?2) \
                 ON CONFLICT (feed) DO UPDATE SET position = excluded.position",
                params![feed, through],
            )?;
        } else {
            tx.execute(
                "INSERT OR REPLACE INTO feed_applying (feed, through) VALUES (?1, ?2)",
                params![feed, through],
            )?;
        }
        tx.commit()?;
        self.touched.replace(touched);
        if done {
            // The planner's statistics follow the file as the feed grows it, by the rule the
            // server's snapshot followed. They only make reads faster, so a failure to gather them
            // leaves the apply as done as it is.
            let _ = jewelcase_catalog::statistics::gather(&self.conn);
        }
        Ok(done)
    }

    /// The position an apply of `feed` that stopped part-way, as when its worker was closed, was
    /// going to: `commit` up to it finishes the apply. Undefined when none is part-way.
    pub fn applying(&self, feed: &str) -> Result<Option<i64>, JsError> {
        Ok(self
            .conn
            .query_row("SELECT through FROM feed_applying WHERE feed = ?1", [feed], |row| {
                row.get(0)
            })
            .optional()?)
    }

    /// The position `feed` was last applied through, or 0 if it never was.
    pub fn cursor(&self, feed: &str) -> Result<i64, JsError> {
        let position = self
            .conn
            .query_row("SELECT position FROM feed_cursors WHERE feed = ?1", [feed], |row| {
                row.get(0)
            })
            .optional()?;
        Ok(position.unwrap_or(0))
    }

    /// The epoch of the server's run that `feed`'s positions were last given in, which a pull
    /// sends with its position. Undefined before the first page is staged.
    pub fn epoch(&self, feed: &str) -> Result<Option<String>, JsError> {
        Ok(self
            .conn
            .query_row("SELECT epoch FROM feed_cursors WHERE feed = ?1", [feed], |row| row.get(0))
            .optional()?
            .flatten())
    }

    /// The position a pull of `feed` resumes after: its last staged change, or its cursor when
    /// none is staged.
    pub fn pulled(&self, feed: &str) -> Result<i64, JsError> {
        let staged: Option<i64> = self.conn.query_row(
            "SELECT max(position) FROM staged_changes WHERE feed = ?1",
            [feed],
            |row| row.get(0),
        )?;
        match staged {
            Some(position) => Ok(position),
            None => self.cursor(feed),
        }
    }

    /// The ID of `user`'s Liked Songs in `library` (decimal IDs), which the account feed names
    /// like any playlist; undefined if the file has none. The sync tells a like from another
    /// playlist's edit with it.
    pub fn liked(&self, user: &str, library: &str) -> Result<Option<String>, JsError> {
        let (user, library) = (number(user, "user")?, number(library, "library")?);
        Ok(liked::find(&self.conn, user, library)?.map(|(id, _)| id.to_string()))
    }
}
