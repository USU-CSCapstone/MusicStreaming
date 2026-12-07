//! The catalog's shared queries by name, as the API's operations are named
//! (`crates/catalog/parity/`): [`answer`] gives one's JSON from parameters spelled as the API's
//! query and path parameters. A device answers its reads with it, and the parity test asks the
//! server's database and a device's the same way. The server's handlers keep their own.
//!
//! A device searches lyrics in steps (`design/search.md` §2.6): [`lyric_plan`] says what its lyric
//! index is asked, the index gives a window of matches, and [`answer_lyrics`] answers with them and
//! the lyrics of their tracks.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::fmt::{self, Write};

use jewelcase_core::{
    Index, Kind, LyricPlace, RankedLyrics, Stored, Union, Window, lift_phrases, list_hash,
    searches_lyrics, wants_phrases,
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::albums::{self, AlbumSort};
use crate::artists::{self, ArtistSort};
use crate::credit::ArtistCredit;
use crate::downloads::{Found, lyric_tracks, sidecar_attached};
use crate::page::{self, Order, Request, Totals};
use crate::playlists::{self, PlaylistSort};
use crate::recipes::{self, Recipe};
use crate::search::LyricCoverage;
use crate::tag_filter::{TagFilter, Tags};
use crate::tags::{self, TagSort};
use crate::tracks::{self, TrackOrder, TrackSort};
use crate::within::{self, Held, Within};
use crate::{AnyId, Id, Invalid, hidden, recent_searches, search};

/// Why a query could not be answered; the message says why, safe to show a client.
#[derive(Debug)]
pub struct Error(String);

impl fmt::Display for Error {
    /// Writes the message alone.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

impl From<Invalid> for Error {
    /// Keeps the API's own reason for refusing the parameters.
    fn from(Invalid(why): Invalid) -> Error {
        Error(why)
    }
}

impl From<rusqlite::Error> for Error {
    /// Reports a failed query by SQLite's message.
    fn from(error: rusqlite::Error) -> Error {
        Error(error.to_string())
    }
}

impl From<serde_json::Error> for Error {
    /// Reports parameters that do not parse as a request of the operation.
    fn from(error: serde_json::Error) -> Error {
        Error(format!("invalid params: {error}"))
    }
}

impl From<playlists::ItemsError> for Error {
    /// Reports a refused playlist cursor, a missing playlist or an incomplete page by the error's
    /// own message.
    fn from(error: playlists::ItemsError) -> Error {
        Error(error.to_string())
    }
}

/// A `listTracks` request's parameters, as the API spells them in a query. Like the server's
/// handlers, each takes the API's default for what it leaves out.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TrackParams {
    #[serde(default)]
    sort: TrackSort,
    #[serde(default)]
    order: Order,
    album_id: Option<AnyId>,
    artist_id: Option<AnyId>,
    artist_credit: Option<ArtistCredit>,
    tag_all: Option<String>,
    tag_any: Option<String>,
    cursor: Option<String>,
    limit: Option<u32>,
}

/// A `listAlbums` request's parameters.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AlbumParams {
    #[serde(default)]
    sort: AlbumSort,
    #[serde(default)]
    order: Order,
    artist_id: Option<AnyId>,
    artist_credit: Option<ArtistCredit>,
    tag_all: Option<String>,
    tag_any: Option<String>,
    cursor: Option<String>,
    limit: Option<u32>,
}

/// A `listArtists` request's parameters.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ArtistParams {
    #[serde(default)]
    sort: ArtistSort,
    #[serde(default)]
    order: Order,
    tag_all: Option<String>,
    tag_any: Option<String>,
    cursor: Option<String>,
    limit: Option<u32>,
}

/// A `listTags` request's parameters.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TagParams {
    #[serde(default)]
    sort: TagSort,
    #[serde(default)]
    order: Order,
    r#type: Option<String>,
    q: Option<String>,
    cursor: Option<String>,
    limit: Option<u32>,
}

/// A `listPlaylists` request's parameters.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PlaylistParams {
    #[serde(default)]
    sort: PlaylistSort,
    #[serde(default)]
    order: Order,
    q: Option<String>,
    cursor: Option<String>,
    limit: Option<u32>,
}

/// A `listPlaylistItems` request's parameters, with its path's playlist.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ItemParams {
    playlist_id: String,
    cursor: Option<String>,
    limit: Option<u32>,
}

/// A `listHiddenTracks` request's parameters.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HiddenParams {
    order: Option<Order>,
    cursor: Option<String>,
    limit: Option<u32>,
}

/// A `listRecentSearches` request's parameters: none.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoParams {}

