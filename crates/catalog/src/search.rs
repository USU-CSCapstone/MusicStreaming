//! Search: the documents a library's search index is built from, and the responses a search
//! gives (`search` and `searchSection`, `api/openapi.yaml`). The index itself is the core's
//! (`jewelcase_core::Index`), which the server keeps in memory and a device builds from the same
//! documents.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

use jewelcase_core::{
    Document, Index, IndexBuilder, Kind, LyricHit, LyricScore, Rank, RankedLyrics, Score,
    Section as Found, SectionPage as FoundPage, Stored, Union, is_lyric_line, lyrics_place,
};
use rusqlite::types::Value;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::de::IntoDeserializer;
use serde::de::value::StrDeserializer;
use serde::{Deserialize, Serialize};

use crate::Invalid;
use crate::albums::{self, AlbumSort, AlbumSummary};
use crate::artists::{self, ArtistSort, ArtistSummary};
use crate::by_ids::by_ids;
use crate::cursor;
use crate::hidden::{self, Losses};
use crate::page::{
    self, IdWalk, Lead, Order, Page, Request, Sort, Source, Table, Total, Walk, library_number,
};
use crate::playlists::{self, Playlist, PlaylistSort};
use crate::tag_filter::{LEAD_SHARE, TagFilter, Tagged, Tags};
use crate::tags::{self, Tag, TagSort};
use crate::tracks::{self, TrackSort, TrackSummary};
use crate::within::Within;

/// The kinds a search finds: the library's, and the caller's own playlists ([`mine`]).
pub const SEARCHED: [Kind; 5] = Kind::ALL;

/// The kinds of the library's own music, which a plugin sent a user's searches is told how many
/// of each were found.
pub const MUSIC: [Kind; 3] = [Kind::Track, Kind::Album, Kind::Artist];

/// The spec's `SearchResponse`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResponse {
    query: String,
    top: Option<SearchResult>,
    sections: Vec<Section>,
    near_misses: Vec<String>,
    library_empty: bool,
    /// Set only by a device answering in the server's place (`design/search.md` §2.6).
    #[serde(skip_serializing_if = "Option::is_none")]
    lyric_coverage: Option<LyricCoverage>,
}

/// The spec's `lyricCoverage`: what a device's answer says of the lyrics it did not search. It is
/// absent when every lyric the search keeps was searched, and always from the server.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LyricCoverage {
    /// The device is still building its lyric index, so no lyrics were searched.
    Indexing,
    /// Some of the tracks the search keeps have lyrics that were not searched.
    Partial,
}

impl SearchResponse {
    /// The response saying `coverage` of the lyrics it searched.
    pub fn covering(mut self, coverage: Option<LyricCoverage>) -> SearchResponse {
        self.lyric_coverage = coverage;
        self
    }
}

/// One of a `SearchResponse`'s `sections`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Section {
    #[serde(rename = "type")]
    kind: &'static str,
    /// A tags section's type of tag.
    #[serde(skip_serializing_if = "Option::is_none")]
    tag_type: Option<String>,
    items: Vec<SearchResult>,
    total: usize,
}

/// The spec's `SearchSectionPage`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SectionPage {
    query: String,
    items: Vec<SearchResult>,
    next_cursor: Option<String>,
    total: usize,
    near_misses: Vec<String>,
    /// Set only by a device answering in the server's place (`design/search.md` §2.6).
    #[serde(skip_serializing_if = "Option::is_none")]
    lyric_coverage: Option<LyricCoverage>,
}

/// What a `searchSection` names: one kind's matches, or lyrics.
pub enum SectionType {
    Kind(Kind),
    /// Lyrics, which the server searches with its lyric index and a device with the one it builds
    /// from the lyrics it holds (`design/search.md` §2.6).
    Lyrics,
}

impl SectionType {
    /// The section `name` names, as the spec's `SearchSectionType` spells it, if any.
    pub fn named(name: &str) -> Option<SectionType> {
        match name {
            "lyrics" => Some(SectionType::Lyrics),
            name => {
                SEARCHED.into_iter().find(|&kind| section_type(kind) == name).map(SectionType::Kind)
            }
        }
    }
}

/// How a section is read: in the search's ranking, `limit` matches continuing after a match's
/// rank, or as its list sorts it.
pub enum SectionReading<'a> {
    Ranked { after: Option<Rank>, limit: u32 },
    Sorted(Request<'a>),
}

impl SectionReading<'_> {
    /// How the section of `kind` is read for a `sort` and `order` (the list's, or the
    /// ranking without them), continuing after `cursor`, `limit` matches at a time. A sort the
    /// section's list does not take, an `order` with no sort, and a cursor of another section or
    /// sort, are [`Invalid`].
    pub fn new(
        kind: Kind,
        sort: Option<&str>,
        order: Option<Order>,
        cursor: Option<String>,
        limit: Option<u32>,
    ) -> Result<Self, Invalid> {
        match sort {
            None if order.is_some() => Err(Invalid("order needs a sort".to_owned())),
            None => {
                let limit = page::limit(limit)?;
                Ok(SectionReading::Ranked { after: after(cursor.as_deref(), kind)?, limit })
            }
            Some(sort) => {
                let order = order.unwrap_or_default();
                Ok(SectionReading::Sorted(Request::new(
                    list_sort(kind, sort)?,
                    order,
                    cursor,
                    limit,
                )?))
            }
        }
    }
}

/// The rank a page of `kind`'s section continues after, from its `cursor`: a cursor of another
/// section, or none of ours, is [`Invalid`].
fn after(cursor: Option<&str>, kind: Kind) -> Result<Option<Rank>, Invalid> {
    let Some(cursor) = cursor else { return Ok(None) };
    rank(&cursor::decode(cursor, &label(kind), RANK_VALUES)?)
        .map(Some)
        .ok_or_else(|| Invalid("cursor is not valid for this list".to_owned()))
}

/// How many values a rank is written as in a cursor.
const RANK_VALUES: usize = 8;

