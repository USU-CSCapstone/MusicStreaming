//! The lyrics section of a search (`design/search.md` §2): the tracks whose lyrics have a line
//! holding every word of the query, by their best lines, ranked in the core's two steps, each
//! shown with its line and the lines around it.
//!
//! Step one matches the library's lyric index ([`LyricIndex::search`]) and is the costly one: a
//! common word holds a large share of every line. So a query too short to say much searches no
//! lyrics, and the last few searches' step-one matches are kept, everything they found, to
//! narrow to what each caller's search keeps: a page after the first, a tab, or the same words
//! again match no line again. Step two reads back the stored lyrics of the best
//! [`PHRASE_TRACKS`] kept and lifts those holding the query as a phrase ([`lift_phrases`]).

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, Weak};

use jewelcase_core::{
    LyricHit, LyricIndex, PHRASE_TRACKS, RankedLyrics, Recover, Stored, lift_phrases,
    searches_lyrics, wants_phrases, words,
};
use jewelcase_scanner::SyncedLine;
use rusqlite::Connection;

use jewelcase_catalog::search::{self, LyricMatch};

use super::Indexes;
use crate::api::{Code, Problem};
use crate::db::{self, Database};

/// How many searches' step-one matches are kept, the least recently used going first: a few,
/// since one that matches every track of the heavy case holds about 6 MB.
const KEPT: usize = 4;

/// The step-one matches of the last few searches of any library, before anything is left out,
/// the most recently used first.
#[derive(Default)]
pub struct Matches {
    recent: Mutex<VecDeque<Searched>>,
}

/// One search's step-one matches.
struct Searched {
    /// The index they were matched in, which is a library's: another, rebuilt since, matches
    /// anew. Held weakly, it keeps its allocation, so no other index can be taken for it.
    index: Weak<LyricIndex>,
    /// The query's words, which are what is matched.
    words: Vec<String>,
    hits: Arc<Vec<LyricHit>>,
}

impl Matches {
    /// Every track `index` finds for `q`, by step one, matched again only when the last few
    /// searches did not match the same words in it.
    async fn get(&self, index: Arc<LyricIndex>, q: &str) -> Result<Arc<Vec<LyricHit>>, Problem> {
        let (words, weak) = (words(q), Arc::downgrade(&index));
        let same =
            |searched: &Searched| Weak::ptr_eq(&searched.index, &weak) && searched.words == words;
        {
            let mut recent = self.recent.lock().recover();
            // Used again, so let go last: the search being paged through stays.
            if let Some(searched) = recent.iter().position(same).and_then(|at| recent.remove(at)) {
                let hits = searched.hits.clone();
                recent.push_front(searched);
                return Ok(hits);
            }
        }
        let q = q.to_owned();
        // Tens of milliseconds for a common word at full scale.
        let hits = tokio::task::spawn_blocking(move || index.search(&q, |_| true))
            .await
            .map_err(|_| Problem::new(Code::Internal))?;
        let hits = Arc::new(hits);
        let mut recent = self.recent.lock().recover();
        recent.retain(|searched| searched.index.strong_count() > 0);
        recent.push_front(Searched { index: weak, words, hits: hits.clone() });
        recent.truncate(KEPT);
        Ok(hits)
    }
}

/// What a lyric search does while its library's first lyric index is built, which at the heavy
/// case takes seconds, far longer on a Pi (`design/search.md` §2.4).
#[derive(Clone, Copy)]
pub enum Unbuilt {
    /// Waits for it, as the lyrics section does, which has nothing else to show.
    Wait,
    /// Finds nothing meanwhile, as a search of every section does, whose names are ready.
    Skip,
}

/// The lyric matches of `q` in `library` of the tracks `keep` keeps, ranked in both steps. A query
/// too short to search lyrics ([`searches_lyrics`]) has none, and so has one that skips an index
/// not yet built.
pub async fn ranked(
    db: &Arc<Database>,
    indexes: &Indexes,
    library: i64,
    q: &str,
    unbuilt: Unbuilt,
    keep: impl Fn(i64) -> bool,
) -> Result<RankedLyrics, Problem> {
    if !searches_lyrics(q) {
        return Ok(RankedLyrics::default());
    }
    let index = match unbuilt {
        Unbuilt::Wait => indexes.lyrics(db, library).await?,
        Unbuilt::Skip => match indexes.built_lyrics(db, library).await? {
            Some(index) => index,
            None => return Ok(RankedLyrics::default()),
        },
    };
    let all = indexes.lyric_matches.get(index, q).await?;
    let hits: Vec<LyricHit> = all.iter().filter(|hit| keep(hit.track)).cloned().collect();
    if !wants_phrases(q) {
        return Ok(RankedLyrics { hits, lifted: 0 });
    }
    let read: Vec<i64> = hits.iter().take(PHRASE_TRACKS).map(|hit| hit.track).collect();
    let stored = db.read(move |conn| stored(conn, library, &read)).await?;
    let q = q.to_owned();
    // A few milliseconds folding the lines read back.
    tokio::task::spawn_blocking(move || {
        lift_phrases(&q, hits, |track| {
            stored.get(&track).map(|lyrics| lyrics.lines.iter().map(String::as_str).collect())
        })
    })
    .await
    .map_err(|_| Problem::new(Code::Internal))
}

/// The lyrics stored as `track_lyrics`' `plain` and `synced` columns hold them.
pub fn from_columns(plain: Option<String>, synced: Option<db::Json<Vec<SyncedLine>>>) -> Stored {
    let synced = synced
        .map(|db::Json(lines)| lines.into_iter().map(|line| (line.start_ms, line.text)).collect());
    Stored::new(plain, synced)
}

/// The stored lyrics, by track, of those of `tracks` in `library` that have any.
pub fn stored(
    conn: &Connection,
    library: i64,
    tracks: &[i64],
) -> rusqlite::Result<HashMap<i64, Stored>> {
    conn.prepare_cached(
        "SELECT l.track_id, l.plain, l.synced FROM json_each(?2) AS ids \
         CROSS JOIN track_lyrics l ON l.track_id = ids.value AND l.library_id = ?1",
    )?
    .query_map(rusqlite::params![library, db::Json(tracks)], |row| {
        Ok((row.get(0)?, from_columns(row.get(1)?, row.get(2)?)))
    })?
    .collect()
}

/// The matches `hits` as `user` sees their tracks, each with its line and one line of lyrics on
/// either side, from the lyrics stored ([`search::lyric_matches`]). A track or line gone since the
/// index was built is left out, though the search still counts it, in its total and as its first
/// match, so a page can hold fewer than asked.
pub fn matches(
    conn: &Connection,
    user: i64,
    library: i64,
    hits: &[LyricHit],
) -> rusqlite::Result<Vec<LyricMatch>> {
    let ids: Vec<i64> = hits.iter().map(|hit| hit.track).collect();
    search::lyric_matches(conn, user, library, hits, &stored(conn, library, &ids)?)
}

#[cfg(test)]
mod tests;