/// A `search` request's parameters.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SearchParams {
    q: String,
    types: Option<String>,
    tag_type: Option<String>,
    within: Option<String>,
    tag_all: Option<String>,
    tag_any: Option<String>,
    section_limit: Option<usize>,
}

/// A `searchSection` request's parameters: its path's `section`, and its query.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SectionParams {
    section: String,
    q: String,
    tag_type: Option<String>,
    within: Option<String>,
    sort: Option<String>,
    order: Option<Order>,
    cursor: Option<String>,
    limit: Option<u32>,
    tag_all: Option<String>,
    tag_any: Option<String>,
}

/// A `listTracksByIds` request's parameters.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IdsParams {
    ids: String,
}

/// A recipe's parameters.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RecipeParams {
    recipe: Recipe,
}

/// The number of the canonical ID that `params` (JSON text of an object) holds under `key`, as a
/// `get*` operation's path parameter; an error if it is missing or not canonical.
fn path_id(params: &str, key: &str) -> Result<i64, Error> {
    let mut fields: HashMap<String, String> = serde_json::from_str(params)?;
    fields
        .remove(key)
        .as_deref()
        .and_then(Id::canonical)
        .map(|Id(id)| id)
        .ok_or_else(|| Error(format!("invalid params: {key} is not an ID")))
}

/// A canonical ID's number, or an error naming `what`.
pub fn number(id: &str, what: &str) -> Result<i64, Error> {
    Id::canonical(id).map(|Id(id)| id).ok_or_else(|| Error(format!("{what} is not an ID")))
}

/// `value` as the JSON text of a query's answer, written once.
fn json<T: Serialize>(value: T) -> Result<String, Error> {
    Ok(serde_json::to_string(&value)?)
}

/// The error a search narrowed to a container gives where it names nothing there could be, or
/// one out of the user's reach, as the server's `404`.
fn not_found() -> Error {
    Error("within names nothing in reach".to_owned())
}

/// The container `within` names, if a search is narrowed to one.
fn container(within: Option<&str>) -> Result<Option<Within>, Error> {
    within.map(|within| Within::parse(within)?.ok_or_else(not_found)).transpose()
}

/// What the container `within` holds for `user`, if a search is narrowed to one, as `hid` leaves
/// it: an error where it is out of the user's reach.
fn held(
    conn: &Connection,
    user: i64,
    library: i64,
    within: Option<Within>,
    hid: &search::Hid,
) -> Result<Option<Held>, Error> {
    let held = within.map(|within| within::read(conn, user, library, within)).transpose()?;
    within::reached(within, held.flatten(), hid).map_err(|_| not_found())
}

/// The search index, or the error a search gives without one.
fn built(index: Option<&Index>) -> Result<&Index, Error> {
    index.ok_or_else(|| Error("the search index is not built".to_owned()))
}

/// A `search` request's parameters, checked as the server checks them before it reads anything.
struct Searching {
    /// The parameters as given.
    p: SearchParams,
    /// How many matches each section shows.
    limit: usize,
    /// The kinds of names searched.
    kinds: Vec<Kind>,
    /// Whether it asks for lyrics.
    lyrics: bool,
    /// The tags its matches must carry.
    filter: TagFilter,
    /// The container it is narrowed to.
    within: Option<Within>,
}

impl Searching {
    /// The search `params` asks for, or the error the server refuses it with.
    fn read(params: &str) -> Result<Searching, Error> {
        let p: SearchParams = serde_json::from_str(params)?;
        let limit = search::section_limit(&p.q, p.section_limit)?;
        let (kinds, lyrics) = match p.types.as_deref() {
            None => (search::SEARCHED.to_vec(), true),
            Some(types) => search::kinds(types)?,
        };
        let filter = TagFilter::new(p.tag_all.as_deref(), p.tag_any.as_deref())?;
        let within = container(p.within.as_deref())?;
        Ok(Searching { p, limit, kinds, lyrics, filter, within })
    }

    /// Whether it searches lyrics: it asks for them, with a query long enough.
    fn searches_lyrics(&self) -> bool {
        self.lyrics && searches_lyrics(&self.p.q)
    }

    /// The kinds whose rows it keeps: those searched, and tracks when lyrics are, since a lyric
    /// match is kept as its track is.
    fn kept_kinds(&self) -> Vec<Kind> {
        let mut kinds = self.kinds.clone();
        if self.lyrics && !kinds.contains(&Kind::Track) {
            kinds.push(Kind::Track);
        }
        kinds
    }
}

/// A page of the lyrics section as a `searchSection` request's parameters ask for it, checked as
/// the server checks them.
struct LyricReading {
    /// The query.
    q: String,
    /// How many matches the page shows.
    limit: u32,
    /// The place it continues after, from its cursor.
    after: Option<LyricPlace>,
    /// The tags its matches' tracks must carry.
    filter: TagFilter,
    /// The container it is narrowed to.
    within: Option<Within>,
}