/// `rank` as a cursor's values: its score's, its weight, its name's words between spaces, which
/// no folded word holds, then its ID.
fn rank_values(rank: &Rank) -> [Value; RANK_VALUES] {
    let Score { inexact, typos, skipped, prefixes, extra_words } = rank.score;
    [
        Value::Integer(inexact.into()),
        Value::Integer(typos.into()),
        Value::Integer(skipped.into()),
        Value::Integer(prefixes.into()),
        Value::Integer(extra_words.into()),
        Value::Integer(rank.weight.0.into()),
        Value::Text(rank.words.join(" ")),
        Value::Integer(rank.id),
    ]
}

/// A cursor's true or false, as 1 or 0.
fn flag(value: &Value) -> Option<bool> {
    match value {
        Value::Integer(0) => Some(false),
        Value::Integer(1) => Some(true),
        _ => None,
    }
}

/// A cursor's count, or a number as small.
fn count<N: TryFrom<i64>>(value: &Value) -> Option<N> {
    match value {
        Value::Integer(n) => N::try_from(*n).ok(),
        _ => None,
    }
}

/// The rank [`rank_values`] wrote, or `None` for values it could not have.
fn rank(values: &[Value]) -> Option<Rank> {
    let [
        inexact,
        typos,
        skipped,
        prefixes,
        extra_words,
        weight,
        Value::Text(words),
        Value::Integer(id),
    ] = values
    else {
        return None;
    };
    Some(Rank {
        score: Score {
            inexact: flag(inexact)?,
            typos: count(typos)?,
            skipped: flag(skipped)?,
            prefixes: count(prefixes)?,
            extra_words: count(extra_words)?,
        },
        weight: Reverse(count(weight)?),
        words: words.split(' ').filter(|word| !word.is_empty()).map(str::to_owned).collect(),
        id: *id,
    })
}

/// The label of `kind`'s section's cursors, so one is only accepted where it came from.
fn label(kind: Kind) -> String {
    format!("search.{}", section_type(kind))
}

use jewelcase_core::LyricPlace;

/// The label of the lyrics section's cursors.
const LYRICS_LABEL: &str = "search.lyrics";

/// How many values a lyric place is written as in a cursor.
const LYRIC_VALUES: usize = 7;

/// The place a page of the lyrics section continues after, from its `cursor`: a cursor of another
/// section, or none of ours, is [`Invalid`].
pub fn lyric_after(cursor: Option<&str>) -> Result<Option<LyricPlace>, Invalid> {
    let Some(cursor) = cursor else { return Ok(None) };
    lyric_place(&cursor::decode(cursor, LYRICS_LABEL, LYRIC_VALUES)?)
        .map(Some)
        .ok_or_else(|| Invalid("cursor is not valid for this list".to_owned()))
}

/// The cursor of the lyrics section's page after `place`.
pub fn lyric_cursor(place: &LyricPlace) -> String {
    cursor::encode(LYRICS_LABEL, &lyric_values(place))
}

/// The page of `limit` matches of `ranked` after `after`, and the cursor to the next if there are
/// more. `ranked` is the search's matches from the `at`th on, of `total` in all, ranked in both
/// steps: all of them on the server; on a device, the window its lyric index gave. A window with
/// no hits has no last match to continue after, so it has no cursor whatever its `total`.
pub fn lyric_page<'a>(
    ranked: &'a RankedLyrics,
    at: usize,
    total: usize,
    after: Option<&LyricPlace>,
    limit: usize,
) -> (&'a [LyricHit], Option<String>) {
    let start = after.map_or(0, |place| ranked.after(place));
    let end = ranked.hits.len().min(start + limit);
    let next_cursor = end
        .checked_sub(1)
        .filter(|_| at + end < total)
        .map(|last| lyric_cursor(&ranked.place(last)));
    (&ranked.hits[start..end], next_cursor)
}

/// `place` as a cursor's values: past the lifted or not, the line's score, the track and the line.
fn lyric_values((rest, hit): &LyricPlace) -> [Value; LYRIC_VALUES] {
    let LyricScore { typos, skipped, prefixes, extra_words } = hit.score;
    [
        Value::Integer((*rest).into()),
        Value::Integer(typos.into()),
        Value::Integer(skipped.into()),
        Value::Integer(prefixes.into()),
        Value::Integer(extra_words.into()),
        Value::Integer(hit.track),
        Value::Integer(hit.line.into()),
    ]
}

/// The place [`lyric_values`] wrote, or `None` for values it could not have.
fn lyric_place(values: &[Value]) -> Option<LyricPlace> {
    let [rest, typos, skipped, prefixes, extra_words, Value::Integer(track), line] = values else {
        return None;
    };
    let score = LyricScore {
        typos: count(typos)?,
        skipped: flag(skipped)?,
        prefixes: count(prefixes)?,
        extra_words: count(extra_words)?,
    };
    Some((flag(rest)?, LyricHit { score, track: *track, line: count(line)? }))
}

/// The keyset of the list sort `name` of the section of `kind`: one of `listTracks`',
/// `listAlbums`', `listArtists`', `listPlaylists`' or `listTags`'. Any other is [`Invalid`].
fn list_sort(kind: Kind, name: &str) -> Result<&'static Sort, Invalid> {
    let name: StrDeserializer<serde::de::value::Error> = name.into_deserializer();
    match kind {
        Kind::Track => TrackSort::deserialize(name).map(TrackSort::sort),
        Kind::Album => AlbumSort::deserialize(name).map(AlbumSort::sort),
        Kind::Artist => ArtistSort::deserialize(name).map(ArtistSort::sort),
        Kind::Playlist => PlaylistSort::deserialize(name).map(PlaylistSort::sort),
        Kind::Tag => TagSort::deserialize(name).map(TagSort::sort),
    }
    .map_err(|_| Invalid(format!("sort must be one the {} list takes", section_type(kind))))
}

