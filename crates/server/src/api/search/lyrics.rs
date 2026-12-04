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
    LyricHit, LyricIndex, PHRASE_TRACKS, RankedLyrics, Recover, is_lyric_line, lift_phrases,
    plain_lines, searches_lyrics, wants_phrases, words,
};
use jewelcase_scanner::SyncedLine;
use rusqlite::Connection;

use jewelcase_catalog::by_ids::by_ids;
use jewelcase_catalog::search::LyricMatch;

use super::Indexes;
use crate::api::{Code, Problem};
use crate::db::{self, Database};
use jewelcase_catalog::tracks::{self, TrackSummary};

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

/// A track's lyrics as stored, as lines: each timed line with when it starts, or plain lyrics
/// split at their line breaks. The lyric index numbers lines so, and so do the matches shown.
pub struct Stored {
    pub lines: Vec<String>,
    /// When each line starts, for timed lyrics.
    pub starts: Option<Vec<u64>>,
}

impl Stored {
    /// The lyrics stored as `plain` text or `synced` lines.
    pub fn new(plain: Option<String>, synced: Option<Vec<SyncedLine>>) -> Stored {
        match (synced, plain) {
            (Some(synced), _) => {
                let starts = synced.iter().map(|line| line.start_ms).collect();
                let lines = synced.into_iter().map(|line| line.text).collect();
                Stored { lines, starts: Some(starts) }
            }
            (None, plain) => Stored {
                lines: plain
                    .as_deref()
                    .map_or_else(Vec::new, |plain| plain_lines(plain).map(str::to_owned).collect()),
                starts: None,
            },
        }
    }

    /// The lyric line nearest line `at` in the direction `step` goes, if any: one of context.
    fn beside(&self, at: usize, step: impl Fn(usize) -> Option<usize>) -> Vec<String> {
        let mut at = at;
        while let Some(next) = step(at).filter(|&next| next < self.lines.len()) {
            if is_lyric_line(&self.lines[next]) {
                return vec![self.lines[next].clone()];
            }
            at = next;
        }
        Vec::new()
    }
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
        let synced: Option<db::Json<Vec<SyncedLine>>> = row.get(2)?;
        Ok((row.get(0)?, Stored::new(row.get(1)?, synced.map(|db::Json(lines)| lines))))
    })?
    .collect()
}

/// The matches `hits` as `user` sees their tracks, each with its line and one line of lyrics on
/// either side. A track or line gone since the index was built is left out, though the search
/// still counts it, in its total and as its first match, so a page can hold fewer than asked.
pub fn matches(
    conn: &Connection,
    user: i64,
    library: i64,
    hits: &[LyricHit],
) -> rusqlite::Result<Vec<LyricMatch>> {
    let ids: Vec<i64> = hits.iter().map(|hit| hit.track).collect();
    let mut summaries =
        by_ids(conn, tracks::SELECT, "tracks t", tracks::JOINS, library, &ids, |row| {
            Ok((row.get::<_, i64>(0)?, tracks::list_summary(row)?))
        })?;
    tracks::mark_liked(conn, user, library, summaries.iter_mut().map(|(_, track)| track))?;
    let mut summaries: HashMap<i64, TrackSummary> = summaries.into_iter().collect();
    let stored = stored(conn, library, &ids)?;
    let mut found = Vec::with_capacity(hits.len());
    for hit in hits {
        let at = usize::from(hit.line);
        let (Some(lyrics), Some(track)) = (stored.get(&hit.track), summaries.remove(&hit.track))
        else {
            continue;
        };
        let Some(text) = lyrics.lines.get(at) else { continue };
        let start_ms = lyrics.starts.as_ref().and_then(|starts| starts.get(at).copied());
        let before = lyrics.beside(at, |at| at.checked_sub(1));
        let after = lyrics.beside(at, |at| at.checked_add(1));
        found.push(LyricMatch::new(track, text.clone(), start_ms, before, after));
    }
    Ok(found)
}

#[cfg(test)]
mod tests;