impl LyricReading {
    /// The page `p` asks for, or the error the server refuses it with: a sort, a bad page or
    /// cursor, a container that names nothing, or a filter of too many tags.
    fn read(p: SectionParams) -> Result<LyricReading, Error> {
        if p.sort.is_some() || p.order.is_some() {
            return Err(Error("this section has no sorts".to_owned()));
        }
        let limit = page::limit(p.limit)?;
        let after = search::lyric_after(p.cursor.as_deref())?;
        let within = container(p.within.as_deref())?;
        let filter = TagFilter::new(p.tag_all.as_deref(), p.tag_any.as_deref())?;
        Ok(LyricReading { q: p.q, limit, after, filter, within })
    }
}

/// A `searchSection` request's parameters and the section they name, or the error the server
/// refuses them with: an empty `q`, or no section of that name.
fn section_params(params: &str) -> Result<(SectionParams, search::SectionType), Error> {
    let p: SectionParams = serde_json::from_str(params)?;
    if p.q.is_empty() {
        return Err(Error("q must not be empty".to_owned()));
    }
    let section = search::SectionType::named(&p.section)
        .ok_or_else(|| Error(format!("no section {}", p.section)))?;
    Ok((p, section))
}

/// What a search keeps, as [`search::Keep`] keeps by it: what the user hid, and, under a tag
/// filter or narrowed to a container, what has the tags or what it holds.
struct Kept {
    /// What the user hid.
    hid: search::Hid,
    /// By [`Kind`], what carries the tags, under a tag filter.
    tagged: Option<[HashSet<i64>; Kind::ALL.len()]>,
    /// By [`Kind`], what the container holds, narrowed to one.
    held: Option<Held>,
}

impl Kept {
    /// What a search of `user` in `library` filtered by `filter` and narrowed to `within` keeps of
    /// `kinds`: an error where the container is out of the user's reach.
    fn read(
        conn: &Connection,
        user: i64,
        library: i64,
        filter: &TagFilter,
        kinds: &[Kind],
        within: Option<Within>,
    ) -> Result<Kept, Error> {
        let tagged = if filter.is_empty() {
            None
        } else {
            Some(search::tagged(conn, library, filter, kinds)?)
        };
        let hid = search::Hid::read(conn, user, library, filter, within)?;
        let held = held(conn, user, library, within, &hid)?;
        Ok(Kept { hid, tagged, held })
    }

    /// Whether the search shows a match, by what it keeps.
    fn keep(&self) -> search::Keep<'_> {
        search::Keep::new(&self.hid, self.tagged.as_ref(), self.held.as_ref())
    }
}

/// What a device's lyric index is asked for a search's lyrics, in the form
/// [`window`](jewelcase_core::window) takes it, and what the plan read for its answer
/// ([`answer_lyrics`]), which is not read again. It is of the file as it stood when it was made:
/// the caller answers with it only while the file is unchanged.
pub struct LyricPlan {
    /// Whether the search searches lyrics: it asks for them, with a query long enough. When it
    /// does not, the rest is left empty.
    pub searches: bool,
    /// Whether the query can be a phrase ([`wants_phrases`]).
    pub phrase: bool,
    /// The tracks the search leaves out for being hidden, ascending.
    pub exclude: Vec<i64>,
    /// Under a tag filter or narrowed to a container, the only tracks it may keep, ascending.
    pub include: Option<Vec<i64>>,
    /// The place the page continues after, from a lyrics section's cursor.
    pub after: Option<LyricPlace>,
    /// How many matches are shown: a search's section limit or a section's page limit.
    pub limit: usize,
    /// The search as its answer is asked for.
    asked: Asked,
}

/// A planned search as its answer needs it: who asked, the operation and its parameters, and,
/// when it searches lyrics, what it keeps, read once by [`lyric_plan`].
struct Asked {
    /// The user who searches.
    user: i64,
    /// The library searched.
    library: i64,
    /// The operation, `search` or `searchSection`.
    name: &'static str,
    /// The parameters, as given.
    params: String,
    /// What the search keeps, when it searches lyrics.
    kept: Option<Kept>,
}

impl fmt::Debug for LyricPlan {
    /// The plan's public fields: what it read for its answer is left out.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("LyricPlan")
            .field("searches", &self.searches)
            .field("phrase", &self.phrase)
            .field("exclude", &self.exclude)
            .field("include", &self.include)
            .field("after", &self.after)
            .field("limit", &self.limit)
            .finish_non_exhaustive()
    }
}