/// A search: who searches, in which library, for what, and what it shows them. The server and a
/// device each make one for a search's response or one of its sections.
pub struct Search<'a> {
    pub user: i64,
    pub library: i64,
    pub q: String,
    pub keep: Keep<'a>,
}

/// A page of the section of `kind` of `search`, of `group` for a kind that has groups (a tags
/// section is one type of tag), with `index`, read as `reading` says, as the browse lists show it
/// to the searcher, with the cursor to the next; and where the section finds nothing in a library
/// with music, the names of what it nearly found, as [`response`] names them.
pub fn section(
    conn: &Connection,
    search: Search,
    kind: Kind,
    group: Option<&str>,
    reading: SectionReading,
    index: &Union,
) -> rusqlite::Result<SectionPage> {
    let Search { user, library, q, keep } = search;
    let losses = &keep.hid.losses;
    let (items, next_cursor, total) = match reading {
        SectionReading::Ranked { after, limit } => {
            let found = index.page(&q, kind, group, after.as_ref(), limit as usize, |kind, id| {
                keep.keeps(kind, id)
            });
            let label = label(kind);
            let next_cursor = found.next.map(|rank| cursor::encode(&label, &rank_values(&rank)));
            let FoundPage { ids, total, .. } = found;
            let group = group.map(str::to_owned);
            let found = vec![Matched { kind, group, ids, total }];
            let items = sections(conn, user, library, found, losses)?
                .pop()
                .map_or_else(Vec::new, |section| section.items);
            (items, next_cursor, total)
        }
        SectionReading::Sorted(request) => {
            // Every match, unranked: the sort orders them.
            let ids = index.matching(&q, kind, |kind, id| keep.keeps(kind, id));
            let page = sorted(conn, user, library, kind, group, request, &ids)?;
            let total = usize::try_from(page.total).unwrap_or(0);
            let group = group.map(str::to_owned);
            let found = vec![Matched { kind, group, ids: page.items, total }];
            let items = sections(conn, user, library, found, losses)?
                .pop()
                .map_or_else(Vec::new, |section| section.items);
            (items, page.next_cursor, total)
        }
    };
    // Found nothing, what was nearly found, of this section alone (`requirements/search.md` §8).
    let near_misses = if total == 0 && library_number(conn, library, "track_count")? > 0 {
        near_names(conn, library, &misses(index, &q, &[kind], group, &keep))?
    } else {
        Vec::new()
    };
    Ok(SectionPage { query: q, items, next_cursor, total, near_misses, lyric_coverage: None })
}

/// The IDs of the page `request` asks for of the matches `ids` of `kind`, of `group` for a kind
/// that has groups, sorted as their list sorts them for `user`. The matches are already only what
/// the search keeps. Only their IDs and sort keys are read: their summaries are read after, by ID,
/// as a ranked section's are.
fn sorted(
    conn: &Connection,
    user: i64,
    library: i64,
    kind: Kind,
    group: Option<&str>,
    request: Request,
    ids: &[i64],
) -> rusqlite::Result<Page<i64>> {
    match kind {
        Kind::Track => read_matches(conn, library, &tracks::TRACKS, &["t.id"], request, ids),
        Kind::Album => read_matches(conn, library, &albums::ALBUMS, &["al.id"], request, ids),
        Kind::Artist => read_matches(conn, library, &artists::ARTISTS, &["ar.id"], request, ids),
        // `user`'s own playlists, pinned first, as their list has them.
        Kind::Playlist => {
            let mine = playlists::source(user, library, None);
            read_listed(conn, mine, &["p.id"], request, ids)
        }
        Kind::Tag => {
            let of_type = tags::source(library, group.map(str::to_owned), None);
            read_listed(conn, of_type, &["g.id"], request, ids)
        }
    }
}

/// The IDs of the page `request` asks for of the rows of the list `source` that `ids` names, whose
/// `id` column is the one selected. A user's playlists and a library's tags are few, so the list's
/// own query is narrowed to them rather than walked.
fn read_listed(
    conn: &Connection,
    mut source: Source,
    id: &'static [&'static str],
    request: Request,
    ids: &[i64],
) -> rusqlite::Result<Page<i64>> {
    source.select = id;
    source.filter += &format!(" AND {} IN (SELECT value FROM json_each(?))", id[0]);
    source.params.push(Value::Text(serde_json::to_string(ids).expect("IDs are JSON")));
    request.read(conn, &source, |row| row.get::<_, i64>(0))
}

/// The fewest rows a sorted section's walk reads before it gives up and leads: a few
/// milliseconds' worth, which leading a few thousand matches costs too.
const MIN_WALK: u32 = 10_000;

/// The IDs of the page `request` asks for of the rows of `table` that `ids` names, whose `id`
/// column is the one selected (`design/database.md` §4). Only IDs and sort keys are read, so rows
/// passed over cost little. Many of the table's rows, more than one in [`LEAD_SHARE`], walk the
/// sort's index, keeping those named ([`IdWalk`]), which reads about a page's worth over the share
/// named where they are spread through the sort. Few lead the page, as one JSON array, which
/// sorts them all and so costs what they are; and so does a walk that has read as many rows as
/// there are named, or [`MIN_WALK`] if more, without filling the page, since those named bunch
/// together in the sort, so a page costs at most about twice what leading would.
fn read_matches(
    conn: &Connection,
    library: i64,
    table: &'static Table,
    id: &'static [&'static str],
    request: Request,
    ids: &[i64],
) -> rusqlite::Result<Page<i64>> {
    let total = i64::try_from(ids.len()).unwrap_or(i64::MAX);
    let rows = library_number(conn, library, table.count)?;
    let id_of = |row: &Row| row.get::<_, i64>(0);
    if total.saturating_mul(LEAD_SHARE) <= rows {
        return request.read(conn, &led(conn, library, table, id, ids)?, id_of);
    }
    let named: HashSet<i64> = ids.iter().copied().collect();
    let ids = ids.to_vec();
    let walk = IdWalk {
        keeps: Box::new(move |id| named.contains(&id)),
        // More than none, or they would lead.
        spread: u32::try_from((rows + total - 1) / total).unwrap_or(u32::MAX),
        budget: u32::try_from(total).unwrap_or(u32::MAX).max(MIN_WALK),
        lead: Box::new(move |conn| led(conn, library, table, id, &ids)),
    };
    let walking = table.source(conn, library, None, None)?;
    let walk = Some(Box::new(Walk::Ids(walk)));
    let walking = Source { select: id, joins: "", total: Total::Stored(total), walk, ..walking };
    request.read(conn, &walking, id_of)
}

