//! What the server makes of each row a shared write changes (`jewelcase_catalog::mutate`): the
//! account feed's row, and the mark plugins read. Call [`record`] in the transaction of the write:
//! a user's own edit, or a join's write for them ([`record_absorbed`]).

use jewelcase_catalog::mutate::Effect;
use rusqlite::Connection;

use super::feed::{self, Kind, Op};
use super::marks::{self, Mark};

/// Records `effect` of a write by `user` in `library`.
pub fn record(tx: &Connection, user: i64, library: i64, effect: Effect) -> rusqlite::Result<()> {
    mark(tx, user, library, effect)?;
    feed_row(tx, user, library, effect)
}

/// Records `effect` of a join's write by `user` in `library` that moved what track `absorbed`
/// had onto its survivor (`design/identity.md` §2). The feed rows are a user's edit's, so devices
/// follow. What `absorbed` lost, a like or a hide, is no new mark: its marks stay as they were,
/// and only what the survivor gains is one, as a user's own like or hide would be.
pub fn record_absorbed(
    tx: &Connection,
    user: i64,
    library: i64,
    absorbed: i64,
    effect: Effect,
) -> rusqlite::Result<()> {
    let lost = matches!(
        effect,
        Effect::Hidden { track, hidden: false } | Effect::Liked { track, liked: false }
            if track == absorbed
    );
    if !lost {
        mark(tx, user, library, effect)?;
    }
    feed_row(tx, user, library, effect)
}

/// The mark `effect` makes, if it is a like, unlike, hide or unhide.
fn mark(tx: &Connection, user: i64, library: i64, effect: Effect) -> rusqlite::Result<()> {
    let (track, mark) = match effect {
        Effect::Hidden { track, hidden } => {
            (track, if hidden { Mark::Hidden } else { Mark::Unhidden })
        }
        Effect::Liked { track, liked } => (track, if liked { Mark::Liked } else { Mark::Unliked }),
        Effect::Playlist { .. } | Effect::Item { .. } | Effect::Search { .. } => return Ok(()),
    };
    marks::record(tx, user, library, [track], mark)
}

/// The account feed's row `effect` makes. A like or unlike has none: Liked Songs' own item is fed.
fn feed_row(tx: &Connection, user: i64, library: i64, effect: Effect) -> rusqlite::Result<()> {
    let (kind, entity, key, kept) = match effect {
        Effect::Playlist { id } => (Kind::Playlist, id, 0, true),
        Effect::Item { playlist, key, kept } => (Kind::PlaylistItem, playlist, key, kept),
        Effect::Hidden { track, hidden } => (Kind::HiddenTrack, track, 0, hidden),
        Effect::Liked { .. } => return Ok(()),
        // What the `searched` hook is told is the recent searches' own (`api/recent_searches.rs`).
        Effect::Search { id, kept, .. } => (Kind::RecentSearch, id, 0, kept),
    };
    let op = if kept { Op::Upsert } else { Op::Delete };
    feed::record_account(tx, user, library, kind, entity, key, op)
}