impl LyricPlan {
    /// The plan of a search that searches no lyrics, asked as `asked`.
    fn none(asked: Asked) -> LyricPlan {
        LyricPlan {
            searches: false,
            phrase: false,
            exclude: Vec::new(),
            include: None,
            after: None,
            limit: 0,
            asked,
        }
    }

    /// The plan of a search for `q` that keeps what `kept` keeps, of `limit` matches after
    /// `after`, asked as `asked`, which takes `kept` for its answer.
    fn new(
        q: &str,
        kept: Kept,
        after: Option<LyricPlace>,
        limit: usize,
        asked: Asked,
    ) -> LyricPlan {
        let (exclude, include) = kept.keep().tracks();
        LyricPlan {
            searches: true,
            phrase: wants_phrases(q),
            exclude,
            include,
            after,
            limit,
            asked: Asked { kept: Some(kept), ..asked },
        }
    }
}

/// What a device's lyric index is asked for the operation `name`, `search` or `searchSection`,
/// with `params`, for `user` in `library`: whether it searches lyrics, and if it does, the tracks
/// it keeps and the page it shows. An error for another name, and for parameters the server would
/// refuse, before anything is asked of the index; parameters that search no lyrics are left for
/// [`answer_lyrics`] to refuse.
pub fn lyric_plan(
    conn: &Connection,
    user: i64,
    library: i64,
    name: &str,
    params: &str,
) -> Result<LyricPlan, Error> {
    let asked = |name| Asked { user, library, name, params: params.to_owned(), kept: None };
    match name {
        "search" => {
            let asked = asked("search");
            let searching = Searching::read(params)?;
            if !searching.searches_lyrics() {
                return Ok(LyricPlan::none(asked));
            }
            let kinds = searching.kept_kinds();
            let kept =
                Kept::read(conn, user, library, &searching.filter, &kinds, searching.within)?;
            Ok(LyricPlan::new(&searching.p.q, kept, None, searching.limit, asked))
        }
        "searchSection" => {
            let asked = asked("searchSection");
            let (p, section) = section_params(params)?;
            let search::SectionType::Lyrics = section else { return Ok(LyricPlan::none(asked)) };
            let LyricReading { q, limit, after, filter, within } = LyricReading::read(p)?;
            if !searches_lyrics(&q) {
                return Ok(LyricPlan::none(asked));
            }
            let kept = Kept::read(conn, user, library, &filter, &[Kind::Track], within)?;
            Ok(LyricPlan::new(&q, kept, after, limit as usize, asked))
        }
        _ => Err(Error(format!("{name} searches no lyrics"))),
    }
}

/// A memo of whether lyrics are missing from what a search keeps, so that a search asked again,
/// as a keystroke asks it, does not read the library again. It holds either that the library
/// holds every lyric, which answers every search, or the last search's answer for the tracks that
/// search kept. It is kept as of the connection's `total_changes` and whether the sidecar is
/// attached, so any write through the connection, and an attach or detach, makes the next search
/// ask again and nothing else need drop it. A caller keeps one beside the connection, which is one
/// account's file of one library.
#[derive(Default)]
pub struct MissedLyrics(RefCell<Option<MissedMemo>>);

/// What [`MissedLyrics`] holds: what it was asked as of, and what it found.
struct MissedMemo {
    /// The connection's `total_changes`, whether the sidecar was attached, and the library.
    asked: (u64, bool, i64),
    /// What the scan found.
    found: MissedFound,
}

/// What a scan of a library found missing.
enum MissedFound {
    /// No track of the library misses its lyrics.
    AllHeld,
    /// For the tracks kept as [`LyricPlan::exclude`] and [`LyricPlan::include`] say, whether one
    /// misses its lyrics.
    Kept {
        /// The tracks the search leaves out.
        exclude: Vec<i64>,
        /// The tracks the search is kept to, where it is kept to some.
        include: Option<Vec<i64>>,
        /// Whether a track so kept has lyrics that are not held.
        missing: bool,
    },
}