/// The rows of `table` that `ids` names, led as one JSON array, selecting only their `id`.
fn led(
    conn: &Connection,
    library: i64,
    table: &Table,
    id: &'static [&'static str],
    ids: &[i64],
) -> rusqlite::Result<Source> {
    let source = table.source(conn, library, Some(matches_lead(ids)), None)?;
    let total = Total::Stored(i64::try_from(ids.len()).unwrap_or(i64::MAX));
    Ok(Source { select: id, joins: "", total, ..source })
}

/// The rows `ids` names, to lead a list as one JSON array, however many there are: a search's
/// matches, which the list then sorts, so it costs what they are.
pub fn matches_lead(ids: &[i64]) -> Lead {
    Lead {
        ids: "SELECT value AS id FROM json_each(?)".to_owned(),
        params: vec![Value::Text(serde_json::to_string(ids).expect("IDs are JSON"))],
        size: i64::try_from(ids.len()).unwrap_or(i64::MAX),
    }
}

/// The spec's `SearchResult`: `{"type": "track", "track": {…}}` and so on.
#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum SearchResult {
    Track { track: TrackSummary },
    Album { album: AlbumSummary },
    Artist { artist: ArtistSummary },
    Playlist { playlist: Playlist },
    Tag { tag: Tag },
    Lyric { lyric: LyricMatch },
}

/// The spec's `LyricMatch`: a track found by a line of its lyrics, shown with that line and the
/// line of lyrics on either side.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricMatch {
    track: TrackSummary,
    line: Line,
    before: Vec<String>,
    after: Vec<String>,
}

/// The spec's `LyricMatch.line`.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Line {
    text: String,
    start_ms: Option<u64>,
}

impl LyricMatch {
    /// `track`, found by its line `text`, which starts at `start_ms` if its lyrics are timed,
    /// between the lines `before` and `after` it, each one line or none.
    pub fn new(
        track: TrackSummary,
        text: String,
        start_ms: Option<u64>,
        before: Vec<String>,
        after: Vec<String>,
    ) -> LyricMatch {
        LyricMatch { track, line: Line { text, start_ms }, before, after }
    }
}

/// The best of a search's lyric matches, how many there are in all, and the first as the index
/// found it: a section [`response`] places among the rest by it ([`lyrics_place`]).
pub struct Lyrics {
    pub matches: Vec<LyricMatch>,
    pub total: usize,
    pub first: LyricHit,
}

impl Lyrics {
    /// The lyrics section of a search whose matches, ranked in both steps, begin with `ranked`,
    /// of `total` in all: its first `limit`, as `show` shows them, and its first. `None` when it
    /// found none.
    pub fn best(
        ranked: RankedLyrics,
        total: usize,
        limit: usize,
        show: impl FnOnce(&[LyricHit]) -> rusqlite::Result<Vec<LyricMatch>>,
    ) -> rusqlite::Result<Option<Lyrics>> {
        let RankedLyrics { mut hits, .. } = ranked;
        let Some(first) = hits.first().cloned() else { return Ok(None) };
        hits.truncate(limit);
        Ok(Some(Lyrics { matches: show(&hits)?, total, first }))
    }
}

/// The lyric line of `lyrics` nearest line `at` in the direction `step` goes, if any: one of
/// context.
fn beside(lyrics: &Stored, at: usize, step: impl Fn(usize) -> Option<usize>) -> Vec<String> {
    let mut at = at;
    while let Some(next) = step(at).filter(|&next| next < lyrics.lines.len()) {
        if is_lyric_line(&lyrics.lines[next]) {
            return vec![lyrics.lines[next].clone()];
        }
        at = next;
    }
    Vec::new()
}

/// The matches `hits` in `library` as `user` sees their tracks, each with its line and one line of
/// lyrics on either side, from `stored`, the lyrics of their tracks. A track or line gone since
/// the index was built, or whose lyrics `stored` lacks, is left out, though the search still
/// counts it, in its total and as its first match, so a page can hold fewer than asked.
pub fn lyric_matches(
    conn: &Connection,
    user: i64,
    library: i64,
    hits: &[LyricHit],
    stored: &HashMap<i64, Stored>,
) -> rusqlite::Result<Vec<LyricMatch>> {
    let ids: Vec<i64> = hits.iter().map(|hit| hit.track).collect();
    let mut summaries =
        by_ids(conn, tracks::SELECT, "tracks t", tracks::JOINS, library, &ids, |row| {
            Ok((row.get::<_, i64>(0)?, tracks::list_summary(row)?))
        })?;
    tracks::mark_liked(conn, user, library, summaries.iter_mut().map(|(_, track)| track))?;
    let mut summaries: HashMap<i64, TrackSummary> = summaries.into_iter().collect();
    let mut found = Vec::with_capacity(hits.len());
    for hit in hits {
        let at = usize::from(hit.line);
        let (Some(lyrics), Some(track)) = (stored.get(&hit.track), summaries.remove(&hit.track))
        else {
            continue;
        };
        let Some(text) = lyrics.lines.get(at) else { continue };
        let start_ms = lyrics.starts.as_ref().and_then(|starts| starts.get(at).copied());
        let before = beside(lyrics, at, |at| at.checked_sub(1));
        let after = beside(lyrics, at, |at| at.checked_add(1));
        found.push(LyricMatch::new(track, text.clone(), start_ms, before, after));
    }
    Ok(found)
}

/// One section's matches, as the index found them, to read as [`sections`] shows them.
struct Matched {
    kind: Kind,
    group: Option<String>,
    ids: Vec<i64>,
    total: usize,
}

