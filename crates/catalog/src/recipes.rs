//! Recipes: how a list is made, and resolving one into its track IDs (`design/queue.md` §2, §3).
//!
//! A start, and later an add, names a recipe instead of sending tracks. Resolving it runs the
//! recipe against the library to the same rows, in the same order, as a view of it pages in to
//! its end, a missing track in place. The core keeps a recipe's fields as
//! text ([`jewelcase_core::Recipe`]); here they are typed as the API needs them. A device
//! resolves with the same code, so the core's list hash of the IDs matches the server's.

use std::borrow::Borrow;

use jewelcase_core::{Kind, Recipe as Stored, SortField, SortRow, sort_rows};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Map, Value};

use crate::by_ids::by_ids;
use crate::credit::ArtistCredit;
use crate::page::{self, Order, Source};
use crate::playlists::{self, ItemsError};
use crate::tag_filter::{TagFilter, Tags};
use crate::time::rfc3339;
use crate::tracks::{self, TrackOrder, TrackSort};
use crate::within::{Held, Within, names_playlist};
use crate::{AnyId, Invalid, hidden, search};

/// How a source's list is made, as a request sends it: the spec's `QueueRecipe` without
/// `tracks`, which is a list the device sent.
#[derive(Debug, Clone, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Recipe {
    /// An album's tracks under a filter, in a sort.
    Album {
        album_id: String,
        #[serde(default)]
        filters: Map<String, Value>,
        sort: TrackSort,
        order: Order,
    },
    /// An artist's tracks, credited as `artist_credit` says, under a filter, in a sort.
    Artist {
        artist_id: String,
        scope: Scope,
        artist_credit: ArtistCredit,
        #[serde(default)]
        filters: Map<String, Value>,
        sort: TrackSort,
        order: Order,
    },
    /// A library's tracks under a browse filter, in a sort.
    Library { filters: Map<String, Value>, sort: TrackSort, order: Order },
    /// The tracks a search finds under a filter and within a container, if it names one, in its
    /// ranking or, with `sort` and `order` together, in a sort of `listTracks`, as its Songs tab
    /// sorts them.
    Search {
        q: String,
        #[serde(default)]
        filters: Map<String, Value>,
        within: Option<String>,
        sort: Option<TrackSort>,
        order: Option<Order>,
    },
    /// The caller's own playlist at its current version, under a filter, in the sort its page
    /// offers or, with none, in its own order.
    Playlist {
        playlist_id: String,
        #[serde(default)]
        filters: Map<String, Value>,
        sort: Option<SortField>,
        order: Option<Order>,
    },
}

/// Which of an artist's tracks a recipe covers. Only `all` is supported so far, since the other
/// scopes of an artist's page are albums, or a personal ranking.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Scope {
    All,
}

/// The spec's `BrowseFilter` as far as a recipe supports it: the tags, as a view's `tagAll` and
/// `tagAny` name them. Any other filter is refused.
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
struct Filters {
    tag_all: Vec<String>,
    tag_any: Vec<String>,
}

/// The tag filter `filters` names, as a list reads it: [`Invalid`] when it holds any other
/// filter, or more than `MAX_TAGS` tags.
fn tag_filter(filters: &Map<String, Value>) -> Result<TagFilter, Invalid> {
    let Filters { tag_all, tag_any } = serde_json::from_value(Value::Object(filters.clone()))
        .map_err(|e| Invalid(format!("A recipe's filters can only be tags: {e}")))?;
    let join = |ids: Vec<String>| (!ids.is_empty()).then(|| ids.join(","));
    TagFilter::new(join(tag_all).as_deref(), join(tag_any).as_deref())
}