impl MissedLyrics {
    /// Whether a track `plan` keeps, as `kept` keeps it, has lyrics that are not held, in
    /// `library`. A search that keeps the tracks the memo was made for is answered from it, as is
    /// every search once it says the library holds every lyric.
    fn missing(
        &self,
        conn: &Connection,
        library: i64,
        plan: &LyricPlan,
        kept: &Kept,
    ) -> Result<bool, Error> {
        let asked = (conn.total_changes(), sidecar_attached(conn)?, library);
        if let Some(memo) = &*self.0.borrow()
            && memo.asked == asked
        {
            match &memo.found {
                MissedFound::AllHeld => return Ok(false),
                MissedFound::Kept { exclude, include, missing }
                    if *exclude == plan.exclude && *include == plan.include =>
                {
                    return Ok(*missing);
                }
                MissedFound::Kept { .. } => {}
            }
        }
        let keep = kept.keep();
        let found = lyric_tracks(conn, library, true, |track| keep.keeps(Kind::Track, track))?;
        let missing = found == Found::Kept;
        let found = match found {
            Found::Nothing => MissedFound::AllHeld,
            _ => MissedFound::Kept {
                exclude: plan.exclude.clone(),
                include: plan.include.clone(),
                missing,
            },
        };
        *self.0.borrow_mut() = Some(MissedMemo { asked, found });
        Ok(missing)
    }
}

/// What a device's lyric index found for a search, and the lyrics of the tracks it found.
pub struct LyricsFound<'a> {
    /// The matches a page needs, as [`window`](jewelcase_core::window) gave them for the search's
    /// [`lyric_plan`].
    pub window: Window,
    /// The lyrics of the window's tracks, by track: a track not here is not lifted, and its
    /// match is left out.
    pub texts: &'a HashMap<i64, Stored>,
}

/// How a search's lyrics stand for its answer, as a device's caller says when it asks for one.
pub enum LyricOutcome<'a> {
    /// The index was searched. The answer says `partial` when some track the search keeps has
    /// lyrics the device does not hold.
    Searched(LyricsFound<'a>),
    /// The index is still being built: the answer is the names alone, saying `indexing`.
    Indexing,
    /// The index could not be built, or no key is kept to read the lyrics with: the answer is the
    /// names alone, saying `partial` when some track the search keeps has lyrics.
    NotSearched,
}

/// What a planned search's answer takes from its plan and its outcome: what the search keeps, the
/// lyrics found if any, and what it says of those it did not search.
struct Planned<'a> {
    /// What the search keeps, as its plan read it.
    kept: &'a Kept,
    /// What the lyric index found, if it was searched.
    found: Option<LyricsFound<'a>>,
    /// What the answer says of the lyrics it did not search.
    coverage: Option<LyricCoverage>,
}

/// [`answer`] for the search `plan` planned, with `outcome`, how its lyrics stand: when the
/// lyric index was searched, the answer the server gives, its lyrics shown as the server shows
/// them; otherwise the names alone. Either way it says what was not searched ([`LyricCoverage`]),
/// where the search searches lyrics. What the plan read is not read again, so the file must be as
/// it was when the plan was made. `missed` keeps what is missing, beside the
/// connection; a caller without one passes `None`. A plan that searches no lyrics is answered as
/// [`answer`] answers it, with no field.
pub fn answer_lyrics(
    conn: &Connection,
    plan: &LyricPlan,
    index: Option<&Index>,
    outcome: LyricOutcome,
    missed: Option<&MissedLyrics>,
) -> Result<String, Error> {
    let Asked { user, library, name, ref params, ref kept } = plan.asked;
    let Some(kept) = kept else { return answer(conn, user, library, name, params, index, None) };
    let (found, coverage) = match outcome {
        LyricOutcome::Searched(found) => {
            let missing = match missed {
                Some(missed) => missed.missing(conn, library, plan, kept)?,
                None => MissedLyrics::default().missing(conn, library, plan, kept)?,
            };
            (Some(found), missing.then_some(LyricCoverage::Partial))
        }
        LyricOutcome::Indexing => (None, Some(LyricCoverage::Indexing)),
        LyricOutcome::NotSearched => {
            let keep = kept.keep();
            let found = lyric_tracks(conn, library, false, |track| keep.keeps(Kind::Track, track))?;
            (None, (found == Found::Kept).then_some(LyricCoverage::Partial))
        }
    };
    let planned = Some(Planned { kept, found, coverage });
    match name {
        "search" => search(conn, user, library, params, index, planned),
        _ => section(conn, user, library, params, index, planned),
    }
}

/// `window`'s matches in the lyrics section's order, as `texts` hold their lyrics: when it starts
/// at the first and `q` wants phrases, those holding it as a phrase lifted ([`lift_phrases`]), as
/// the server lifts them; otherwise in step one's order.
fn ranked(q: &str, window: Window, texts: &HashMap<i64, Stored>) -> RankedLyrics {
    if window.at == 0 && wants_phrases(q) {
        lift_phrases(q, window.hits, |track| {
            texts.get(&track).map(|stored| stored.lines.iter().map(String::as_str).collect())
        })
    } else {
        RankedLyrics { hits: window.hits, lifted: 0 }
    }
}