impl From<Found> for Matched {
    fn from(Found { kind, group, ids, total, .. }: Found) -> Matched {
        Matched { kind, group, ids, total }
    }
}

impl SectionPage {
    /// A page of the lyrics section of a search for `q`: `matches`, of `total`, and the cursor to
    /// the next. Lyrics are not names, so none nearly matched is offered.
    pub fn lyrics(
        q: String,
        matches: Vec<LyricMatch>,
        next_cursor: Option<String>,
        total: usize,
    ) -> SectionPage {
        let items = matches.into_iter().map(|lyric| SearchResult::Lyric { lyric }).collect();
        SectionPage {
            query: q,
            items,
            next_cursor,
            total,
            near_misses: Vec::new(),
            lyric_coverage: None,
        }
    }

    /// The page saying `coverage` of the lyrics it searched.
    pub fn covering(mut self, coverage: Option<LyricCoverage>) -> SectionPage {
        self.lyric_coverage = coverage;
        self
    }
}

/// An index of `user`'s own playlists in `library`, Liked Songs among them, searched with the
/// library's index ([`Union`]). A user has hundreds of playlists at most, so it is built for each
/// search rather than kept, and no one else's playlist is ever in it (`requirements/search.md`
/// §5).
pub fn mine(conn: &Connection, user: i64, library: i64) -> rusqlite::Result<Index> {
    let mut builder = IndexBuilder::default();
    let mut rows = conn
        .prepare_cached("SELECT id, title FROM playlists WHERE user_id = ?1 AND library_id = ?2")?;
    let mut rows = rows.query([user, library])?;
    while let Some(row) = rows.next()? {
        builder.add(Document::from_playlist(row.get(0)?, row.get(1)?));
    }
    Ok(builder.finish())
}

/// `found`, with only the tags of `tag_type` if it names one: each type of tag is its own section,
/// so keeping one type leaves the rest as ranked.
pub fn of_tag_type(mut found: Vec<Found>, tag_type: Option<&str>) -> Vec<Found> {
    if let Some(tag_type) = tag_type {
        found.retain(|section| {
            section.kind != Kind::Tag || section.group.as_deref() == Some(tag_type)
        });
    }
    found
}

/// Calls `add` with each of the library's tracks, albums, artists and tags, as the core's rule
/// makes them documents, one row at a time, so that none of them need be held at once. A tag is in
/// the section of its type and weighs the tracks that carry it; one that no track carries, which
/// the scanner is about to delete, has nothing to show and is left out.
pub fn documents(
    conn: &Connection,
    library: i64,
    mut add: impl FnMut(Document),
) -> rusqlite::Result<()> {
    let mut tracks = conn.prepare_cached("SELECT id, title FROM tracks WHERE library_id = ?1")?;
    let mut rows = tracks.query([library])?;
    while let Some(row) = rows.next()? {
        add(Document::from_track(row.get(0)?, row.get(1)?));
    }
    let mut albums = conn.prepare_cached("SELECT id, title FROM albums WHERE library_id = ?1")?;
    let mut rows = albums.query([library])?;
    while let Some(row) = rows.next()? {
        if let Some(album) = Document::from_album(row.get(0)?, row.get(1)?) {
            add(album);
        }
    }
    let mut artists = conn.prepare_cached("SELECT id, name FROM artists WHERE library_id = ?1")?;
    let mut rows = artists.query([library])?;
    while let Some(row) = rows.next()? {
        if let Some(artist) = Document::from_artist(row.get(0)?, row.get(1)?) {
            add(artist);
        }
    }
    let mut tags = conn.prepare_cached(
        "SELECT id, type, name, track_count FROM tags WHERE library_id = ?1 AND track_count > 0",
    )?;
    let mut rows = tags.query([library])?;
    while let Some(row) = rows.next()? {
        add(tag(row)?);
    }
    Ok(())
}

/// The tag of a row of `id, type, name, track_count`, as a document.
fn tag(row: &Row) -> rusqlite::Result<Document> {
    let tracks = u64::try_from(row.get::<_, i64>(3)?).unwrap_or(0);
    Ok(Document::from_tag(row.get(0)?, row.get(1)?, row.get(2)?, tracks))
}

/// Where a read of a library's documents in batches stands ([`documents_from`]): the table it is
/// in (tracks, albums, artists, then tags) and the lowest ID of it not yet read.
#[derive(Debug, Default)]
pub struct Reading {
    table: usize,
    from: i64,
}

/// Calls `add` with up to `limit` of the library's [`documents`], the same ones in all, from
/// where `reading` stands, which it moves on; says whether that was all of them. Each table is
/// read in ID order, by its primary key rather than an index, as a device's file, which holds the
/// one library, is best read; the server's database holds many, so it reads [`documents`].
/// Rows changed between two calls may be missed or read twice: the caller starts again then.
pub fn documents_from(
    conn: &Connection,
    library: i64,
    reading: &mut Reading,
    limit: usize,
    mut add: impl FnMut(Document),
) -> rusqlite::Result<bool> {
    /// The tables read, in `reading.table` order, with the columns each document is made from
    /// and any condition beyond the library's, as [`documents`] reads them.
    const TABLES: [(&str, &str, &str); 4] = [
        ("tracks", "title", ""),
        ("albums", "title", ""),
        ("artists", "name", ""),
        ("tags", "type, name, track_count", "AND track_count > 0"),
    ];
    let mut left = limit;
    while let Some(&(table, columns, condition)) = TABLES.get(reading.table) {
        let mut statement = conn.prepare_cached(&format!(
            "SELECT id, {columns} FROM {table} NOT INDEXED \
             WHERE library_id = ?1 AND id >= ?2 {condition} ORDER BY id LIMIT ?3"
        ))?;
        let mut rows = statement.query(params![
            library,
            reading.from,
            i64::try_from(left).unwrap_or(i64::MAX)
        ])?;
        while let Some(row) = rows.next()? {
            let id: i64 = row.get(0)?;
            let document = match reading.table {
                0 => Some(Document::from_track(id, row.get(1)?)),
                1 => Document::from_album(id, row.get(1)?),
                2 => Document::from_artist(id, row.get(1)?),
                _ => Some(tag(row)?),
            };
            document.into_iter().for_each(&mut add);
            reading.from = id + 1;
            left -= 1;
        }
        if left == 0 {
            return Ok(false);
        }
        reading.table += 1;
        reading.from = 0;
    }
    Ok(true)
}