impl Recipe {
    /// The recipe as the core keeps it, which is how a snapshot shows it. A playlist's has no
    /// version until [`resolve`] gives it one.
    pub fn stored(&self) -> Stored {
        match self {
            Recipe::Album { album_id, filters, sort, order } => {
                let (sort, order) = names(*sort, *order);
                Stored::Album { album_id: album_id.clone(), filters: filters.clone(), sort, order }
            }
            Recipe::Artist { artist_id, artist_credit, filters, sort, order, .. } => {
                let (sort, order) = names(*sort, *order);
                Stored::Artist {
                    artist_id: artist_id.clone(),
                    scope: "all".to_owned(),
                    artist_credit: artist_credit.name().to_owned(),
                    filters: filters.clone(),
                    sort,
                    order,
                }
            }
            Recipe::Library { filters, sort, order } => {
                let (sort, order) = names(*sort, *order);
                Stored::Library { filters: filters.clone(), sort, order }
            }
            Recipe::Search { q, filters, within, sort, order } => {
                let sorted = sort.zip(*order).map(|(sort, order)| names(sort, order));
                let (sort, order) = sorted.unzip();
                let (q, filters, within) = (q.clone(), filters.clone(), within.clone());
                Stored::Search { q, filters, within, sort, order }
            }
            Recipe::Playlist { playlist_id, filters, sort, order } => Stored::Playlist {
                playlist_id: playlist_id.clone(),
                version: None,
                filters: filters.clone(),
                sort: sort.map(|sort| sort.name().to_owned()),
                order: order
                    .map(|order| (if order == Order::Asc { "asc" } else { "desc" }).to_owned()),
            },
        }
    }

    /// Refuses what cannot be resolved ([`Invalid`]), and gives the tag filter.
    pub fn check(&self) -> Result<TagFilter, Invalid> {
        match self {
            Recipe::Search { q, .. } if q.is_empty() => {
                Err(Invalid("q must not be empty".to_owned()))
            }
            Recipe::Playlist { sort, order, .. } if sort.is_some() != order.is_some() => {
                Err(Invalid("A playlist recipe's sort and order come together.".to_owned()))
            }
            Recipe::Search { sort, order, .. } if sort.is_some() != order.is_some() => {
                Err(Invalid("A search recipe's sort and order come together.".to_owned()))
            }
            Recipe::Search { within: Some(within), filters, .. } => {
                Within::parse(within)?;
                tag_filter(filters)
            }
            Recipe::Album { filters, .. }
            | Recipe::Playlist { filters, .. }
            | Recipe::Artist { filters, .. }
            | Recipe::Library { filters, .. }
            | Recipe::Search { filters, .. } => tag_filter(filters),
        }
    }
}

/// `sort` and `order` as a stored recipe spells them.
fn names(sort: TrackSort, order: Order) -> (String, String) {
    let (sort, order) = TrackOrder { sort, order }.names();
    (sort.to_owned(), order.to_owned())
}