/// The answer to `search` with `params`, with what its plan read and its lyrics found, if it was
/// planned.
fn search(
    conn: &Connection,
    user: i64,
    library: i64,
    params: &str,
    index: Option<&Index>,
    planned: Option<Planned>,
) -> Result<String, Error> {
    let searching = Searching::read(params)?;
    let read;
    let (kept, lyrics_found, coverage) = match planned {
        Some(Planned { kept, found, coverage }) => (kept, found, coverage),
        None => {
            let kinds = searching.kept_kinds();
            read = Kept::read(conn, user, library, &searching.filter, &kinds, searching.within)?;
            (&read, None, None)
        }
    };
    let Searching { p, limit, kinds, .. } = &searching;
    // And the caller's own playlists, which no one else's search finds.
    let mine = if kinds.contains(&Kind::Playlist) {
        search::mine(conn, user, library)?
    } else {
        Index::default()
    };
    let both = Union(&[built(index)?, &mine]);
    let keep = kept.keep();
    let found = both.search_within(&p.q, kinds, *limit, |kind, id| keep.keeps(kind, id));
    let tag_type = p.tag_type.as_deref();
    let found = search::of_tag_type(found, tag_type);
    let lyrics = match lyrics_found {
        Some(LyricsFound { window, texts }) => {
            let total = window.total;
            let show = |hits: &[_]| search::lyric_matches(conn, user, library, hits, texts);
            search::Lyrics::best(ranked(&p.q, window, texts), total, *limit, show)?
        }
        None => None,
    };
    // Found nothing, what was nearly found (`requirements/search.md` §8).
    let misses = if found.is_empty() && lyrics.is_none() {
        search::misses(&both, &p.q, kinds, tag_type, &keep)
    } else {
        Vec::new()
    };
    let search = search::Search { user, library, q: p.q.clone(), keep };
    json(search::response(conn, search, found, &misses, lyrics)?.covering(coverage))
}

/// The answer to `searchSection` with `params`, with what its plan read and its lyrics found, if
/// it was planned.
fn section(
    conn: &Connection,
    user: i64,
    library: i64,
    params: &str,
    index: Option<&Index>,
    planned: Option<Planned>,
) -> Result<String, Error> {
    let (p, section) = section_params(params)?;
    let kind = match section {
        search::SectionType::Kind(kind) => kind,
        search::SectionType::Lyrics => return lyric_section(conn, user, library, p, planned),
    };
    // Each type of tag is a section of its own, so the tags section is one type.
    let group = match kind {
        Kind::Tag => Some(p.tag_type.ok_or_else(|| Error("tags need a tagType".to_owned()))?),
        _ => None,
    };
    let reading = search::SectionReading::new(kind, p.sort.as_deref(), p.order, p.cursor, p.limit)?;
    let filter = TagFilter::new(p.tag_all.as_deref(), p.tag_any.as_deref())?;
    let within = container(p.within.as_deref())?;
    let kept = Kept::read(conn, user, library, &filter, &[kind], within)?;
    let mine =
        if kind == Kind::Playlist { search::mine(conn, user, library)? } else { Index::default() };
    let both = Union(&[built(index)?, &mine]);
    let search = search::Search { user, library, q: p.q, keep: kept.keep() };
    let group = group.as_deref();
    json(search::section(conn, search, kind, group, reading, &both)?)
}

/// A page of the lyrics section for `p`, from what its plan read and its lyrics found, if it was
/// planned: no matches without them. Refuses what the server would, a container out of reach
/// among it.
fn lyric_section(
    conn: &Connection,
    user: i64,
    library: i64,
    p: SectionParams,
    planned: Option<Planned>,
) -> Result<String, Error> {
    let LyricReading { q, limit, after, filter, within } = LyricReading::read(p)?;
    let (found, coverage) = match planned {
        Some(Planned { found, coverage, .. }) => (found, coverage),
        None => {
            Kept::read(conn, user, library, &filter, &[Kind::Track], within)?;
            (None, None)
        }
    };
    let Some(LyricsFound { window, texts }) = found else {
        return json(search::SectionPage::lyrics(q, Vec::new(), None, 0).covering(coverage));
    };
    let (at, total) = (window.at, window.total);
    let ranked = ranked(&q, window, texts);
    let (page, next_cursor) =
        search::lyric_page(&ranked, at, total, after.as_ref(), limit as usize);
    let matches = search::lyric_matches(conn, user, library, page, texts)?;
    json(search::SectionPage::lyrics(q, matches, next_cursor, total).covering(coverage))
}