/// The search index of the library, built from its [`documents`] as they are read.
pub fn index(conn: &Connection, library: i64) -> rusqlite::Result<Index> {
    let mut builder = IndexBuilder::default();
    documents(conn, library, |document| builder.add(document))?;
    Ok(builder.finish())
}

/// How many matches a search for `q` returns in each section, from its `sectionLimit`: 5 unless
/// it names 1 to 50. [`Invalid`] for an empty `q`.
pub fn section_limit(q: &str, section_limit: Option<usize>) -> Result<usize, Invalid> {
    if q.is_empty() {
        return Err(Invalid("q must not be empty".to_owned()));
    }
    let limit = section_limit.unwrap_or(5);
    if !(1..=50).contains(&limit) {
        return Err(Invalid("sectionLimit must be from 1 to 50".to_owned()));
    }
    Ok(limit)
}

/// The kinds of names to search for the comma-separated section `types`, and whether they ask
/// for lyrics.
pub fn kinds(types: &str) -> Result<(Vec<Kind>, bool), Invalid> {
    let mut kinds = Vec::new();
    let mut lyrics = false;
    for section in types.split(',') {
        match SectionType::named(section) {
            Some(SectionType::Kind(kind)) => kinds.push(kind),
            Some(SectionType::Lyrics) => lyrics = true,
            None => {
                return Err(Invalid(
                    "types must be tracks, albums, artists, playlists, tags, or lyrics".to_owned(),
                ));
            }
        }
    }
    Ok((kinds, lyrics))
}

/// For each kind in `Kind::ALL` order, the IDs of the rows of `library` of it that carry the
/// tags `filter` names, as each list's own filter links them ([`Tags::ids`]): none for a kind not
/// in `kinds`. The caller asks only for a filter that names tags; for one that names none every
/// set is empty.
pub fn tagged(
    conn: &Connection,
    library: i64,
    filter: &TagFilter,
    kinds: &[Kind],
) -> rusqlite::Result<[HashSet<i64>; Kind::ALL.len()]> {
    let mut sets: [HashSet<i64>; Kind::ALL.len()] = Default::default();
    for &kind in kinds {
        let tagged: &Tagged = match kind {
            Kind::Track => &tracks::TAGGED,
            Kind::Album => &albums::TAGGED,
            Kind::Artist => &artists::TAGGED,
            // A playlist or a tag carries no tags, so a filter keeps none of them.
            Kind::Playlist | Kind::Tag => continue,
        };
        let ids = Tags::read(conn, library, tagged, filter)?.ids(conn, tagged)?;
        sets[kind as usize] = ids.unwrap_or_default();
    }
    Ok(sets)
}

/// What `user` hid of `library`, as a search leaves it out: by [`Kind`], the tracks they hid and
/// the albums and artists every track of which they hid, with the albums and artists the tags
/// `filter` names reach only through hidden tracks; and what the hidden tracks take from the
/// counts of the albums and artists found.
pub struct Hid {
    sets: [HashSet<i64>; Kind::ALL.len()],
    losses: Losses,
}

impl Hid {
    /// Reads what `user` hid in `library`, for a search filtered by `filter` and narrowed to
    /// `within`.
    pub fn read(
        conn: &Connection,
        user: i64,
        library: i64,
        filter: &TagFilter,
        within: Option<Within>,
    ) -> rusqlite::Result<Hid> {
        let losses = hidden::losses(conn, user, library)?;
        // By `Kind`, as the tagged sets are.
        let mut sets: [HashSet<i64>; Kind::ALL.len()] = Default::default();
        sets[Kind::Track as usize] = hidden::ids(conn, user, library)?;
        sets[Kind::Album as usize] = losses.whole_albums.iter().copied().collect();
        sets[Kind::Artist as usize] = losses.whole_artists.iter().copied().collect();
        sets[Kind::Tag as usize] = hidden::tags(conn, user, library)?.into_iter().collect();
        if !filter.is_empty() && !sets[Kind::Track as usize].is_empty() {
            let albums = losses.albums.iter().map(|(&album, loss)| (album, &loss.tags));
            let tagged = &albums::TAGGED;
            let lost = Tags::read(conn, library, tagged, filter)?.lost(conn, tagged, albums)?;
            sets[Kind::Album as usize].extend(lost);
            let artists = losses.artists.iter().map(|(&artist, loss)| (artist, &loss.tags));
            let tagged = &artists::TAGGED;
            let lost = Tags::read(conn, library, tagged, filter)?.lost(conn, tagged, artists)?;
            sets[Kind::Artist as usize].extend(lost);
        }
        // A container holds, for everyone, what reaches it only through tracks they hid: a tag the
        // albums and artists only those tracks bring it to, and an artist the albums they do not
        // own that only those tracks credit them on. Left out here, as the tag's and the artist's
        // own lists leave them out.
        match within {
            Some(Within::Tag(tag)) => {
                let only_hidden = |tags: &HashSet<i64>| tags.contains(&tag);
                let albums = losses.albums.iter().filter(|(_, loss)| only_hidden(&loss.tags));
                sets[Kind::Album as usize].extend(albums.map(|(&album, _)| album));
                let artists = losses.artists.iter().filter(|(_, loss)| only_hidden(&loss.tags));
                sets[Kind::Artist as usize].extend(artists.map(|(&artist, _)| artist));
            }
            Some(Within::Artist(artist)) => {
                if let Some(loss) = losses.artists.get(&artist) {
                    sets[Kind::Album as usize].extend(&loss.featured_albums);
                }
            }
            Some(Within::Album(_) | Within::Playlist(_)) | None => {}
        }
        Ok(Hid { sets, losses })
    }