/// The track IDs `recipe` resolves to in `library`, in order, with no paging, and the recipe as
/// stored, which for a playlist records the version read. `tags` is what [`Recipe::check`] gave.
/// As every view, it leaves out the tracks `user` hid, so two users may resolve one recipe to
/// different lists. An album, artist or tag the library lacks resolves to no tracks, and a
/// missing track stays in place, as in a view. A playlist recipe resolves only `user`'s own
/// playlist in the library, as the playlist endpoints find it: `None` if it is not theirs or does
/// not exist, and [`ItemsError::Incomplete`] if it is filtered or sorted and an item's track row is
/// absent. A search recipe narrowed to a playlist is `None` alike, where the playlist is not
/// theirs, is not there, or names no ID. `ranked` is called only for a search recipe, with its `q`, and gives the IDs of the
/// library's tracks that match it, best first and only those that carry the tags, from the search
/// index, which the catalog does not hold; a sorted search recipe, which sorts them as its Songs
/// tab does, needs them in no order. `held` is called only for a search recipe narrowed to a
/// container, with the container, and gives what it holds as [`within::read`](crate::within::read)
/// reads it, which a server may have kept from an earlier read. Like every query here, this does
/// not check that the caller reaches the library.
pub fn resolve<H: Borrow<Held>>(
    conn: &Connection,
    user: i64,
    library: i64,
    recipe: &Recipe,
    tags: &TagFilter,
    ranked: impl FnOnce(&str) -> Vec<i64>,
    held: impl FnOnce(Within) -> rusqlite::Result<Option<H>>,
) -> Result<Option<(Vec<u64>, Stored)>, ItemsError> {
    let mut stored = recipe.stored();
    let ids = match recipe {
        Recipe::Album { album_id, sort, order, .. } => {
            let album = Some(AnyId::from(album_id.as_str()));
            let sort = TrackOrder { sort: *sort, order: *order };
            tracks::resolve(conn, user, library, album, None, ArtistCredit::Any, tags, sort)?
        }
        Recipe::Artist { artist_id, artist_credit, sort, order, scope: Scope::All, .. } => {
            let artist = Some(AnyId::from(artist_id.as_str()));
            let sort = TrackOrder { sort: *sort, order: *order };
            tracks::resolve(conn, user, library, None, artist, *artist_credit, tags, sort)?
        }
        Recipe::Library { sort, order, .. } => {
            let sort = TrackOrder { sort: *sort, order: *order };
            tracks::resolve(conn, user, library, None, None, ArtistCredit::Any, tags, sort)?
        }
        Recipe::Search { q, within, sort, order, .. } => {
            // Within a container, only the tracks it holds. An album, artist or tag the library
            // lacks holds none, as its own recipe resolves to none; a playlist not `user`'s own
            // is not theirs to read, as a playlist recipe's is not.
            let held = match within.as_deref().map(Within::parse).transpose()? {
                None => None,
                // An ID that is no ID names nothing there is, and a playlist it names is not
                // theirs.
                Some(None) if within.as_deref().is_some_and(names_playlist) => return Ok(None),
                Some(None) => Some(None),
                Some(Some(within)) => match held(within)? {
                    Some(held) => Some(Some(held)),
                    None if matches!(within, Within::Playlist(_)) => return Ok(None),
                    None => Some(None),
                },
            };
            // Only the tracks it holds, read where they are, as the container may be large.
            let holds = |id: &i64| match &held {
                None => true,
                Some(held) => held.as_ref().is_some_and(|held| {
                    let held: &Held = held.borrow();
                    held[Kind::Track as usize].contains(id)
                }),
            };
            let hid = hidden::ids(conn, user, library)?;
            let mut ranked = ranked(q);
            ranked.retain(|id| !hid.contains(id) && holds(id));
            match sort.zip(*order) {
                // The matches lead, as a sorted section's few do, and sort as the list does.
                Some((sort, order)) => {
                    let lead = Some(search::matches_lead(&ranked));
                    let source = tracks::TRACKS.source(conn, library, lead, None)?;
                    let source = Source { select: &["t.id"], joins: "", ..source };
                    page::ids(conn, &source, sort.sort(), order)?
                }
                None => in_library(conn, library, &ranked)?,
            }
        }
        Recipe::Playlist { playlist_id, sort, order, .. } => {
            let Some(playlist) = AnyId::from(playlist_id.as_str()).0 else { return Ok(None) };
            let sort = sort.map(|sort| (sort, *order == Some(Order::Desc)));
            let Some((ids, version)) = playlist_ids(conn, user, library, playlist, sort, tags)?
            else {
                return Ok(None);
            };
            if let Stored::Playlist { version: read, .. } = &mut stored {
                *read = Some(version);
            }
            ids
        }
    };
    Ok(Some((ids, stored)))
}