/// Answers the operation `name` (an API operation's ID, such as `listTracks`) with `params`, the
/// text of a JSON object spelled as the API's query and path parameters, for `user` in `library`,
/// with the JSON text the server sends. The answer is serialized once, straight to the string.
/// `index` is the library's search index, which `search` and search recipes need. `totals`, if
/// given, remembers the counted totals of lists, and must be cleared before any write to `conn`'s
/// database is seen. An error for an unknown name, parameters the API would refuse, a missing
/// index where one is needed, or a query that fails.
pub fn answer(
    conn: &Connection,
    user: i64,
    library: i64,
    name: &str,
    params: &str,
    index: Option<&Index>,
    totals: Option<&Totals>,
) -> Result<String, Error> {
    let memo = totals.map(|totals| totals.of(user));
    match name {
        "listTracks" => {
            let p: TrackParams = serde_json::from_str(params)?;
            let (sort, order) =
                TrackOrder { sort: p.sort, order: p.order }.keyset(p.album_id.is_some());
            let request = Request::new(sort, order, p.cursor, p.limit)?.memoized(memo);
            let tags = TagFilter::new(p.tag_all.as_deref(), p.tag_any.as_deref())?;
            let credit = p.artist_credit.unwrap_or_default();
            let page =
                tracks::list(conn, user, library, request, p.album_id, p.artist_id, credit, &tags)?;
            json(page)
        }
        "listTracksByIds" => {
            let p: IdsParams = serde_json::from_str(params)?;
            let ids: Vec<i64> = p.ids.split(',').filter_map(|id| AnyId::from(id).0).collect();
            json(tracks::by_ids(conn, user, library, &ids)?)
        }
        "getTrack" => json(tracks::track(conn, user, library, path_id(params, "trackId")?)?),
        "listAlbums" => {
            let p: AlbumParams = serde_json::from_str(params)?;
            let request = Request::new(p.sort.sort(), p.order, p.cursor, p.limit)?.memoized(memo);
            let tags = TagFilter::new(p.tag_all.as_deref(), p.tag_any.as_deref())?;
            let credit = p.artist_credit.unwrap_or_default();
            json(albums::list(conn, user, library, request, p.artist_id, credit, &tags)?)
        }
        "getAlbum" => json(albums::album(conn, user, library, path_id(params, "albumId")?)?),
        "listArtists" => {
            let p: ArtistParams = serde_json::from_str(params)?;
            let request = Request::new(p.sort.sort(), p.order, p.cursor, p.limit)?.memoized(memo);
            let tags = TagFilter::new(p.tag_all.as_deref(), p.tag_any.as_deref())?;
            json(artists::list(conn, user, library, request, &tags)?)
        }
        "getArtist" => json(artists::artist(conn, user, library, path_id(params, "artistId")?)?),
        "listTagTypes" => json(tags::types(conn, user, library)?),
        "listTags" => {
            let p: TagParams = serde_json::from_str(params)?;
            let request = Request::new(p.sort.sort(), p.order, p.cursor, p.limit)?.memoized(memo);
            json(tags::list(conn, user, library, request, p.r#type, p.q.as_deref())?)
        }
        "getTag" => json(tags::find(conn, user, library, path_id(params, "tagId")?)?),
        "listPlaylists" => {
            let p: PlaylistParams = serde_json::from_str(params)?;
            let request = Request::new(p.sort.sort(), p.order, p.cursor, p.limit)?.memoized(memo);
            json(playlists::list(conn, user, library, request, p.q.as_deref())?)
        }
        "getPlaylist" => json(playlists::get(conn, user, library, path_id(params, "playlistId")?)?),
        "listPlaylistItems" => {
            let p: ItemParams = serde_json::from_str(params)?;
            let id = number(&p.playlist_id, "playlistId")?;
            json(playlists::items(conn, user, library, id, p.cursor.as_deref(), p.limit)?)
        }
        "search" => search(conn, user, library, params, index, None),
        "searchSection" => section(conn, user, library, params, index, None),
        "listHiddenTracks" => {
            let p: HiddenParams = serde_json::from_str(params)?;
            let order = p.order.unwrap_or(hidden::DEFAULT_ORDER);
            let request =
                Request::new(&hidden::HIDDEN_AT, order, p.cursor, p.limit)?.memoized(memo);
            json(hidden::list(conn, user, library, request)?)
        }
        "listRecentSearches" => {
            let NoParams {} = serde_json::from_str(params)?;
            // The window the server keeps them for is left to the feed's deletions.
            json(recent_searches::list(conn, user, library, i64::MIN)?)
        }
        "resolveRecipe" => {
            let RecipeParams { recipe } = serde_json::from_str(params)?;
            resolve(conn, user, library, &recipe, index)
        }
        _ => Err(Error(format!("unknown query {name}"))),
    }
}

/// The tracks `recipe` resolves to with their list hash and stored form, or null if it names a
/// playlist that is not the user's. A search recipe ranks with `index`.
fn resolve(
    conn: &Connection,
    user: i64,
    library: i64,
    recipe: &Recipe,
    index: Option<&Index>,
) -> Result<String, Error> {
    let tags = recipe.check()?;
    let mut failed = None;
    let ranked = |q: &str| {
        let found = (|| {
            let index = built(index)?;
            let tagged =
                Tags::read(conn, library, &tracks::TAGGED, &tags)?.ids(conn, &tracks::TAGGED)?;
            let keep = |_, id| tagged.as_ref().is_none_or(|tagged| tagged.contains(&id));
            // A sorted recipe sorts the matches itself, so they need no ranking.
            if matches!(recipe, Recipe::Search { sort: Some(_), .. }) {
                return Ok::<_, Error>(index.matching(q, Kind::Track, keep));
            }
            let found = index.search_within(q, &[Kind::Track], usize::MAX, keep);
            Ok(found.into_iter().next().map(|section| section.ids).unwrap_or_default())
        })();
        match found {
            Ok(found) => found,
            Err(error) => {
                failed = Some(error);
                Vec::new()
            }
        }
    };
    let held = |within| within::read(conn, user, library, within);
    let resolved = recipes::resolve(conn, user, library, recipe, &tags, ranked, held)?;
    if let Some(error) = failed {
        return Err(error);
    }
    let Some((ids, stored)) = resolved else { return Ok("null".to_owned()) };
    // About 20 digits and punctuation an ID, written in place rather than built as a tree.
    let mut out = String::with_capacity(ids.len() * 22 + 256);
    out.push_str("{\"ids\":[");
    for (n, id) in ids.iter().enumerate() {
        let comma = if n == 0 { "" } else { "," };
        write!(out, "{comma}\"{id}\"").expect("a string takes writes");
    }
    write!(out, "],\"hash\":\"{}\",\"recipe\":{}}}", list_hash(&ids), json(stored)?)
        .expect("a string takes writes");
    Ok(out)
}

#[cfg(test)]
mod lyric_tests;

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;
    use crate::create_schema;

    /// A device database with a library of three tracks.
    fn device() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        create_schema(&conn).unwrap();
        conn.execute_batch(
            "INSERT INTO libraries (id, track_count) VALUES (1, 3); \
             INSERT INTO albums (id, library_id, title, sort_key, artist_sort_key, duration_us, \
                 added_at) VALUES (1, 1, 'Album', x'', x'', 1, 1); \
             INSERT INTO tracks (id, library_id, album_id, file_size, title, sort_key, artist_sort_key, \
                 album_sort_key, codec, container, lossless, sample_rate_hz, channels, \
                 duration_us, added_at) \
             SELECT i, 1, 1, 1, 'Track ' || i, CAST(i AS BLOB), x'', x'', 'flac', 'flac', 1, 44100, \
                 2, 1000000, i FROM (SELECT 1 AS i UNION SELECT 2 UNION SELECT 3);",
        )
        .unwrap();
        conn
    }

    #[test]
    fn a_page_is_written_in_the_order_of_its_structs_not_of_a_tree_with_sorted_keys() {
        let conn = device();
        let text = answer(&conn, 1, 1, "listTracks", "{}", None, None).unwrap();
        let tree: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(tree["items"].as_array().unwrap().len(), 3);
        assert_ne!(text, tree.to_string(), "no tree stood between the rows and the text");
    }

    #[test]
    fn a_recipe_is_written_as_its_ids_hash_and_stored_form() {
        let conn = device();
        let recipe = r#"{"recipe":{"type":"library","sort":"name","order":"asc","filters":{}}}"#;
        let text = answer(&conn, 1, 1, "resolveRecipe", recipe, None, None).unwrap();
        let answer: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(answer["ids"].as_array().unwrap().len(), 3);
        assert_eq!(answer["hash"].as_str().unwrap().len(), 64);
        assert_eq!(answer["recipe"]["type"], "library");
        assert!(text.starts_with(r#"{"ids":["#));
    }

    /// A device refuses the search parameters the server refuses, before it needs its index.
    #[test]
    fn a_search_refuses_an_empty_q_and_a_section_limit_past_50() {
        let conn = device();
        for params in
            [r#"{"q":""}"#, r#"{"q":"a","sectionLimit":500}"#, r#"{"q":"a","sectionLimit":0}"#]
        {
            let refused = answer(&conn, 1, 1, "search", params, None, None).unwrap_err();
            assert!(
                refused.0.starts_with("q must") || refused.0.starts_with("sectionLimit"),
                "{refused}"
            );
        }
    }
}