    /// Whether the row `id` of `kind` is hidden, so a search leaves it out.
    pub fn contains(&self, kind: Kind, id: i64) -> bool {
        self.sets[kind as usize].contains(&id)
    }
}

/// Whether a search shows a match: what the caller hid is left out, and so, under a tag filter, is
/// what lacks the tags, and, narrowed to a container, what it does not hold. `search` and
/// `searchSection` keep by it, on the server and on a device.
pub struct Keep<'a> {
    hid: &'a Hid,
    /// By [`Kind`], what has the tags, under a tag filter.
    tagged: Option<&'a [HashSet<i64>; Kind::ALL.len()]>,
    /// By [`Kind`], what the container holds, narrowed to one.
    held: Option<&'a [HashSet<i64>; Kind::ALL.len()]>,
}

impl<'a> Keep<'a> {
    pub fn new(
        hid: &'a Hid,
        tagged: Option<&'a [HashSet<i64>; Kind::ALL.len()]>,
        held: Option<&'a [HashSet<i64>; Kind::ALL.len()]>,
    ) -> Keep<'a> {
        Keep { hid, tagged, held }
    }

    /// Whether the search shows the row `id` of `kind`.
    pub fn keeps(&self, kind: Kind, id: i64) -> bool {
        !self.hid.contains(kind, id)
            && self.tagged.is_none_or(|tagged| tagged[kind as usize].contains(&id))
            && self.held.is_none_or(|held| held[kind as usize].contains(&id))
    }

    /// The tracks the search keeps, as two sets, each ascending: those it leaves out for being
    /// hidden, and, under a tag filter or narrowed to a container, the only ones it may keep (those
    /// both keep). A track is kept as [`keeps`](Keep::keeps) keeps it exactly when it is not in
    /// the first and is in the second if there is one.
    pub fn tracks(&self) -> (Vec<i64>, Option<Vec<i64>>) {
        /// `ids`, ascending.
        fn ascending<'s>(ids: impl Iterator<Item = &'s i64>) -> Vec<i64> {
            let mut ids: Vec<i64> = ids.copied().collect();
            ids.sort_unstable();
            ids
        }
        let track = Kind::Track as usize;
        let mut sets = [self.tagged, self.held].into_iter().flatten().map(|sets| &sets[track]);
        let only = sets.next().map(|first| match sets.next() {
            Some(second) => ascending(first.intersection(second)),
            None => ascending(first.iter()),
        });
        (ascending(self.hid.sets[track].iter()), only)
    }
}

/// The spec's name for the section of `kind`.
fn section_type(kind: Kind) -> &'static str {
    match kind {
        Kind::Track => "tracks",
        Kind::Album => "albums",
        Kind::Artist => "artists",
        Kind::Playlist => "playlists",
        Kind::Tag => "tags",
    }
}

/// The response to `search`, which found `found`: the summaries of what the index found, as the
/// browse lists show them to the searcher, the names of its `misses` where it found nothing, and
/// whether the library holds no track at all.
pub fn response(
    conn: &Connection,
    search: Search,
    found: Vec<Found>,
    misses: &[(Kind, i64)],
    lyrics: Option<Lyrics>,
) -> rusqlite::Result<SearchResponse> {
    let Search { user, library, q, keep } = search;
    // Lyrics go among the names by how well their first line matched, never before a name
    // matched exactly (`design/search.md` §2.3), so they lead, and give the top result, only when
    // they match better than any name.
    let mut found = found;
    let place = lyrics.as_ref().map_or(found.len(), |lyrics| lyrics_place(&found, &lyrics.first));
    let after: Vec<Matched> = found.split_off(place).into_iter().map(Matched::from).collect();
    let before: Vec<Matched> = found.into_iter().map(Matched::from).collect();
    let mut sections = self::sections(conn, user, library, before, &keep.hid.losses)?;
    if let Some(Lyrics { matches, total, .. }) = lyrics.filter(|lyrics| !lyrics.matches.is_empty())
    {
        let items = matches.into_iter().map(|lyric| SearchResult::Lyric { lyric }).collect();
        sections.push(Section { kind: "lyrics", tag_type: None, items, total });
    }
    sections.extend(self::sections(conn, user, library, after, &keep.hid.losses)?);
    let library_empty = library_number(conn, library, "track_count")? == 0;
    // Nothing found in a library with music: what was nearly found (`requirements/search.md` §8).
    let near_misses = if sections.is_empty() && !library_empty {
        near_names(conn, library, misses)?
    } else {
        Vec::new()
    };
    Ok(SearchResponse {
        query: q,
        top: sections.first().map(|section| section.items[0].clone()),
        sections,
        near_misses,
        library_empty,
        lyric_coverage: None,
    })
}

/// How many near misses a search that found nothing offers.
const NEAR_MISSES: usize = 3;

/// How many near misses are read to offer [`NEAR_MISSES`]: more, since one gone since the index
/// was built is left out.
const NEAR_MISSES_READ: usize = 10;

/// What a search for `q` of `kinds` in `both` nearly found, of what `keep` keeps, so as narrowed
/// and without what the caller hid, and of tags only those of `tag_type` if it names one: a few
/// more than are offered, nearest first, for [`response`] to name. They are offered only when the
/// search found nothing, which its caller checks first. Matching the whole vocabulary again takes
/// a while, so a caller that can runs it off its async threads.
pub fn misses(
    both: &Union,
    q: &str,
    kinds: &[Kind],
    tag_type: Option<&str>,
    keep: &Keep,
) -> Vec<(Kind, i64)> {
    both.near_misses(q, kinds, tag_type, NEAR_MISSES_READ, |kind, id| keep.keeps(kind, id))
}

