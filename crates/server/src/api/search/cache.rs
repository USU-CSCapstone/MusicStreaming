//! Rows read for searches, kept while the library's change feed says nothing has changed since,
//! so a search typed a letter at a time reads a large tag's or container's rows once rather than
//! on every letter (`design/database.md` §4): a tag filter's ([`tagged`](super::tagged)) and a
//! container's ([`within`](super::within)).

use std::sync::{Arc, Mutex};

use jewelcase_core::Recover;
use rusqlite::Connection;

/// How many filters' or containers' rows are kept, the least recently used going first. One genre
/// of a large library is a few megabytes, and a search typed a letter at a time keeps its filter
/// and its container.
const KEPT: usize = 4;

/// Rows read for searches, each with its key and the head of its library's change feed when it
/// was read, the most recently used last: at most [`KEPT`] of them. Kept rows are used while the
/// library's change feed has nothing newer than when they were read, since every change to what a
/// row of the catalog holds or carries writes to it and its positions are never reused.
pub struct FeedCache<K, V> {
    kept: Arc<Mutex<Vec<(K, i64, V)>>>,
}

impl<K, V> Default for FeedCache<K, V> {
    fn default() -> Self {
        FeedCache { kept: Arc::default() }
    }
}

impl<K, V> Clone for FeedCache<K, V> {
    fn clone(&self) -> Self {
        FeedCache { kept: self.kept.clone() }
    }
}

impl<K: PartialEq, V: Clone> FeedCache<K, V> {
    /// What is kept for `key` of `library` if its feed has not moved since, or else what `read`
    /// reads, kept in its place: in `conn`'s snapshot, with the head it was read at.
    pub fn get(
        &self,
        conn: &Connection,
        library: i64,
        key: K,
        read: impl FnOnce(&Connection) -> rusqlite::Result<V>,
    ) -> rusqlite::Result<V> {
        let head = head(conn, library)?;
        if let Some(value) = used(&mut self.kept.lock().recover(), &key, head) {
            return Ok(value);
        }
        let value = read(conn)?;
        let mut kept = self.kept.lock().recover();
        kept.retain(|(kept, ..)| *kept != key);
        if kept.len() == KEPT {
            kept.remove(0);
        }
        kept.push((key, head, value.clone()));
        Ok(value)
    }
}

/// What is kept for `key` at feed head `head`, moved to most recently used.
fn used<K: PartialEq, V: Clone>(kept: &mut Vec<(K, i64, V)>, key: &K, head: i64) -> Option<V> {
    let at = kept.iter().position(|(kept, at, _)| kept == key && *at == head)?;
    let entry = kept.remove(at);
    let value = entry.2.clone();
    kept.push(entry);
    Some(value)
}

/// The position of `library`'s latest change, 0 when it has none.
fn head(conn: &Connection, library: i64) -> rusqlite::Result<i64> {
    crate::db::feed::head(conn, crate::db::feed::Feed::Library(library))
}