/// The IDs of the items of `user`'s playlist `playlist` in `library`, and the playlist's
/// version, from one read: its items in key order, a track as often as it holds it and a missing
/// track in place, kept if they carry the tags `tags` names and `user` did not hide them, then in
/// `sort`'s order if given (`SortField` and whether descending) by the core's comparator over the
/// keys the playlist's page sorts by. `None` for a playlist that is not the user's own in the
/// library; [`ItemsError::Incomplete`] when it is filtered or sorted and an item's track row is
/// absent.
fn playlist_ids(
    conn: &Connection,
    user: i64,
    library: i64,
    playlist: i64,
    sort: Option<(SortField, bool)>,
    tags: &TagFilter,
) -> Result<Option<(Vec<u64>, i64)>, ItemsError> {
    let Some((version, mut items)) = playlists::all_items(conn, user, library, playlist)? else {
        return Ok(None);
    };
    // A track the user hid keeps its place in the playlist but is not played.
    let hid = hidden::ids(conn, user, library)?;
    items.retain(|(track, _)| !hid.contains(track));
    let tagged = Tags::read(conn, library, &tracks::TAGGED, tags)?.ids(conn, &tracks::TAGGED)?;
    if tagged.is_none() && sort.is_none() {
        let ids = items.iter().map(|(track, _)| track.cast_unsigned()).collect();
        return Ok(Some((ids, version)));
    }
    let mut wanted: Vec<i64> = items.iter().map(|(track, _)| *track).collect();
    wanted.sort_unstable();
    wanted.dedup();
    let keys = tracks::sort_keys(conn, library, &wanted)?;
    // A track without a row has unknown tags and keys; dropping it would shorten the list.
    if keys.len() < wanted.len() {
        return Err(ItemsError::Incomplete);
    }
    if let Some(tagged) = tagged {
        items.retain(|(track, _)| tagged.contains(track));
    }
    let Some((field, descending)) = sort else {
        let ids = items.iter().map(|(track, _)| track.cast_unsigned()).collect();
        return Ok(Some((ids, version)));
    };
    // A row for each item, as the page lists them; every track has keys, checked above.
    let rows: Vec<SortRow> = items
        .iter()
        .map(|(track, added_at)| SortRow { added: rfc3339(*added_at), ..keys[track].clone() })
        .collect();
    let ids = sort_rows(&rows, field, descending).into_iter().map(|at| rows[at].id).collect();
    Ok(Some((ids, version)))
}

/// The tracks of `ids` that are in `library`, in the order given: one the search index still
/// holds that is gone since is left out.
fn in_library(conn: &Connection, library: i64, ids: &[i64]) -> rusqlite::Result<Vec<u64>> {
    by_ids(conn, &["t.id"], "tracks t", "", library, ids, |row| {
        row.get::<_, i64>(0).map(i64::cast_unsigned)
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::playlists::tests::behind_the_library_feed;
    use crate::within::read;

    /// What `recipe` resolves to on [`behind_the_library_feed`]'s device, for user 7 in library 1.
    fn resolved(recipe: Value) -> Result<Option<(Vec<u64>, Stored)>, ItemsError> {
        let conn = behind_the_library_feed();
        let recipe: Recipe = serde_json::from_value(recipe).unwrap();
        let tags = recipe.check().unwrap();
        resolve(&conn, 7, 1, &recipe, &tags, |_| Vec::new(), |within| read(&conn, 7, 1, within))
    }

    #[test]
    fn a_device_refuses_a_sorted_or_filtered_playlist_whose_track_has_not_arrived() {
        let sorted =
            json!({ "type": "playlist", "playlistId": "10", "sort": "name", "order": "asc" });
        let filtered =
            json!({ "type": "playlist", "playlistId": "10", "filters": { "tagAll": ["1"] } });
        for recipe in [sorted, filtered] {
            let result = resolved(recipe.clone());
            assert!(matches!(result, Err(ItemsError::Incomplete)), "{recipe}: {result:?}");
        }
        let plain = resolved(json!({ "type": "playlist", "playlistId": "10" })).unwrap().unwrap();
        assert_eq!(plain.0, [101, 102, 103], "its own order keeps every item in place");
    }
}