/// The names of `misses` in `library`, as their own pages name them, at most [`NEAR_MISSES`] of
/// them, nearest first. One gone since the index was built is left out.
fn near_names(
    conn: &Connection,
    library: i64,
    misses: &[(Kind, i64)],
) -> rusqlite::Result<Vec<String>> {
    let mut names: Vec<String> = Vec::new();
    for &(kind, id) in misses {
        let sql = match kind {
            Kind::Track => "SELECT title FROM tracks WHERE library_id = ?1 AND id = ?2",
            Kind::Album => "SELECT title FROM albums WHERE library_id = ?1 AND id = ?2",
            Kind::Artist => "SELECT name FROM artists WHERE library_id = ?1 AND id = ?2",
            // Only the caller's own are in the index searched ([`mine`]).
            Kind::Playlist => "SELECT title FROM playlists WHERE library_id = ?1 AND id = ?2",
            Kind::Tag => "SELECT name FROM tags WHERE library_id = ?1 AND id = ?2",
        };
        let row: Option<Option<String>> =
            conn.prepare_cached(sql)?.query_row([library, id], |row| row.get(0)).optional()?;
        let Some(Some(name)) = row else { continue };
        names.push(name);
        if names.len() == NEAR_MISSES {
            break;
        }
    }
    Ok(names)
}

/// The summaries of what the index found, a section for each kind that has any left to show, as
/// the browse lists show them to `user`, whose hidden tracks take `losses` from them.
fn sections(
    conn: &Connection,
    user: i64,
    library: i64,
    found: Vec<Matched>,
    losses: &Losses,
) -> rusqlite::Result<Vec<Section>> {
    let mut sections = Vec::with_capacity(found.len());
    for section in found {
        let ids = &section.ids;
        let items = match section.kind {
            Kind::Track => {
                let mut found =
                    by_ids(conn, tracks::SELECT, "tracks t", tracks::JOINS, library, ids, |row| {
                        tracks::list_summary(row)
                    })?;
                tracks::mark_liked(conn, user, library, &mut found)?;
                found.into_iter().map(|track| SearchResult::Track { track }).collect()
            }
            Kind::Album => by_ids(conn, albums::SELECT, "albums al", "", library, ids, |row| {
                let mut album = albums::summary(row)?;
                album.lose(losses);
                Ok(SearchResult::Album { album })
            })?,
            Kind::Artist => by_ids(conn, artists::SELECT, "artists ar", "", library, ids, |row| {
                let mut artist = artists::summary(row)?;
                artist.lose(losses);
                Ok(SearchResult::Artist { artist })
            })?,
            Kind::Tag => by_ids(conn, tags::SELECT, "tags g", "", library, ids, |row| {
                let mut tag = tags::tag(row)?;
                tag.lose(losses);
                Ok(SearchResult::Tag { tag })
            })?,
            // Only the caller's own are in the index searched ([`mine`]), so these are theirs.
            Kind::Playlist => {
                let lost = hidden::playlists(conn, user, library)?;
                by_ids(conn, playlists::SELECT, "playlists p", "", library, ids, |row| {
                    let mut playlist = playlists::playlist(row)?;
                    playlist.lose_from(&lost);
                    Ok(SearchResult::Playlist { playlist })
                })?
            }
        };
        // Gone since the index was built: nothing of it is left to show.
        if !items.is_empty() {
            let kind = section_type(section.kind);
            sections.push(Section { kind, tag_type: section.group, items, total: section.total });
        }
    }
    Ok(sections)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rank() -> Rank {
        let score = Score { inexact: true, typos: 2, skipped: false, prefixes: 1, extra_words: 3 };
        let words = vec!["ca".to_owned(), "va".to_owned()];
        Rank { score, weight: Reverse(12), words, id: -4 }
    }

    #[test]
    fn a_rank_reads_back_from_its_cursor() {
        let cursor = cursor::encode(&label(Kind::Track), &rank_values(&rank()));
        assert_eq!(after(Some(&cursor), Kind::Track).unwrap(), Some(rank()));
        assert!(after(Some(&cursor), Kind::Album).is_err(), "another section's");
    }

    #[test]
    fn values_no_rank_has_are_refused() {
        for (at, value) in [(0, Value::Integer(2)), (1, Value::Integer(-1)), (5, Value::Null)] {
            let mut values = rank_values(&rank());
            values[at] = value;
            let cursor = cursor::encode(&label(Kind::Track), &values);
            assert!(after(Some(&cursor), Kind::Track).is_err(), "{values:?}");
        }
    }

    fn place() -> LyricPlace {
        let score = LyricScore { typos: 1, skipped: true, prefixes: 0, extra_words: 4 };
        (true, LyricHit { score, track: 9, line: 3 })
    }

    #[test]
    fn a_lyric_place_reads_back_from_its_cursor() {
        assert_eq!(lyric_after(Some(&lyric_cursor(&place()))).unwrap(), Some(place()));
        let cursor = cursor::encode(&label(Kind::Track), &rank_values(&rank()));
        assert!(lyric_after(Some(&cursor)).is_err(), "another section's");
    }

    #[test]
    fn the_lines_beside_a_match_are_the_nearest_lyric_lines() {
        let stored = Stored::new(Some("one\n\n[Chorus]\ntwo".to_owned()), None);
        assert_eq!(
            (
                beside(&stored, 0, |at| at.checked_add(1)),
                beside(&stored, 3, |at| at.checked_sub(1))
            ),
            (vec!["two".to_owned()], vec!["one".to_owned()])
        );
        assert!(beside(&stored, 0, |at| at.checked_sub(1)).is_empty());
    }

    #[test]
    fn values_no_lyric_place_has_are_refused() {
        let line = Value::Integer(i64::from(u16::MAX) + 1);
        for (at, value) in [(0, Value::Integer(2)), (1, Value::Integer(-1)), (6, line)] {
            let mut values = lyric_values(&place());
            values[at] = value;
            let cursor = cursor::encode(LYRICS_LABEL, &values);
            assert!(lyric_after(Some(&cursor)).is_err(), "{values:?}");
        }
    }
}
