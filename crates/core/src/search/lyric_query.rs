//! Finding a song by a line of its lyrics (`design/search.md` §2.2–§2.3): the lines that hold
//! every word of the query, a track's best line for it, and the tracks in order.
//!
//! Every word of the query must match a word of one line, in any order: exactly, with the typos a
//! word as long may have and its first letter right, as a name's words match ([`matching_words`]),
//! or, the query's last word only, as a prefix, as it is being typed. A leading article in a query
//! of more than one word may go unmatched, as for names.
//!
//! A line ranks by fewer typos, then the query's leading article matched, then fewer words matched
//! only as a prefix, then fewer words in the line beyond those matched; a track by its best line,
//! the earliest of equals; and tracks by their best lines, then by ID. That is the first of the
//! two steps that rank lyrics: the index knows which words a line has but not their order, so the
//! tracks with a line that holds the query as a phrase are lifted afterwards, from their text
//! ([`lift_phrases`]).

use std::cell::Cell;

use serde::{Deserialize, Serialize};

use super::Section;
use super::lyrics::{LyricIndex, is_label};
use super::query::{
    MAX_QUERY_WORDS, Quality, Score, leading_article, matching_words, word_quality,
};
use super::words;
use crate::fold::ARTICLES;

/// How well a line matched the query: lower is better.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricScore {
    pub typos: u32,
    /// The query's leading article went unmatched.
    pub skipped: bool,
    pub prefixes: u32,
    /// Words in the line beyond those the query matched.
    pub extra_words: u32,
}

impl LyricScore {
    /// The score of a line of `length` words, up to 255, that the query's words matched by
    /// `qualities`, its leading article among them unless `skipped`.
    fn of(qualities: &[Quality], skipped: bool, length: u8) -> LyricScore {
        let (typos, prefixes) = qualities.iter().fold((0, 0), |(typos, prefixes), &q| {
            (typos + u32::from((q - 1) / 2), prefixes + u32::from((q - 1) % 2))
        });
        LyricScore {
            typos,
            skipped,
            prefixes,
            extra_words: u32::from(length).saturating_sub(qualities.len() as u32),
        }
    }
}

/// A track a search of its lyrics found, by its best line. Hits order as the section does. Its
/// parts are plain values, for a caller to hand out in a cursor and read back; one made up rather
/// than read back only chooses where a page starts.
///
/// On the wire it is `{"score": {"typos", "skipped", "prefixes", "extraWords"}, "track", "line"}`,
/// the track's ID a decimal string, as is every ID that JavaScript passes on.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct LyricHit {
    pub score: LyricScore,
    /// The track, by its ID.
    #[serde(with = "crate::decimal")]
    pub track: i64,
    /// The line's place among the track's lines, as they were given to the index.
    pub line: u16,
}

impl LyricIndex {
    /// Every track whose lyrics have a line that holds every word of `query`, and that `keep`
    /// keeps, by its best line, best first. A leading article in a query of more than one word
    /// need not match.
    pub fn search(&self, query: &str, keep: impl Fn(i64) -> bool) -> Vec<LyricHit> {
        let (query_words, optional) = query_words(query);
        let Some(last) = query_words.len().checked_sub(1) else {
            return Vec::new();
        };

        // For each query word, the lines it matches, ascending, each with how well.
        let matched: Vec<Vec<(u32, Quality)>> = query_words
            .iter()
            .enumerate()
            .map(|(i, word)| self.matching_lines(word, i == last))
            .collect();
        let (articles, required) = matched.split_at(optional);
        // The lines every required word matches: those of the fewest, checked against the rest.
        let Some(fewest) = (0..required.len()).min_by_key(|&i| required[i].len()) else {
            return Vec::new();
        };

        // The candidates are ascending, as is every list, so each list is walked once from a
        // cursor of its own rather than searched from its start for every candidate.
        let mut cursors = vec![0; matched.len()];
        let (article_cursors, required_cursors) = cursors.split_at_mut(optional);
        let mut tracks = self.track_walk();
        let mut hits: Vec<LyricHit> = Vec::new();
        let mut qualities: Vec<Quality> = Vec::with_capacity(matched.len());
        'lines: for &(line, quality) in &required[fewest] {
            qualities.clear();
            qualities.push(quality);
            for (i, (lines, cursor)) in required.iter().zip(required_cursors.iter_mut()).enumerate()
            {
                if i == fewest {
                    continue;
                }
                match quality_from(lines, cursor, line) {
                    Some(q) => qualities.push(q),
                    None => continue 'lines,
                }
            }
            let article = articles
                .iter()
                .zip(article_cursors.iter_mut())
                .find_map(|(lines, cursor)| quality_from(lines, cursor, line));
            qualities.extend(article);
            let (track, at) = tracks.place(line);
            if !keep(track) {
                continue;
            }
            let skipped = optional > 0 && article.is_none();
            let score = LyricScore::of(&qualities, skipped, self.length(line));
            let hit = LyricHit { score, track, line: at };
            // Lines come in track order, so a track's lines come together.
            match hits.last_mut() {
                Some(best) if best.track == track => {
                    if hit < *best {
                        *best = hit;
                    }
                }
                _ => hits.push(hit),
            }
        }
        hits.sort_unstable();
        hits
    }

    /// The lines `word` matches, ascending, each with how well: by a word it matches exactly or
    /// with typos, whole, or as a prefix if it is the word being typed, `typing`.
    fn matching_lines(&self, word: &str, typing: bool) -> Vec<(u32, Quality)> {
        let words = matching_words(self, word, typing);
        // Several words' lines are merged, each line once, by the best of the words it matched by.
        if self.merge_by_slots(&words) {
            let mut best = vec![Quality::MAX; self.lines()];
            for &(w, quality) in &words {
                for line in self.lines_of(w) {
                    let slot = &mut best[line as usize];
                    *slot = (*slot).min(quality);
                }
            }
            // Counted first, so the list is no longer than it need be: it can be most of the index.
            let found = best.iter().filter(|&&quality| quality != Quality::MAX).count();
            let mut lines = Vec::with_capacity(found);
            lines.extend((0..).zip(best).filter(|&(_, quality)| quality != Quality::MAX));
            return lines;
        }
        let mut lines: Vec<(u32, Quality)> = Vec::new();
        for &(w, quality) in &words {
            lines.extend(self.lines_of(w).map(|line| (line, quality)));
        }
        // One word's lines are ascending already, each once.
        if words.len() > 1 {
            lines.sort_unstable();
            lines.dedup_by_key(|&mut (line, _)| line);
        }
        lines
    }

    /// Whether `words`, all matched by one query word, have their lines merged through a slot for
    /// every line, written as their postings are read, rather than gathered and sorted: when they
    /// are several and may have many lines, as a common prefix's words do, since that is quicker
    /// than sorting and needs no list of them all. Their postings' bytes bound how many lines they
    /// have, each line taking a byte at least.
    fn merge_by_slots(&self, words: &[(u32, Quality)]) -> bool {
        words.len() > 1
            && words.iter().map(|&(w, _)| self.posting_bytes(w)).sum::<usize>() >= self.lines() / 16
    }
}

/// How well `line` is matched among `lines`, ascending, if it is, looking from `cursor` on and
/// leaving it there: lines asked for in ascending order walk the list once.
fn quality_from(lines: &[(u32, Quality)], cursor: &mut usize, line: u32) -> Option<Quality> {
    let rest = &lines[*cursor..];
    // Galloping: the next line is usually near, and a far one costs the logarithm of how far.
    let mut step = 1;
    while step < rest.len() && rest[step].0 < line {
        step *= 2;
    }
    *cursor += rest[..(step + 1).min(rest.len())].partition_point(|&(l, _)| l < line);
    lines.get(*cursor).filter(|&&(l, _)| l == line).map(|&(_, quality)| quality)
}

/// Where a section of lyrics whose first match is `first` goes among the sections of names
/// `sections`, in the order a search gave them (`design/search.md` §2.3): as though its best were
/// never a name matched exactly, so that a section whose best is exact comes first, and against
/// names matched otherwise as they compare among themselves; after them, when as good.
pub fn lyrics_place(sections: &[Section], first: &LyricHit) -> usize {
    let LyricScore { typos, skipped, prefixes, extra_words } = first.score;
    let lyric = Score { inexact: true, typos, skipped, prefixes, extra_words };
    sections.partition_point(|section| section.best <= lyric)
}

/// A query whose words hold fewer characters searches no lyrics (`design/search.md` §2.2): its
/// first letters are in about half of a large library's lines, and match none that a word more
/// would not.
const MIN_LYRIC_QUERY_CHARS: usize = 3;

/// Whether `query` searches lyrics: three characters or more in its words, since fewer are in
/// about half of a large library's lines (`design/search.md` §2.2).
pub fn searches_lyrics(query: &str) -> bool {
    words(query).iter().map(|word| word.chars().count()).sum::<usize>() >= MIN_LYRIC_QUERY_CHARS
}

/// How many of the best tracks step two reads back to lift those that hold the query as a phrase.
pub const PHRASE_TRACKS: usize = 200;

/// A search's lyric matches in the section's order, ranked in both steps: those step two lifted
/// first, then the rest, each part in order. A section's pages are read from it.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct RankedLyrics {
    pub hits: Vec<LyricHit>,
    /// How many of `hits` lead because step two lifted them.
    pub lifted: usize,
}

/// Where a match is in a lyrics section's order, which a page continues after: whether past the
/// tracks lifted for holding the query as a phrase, and the match. On the wire, `[rest, hit]`.
pub type LyricPlace = (bool, LyricHit);

/// The part of step one's matches a page of the lyrics section needs, as [`window`] gives it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Window {
    /// How many tracks step one found and the search keeps.
    pub total: usize,
    /// Where `hits` start among them.
    pub at: usize,
    /// The matches from `at` on, in step one's order.
    pub hits: Vec<LyricHit>,
}

/// The matches of `q` in `index` that `keep` keeps, in step one's order, that a page of `limit`
/// after `after` needs. When `phrase`, the query [`wants_phrases`], and step two's lift can reach
/// the page (no `after`, an `after` among the lifted, or one among the first [`PHRASE_TRACKS`]),
/// the first `PHRASE_TRACKS + limit` of them, for the caller to lift and page; otherwise the
/// `limit` after `after`.
pub fn window(
    index: &LyricIndex,
    q: &str,
    keep: impl Fn(i64) -> bool,
    phrase: bool,
    after: Option<&LyricPlace>,
    limit: usize,
) -> Window {
    // A track's lines come together, so its answer is asked once rather than for every line.
    let last: Cell<Option<(i64, bool)>> = Cell::new(None);
    let kept = index.search(q, |track| match last.get() {
        Some((id, kept)) if id == track => kept,
        _ => {
            let kept = keep(track);
            last.set(Some((track, kept)));
            kept
        }
    });
    let p = after.map_or(0, |(_, hit)| kept.partition_point(|other| other <= hit));
    let from_start = phrase && after.is_none_or(|(rest, _)| !rest || p < PHRASE_TRACKS);
    let (at, take) = if from_start { (0, PHRASE_TRACKS.saturating_add(limit)) } else { (p, limit) };
    let total = kept.len();
    Window { total, at, hits: kept.into_iter().skip(at).take(take).collect() }
}

impl RankedLyrics {
    /// The place of `hits[i]`.
    pub fn place(&self, i: usize) -> LyricPlace {
        (i >= self.lifted, self.hits[i].clone())
    }

    /// How many matches come at or before `place`, so the page after it starts there, though the
    /// match there is gone.
    pub fn after(&self, (rest, hit): &LyricPlace) -> usize {
        let (lifted, others) = self.hits.split_at(self.lifted);
        if *rest {
            self.lifted + others.partition_point(|other| other <= hit)
        } else {
            lifted.partition_point(|other| other <= hit)
        }
    }
}

/// Step two of ranking lyrics (`design/search.md` §2.3): of the first [`PHRASE_TRACKS`] of `hits`,
/// in the order [`LyricIndex::search`] gave them for `query`, the tracks with a line that holds
/// the query's words in order and together come first, each by its best such line, which may not
/// be the line step one chose, ranked as step one ranks lines; the rest keep their order after
/// them. A leading article that may go unmatched is not part of the phrase, though matching it
/// anywhere in the line still counts.
///
/// `lyrics` gives a track's lines as they were given to the index, so places agree. It is asked
/// only when the query [`wants_phrases`], once for each track considered; a track it gives none
/// for is not lifted.
pub fn lift_phrases<S: AsRef<str>>(
    query: &str,
    mut hits: Vec<LyricHit>,
    mut lyrics: impl FnMut(i64) -> Option<Vec<S>>,
) -> RankedLyrics {
    let (query_words, optional) = query_words(query);
    if query_words.len() - optional < 2 {
        return RankedLyrics { hits, lifted: 0 };
    }
    let last = query_words.len() - 1;
    // Each query word, its characters, and whether it is the one being typed.
    let phrase: Vec<(&str, Vec<char>, bool)> = query_words
        .iter()
        .enumerate()
        .map(|(i, word)| (word.as_str(), word.chars().collect(), i == last))
        .collect();

    let considered = hits.len().min(PHRASE_TRACKS);
    let mut lifted: Vec<LyricHit> = Vec::new();
    let mut rest: Vec<LyricHit> = Vec::new();
    for hit in &hits[..considered] {
        let found = lyrics(hit.track).and_then(|lines| {
            let lines = lines.iter().take(usize::from(u16::MAX) + 1).map(AsRef::as_ref);
            (0..)
                .zip(lines)
                .filter(|(_, line)| !is_label(line))
                .filter_map(|(at, line)| {
                    let score = phrase_score(&phrase, optional, &words(line))?;
                    Some(LyricHit { score, track: hit.track, line: at })
                })
                .min()
        });
        match found {
            Some(lifted_hit) => lifted.push(lifted_hit),
            None => rest.push(hit.clone()),
        }
    }
    lifted.sort_unstable();
    let count = lifted.len();
    for (slot, hit) in hits.iter_mut().zip(lifted.into_iter().chain(rest)) {
        *slot = hit;
    }
    RankedLyrics { hits, lifted: count }
}

/// Whether [`lift_phrases`] reads lyrics back for `query`: when it has two words or more to put
/// in order, a leading article that may go unmatched aside. A caller that reads the lyrics first
/// reads them only then.
pub fn wants_phrases(query: &str) -> bool {
    let (query_words, optional) = query_words(query);
    query_words.len() - optional >= 2
}

/// The words of `query` that are searched, and how many lead as an article that may go unmatched.
fn query_words(query: &str) -> (Vec<String>, usize) {
    let mut query_words = words(query);
    query_words.truncate(MAX_QUERY_WORDS);
    let optional = leading_article(&query_words, |word| ARTICLES.contains(&word.as_str()));
    (query_words, optional)
}

/// The score of a line of `line` words if they hold the words of `phrase` after its first
/// `optional`, an article, in order and together: the best such run, with the article matched if
/// any of the line's words is it.
fn phrase_score(
    phrase: &[(&str, Vec<char>, bool)],
    optional: usize,
    line: &[String],
) -> Option<LyricScore> {
    let (article, required) = phrase.split_at(optional);
    let matches = |(query, chars, typing): &(&str, Vec<char>, bool), word: &str| {
        word_quality(query, chars, word, *typing)
    };
    let mut qualities: Vec<Quality> = line
        .windows(required.len())
        .filter_map(|run| {
            required.iter().zip(run).map(|(query, word)| matches(query, word)).collect()
        })
        .min_by_key(|qualities: &Vec<Quality>| LyricScore::of(qualities, false, 0))?;
    let article =
        article.first().and_then(|query| line.iter().filter_map(|word| matches(query, word)).min());
    qualities.extend(article);
    let length = u8::try_from(line.len()).unwrap_or(u8::MAX);
    Some(LyricScore::of(&qualities, optional > 0 && article.is_none(), length))
}

#[cfg(test)]
mod tests {
    use super::super::query::Vocabulary;
    use super::*;

    /// Lyrics of a few tracks whose lines share words.
    fn songs() -> LyricIndex {
        LyricIndex::build([
            (1, vec!["Say it ain't so", "I will not go", "Turn the lights off"]),
            (2, vec!["Hello from the other side", "I must have called a thousand times"]),
            (3, vec!["So say we all", "It ain't over", "say it like you mean it"]),
            (
                4,
                vec![
                    "Blue jeans, white shirt",
                    "Walked into the room you know you made my eyes burn",
                ],
            ),
            (5, vec!["The thousand times I said", "I called you a thousand times"]),
        ])
    }

    /// The tracks found for `query`, with their best lines' places.
    fn find(index: &LyricIndex, query: &str) -> Vec<(i64, u16)> {
        index.search(query, |_| true).iter().map(|hit| (hit.track, hit.line)).collect()
    }

    #[test]
    fn a_line_holding_every_word_finds_its_track() {
        let index = songs();
        assert_eq!(find(&index, "lights off"), [(1, 2)]);
        // In any order, and folded as names are.
        assert_eq!(find(&index, "off lights"), [(1, 2)]);
        // The shorter line first.
        assert_eq!(find(&index, "AIN'T"), [(3, 1), (1, 0)]);
        // Every word in one line: say and over are only in different lines of track 3.
        assert_eq!(find(&index, "say over"), []);
    }

    #[test]
    fn a_half_remembered_line_is_forgiven_its_typos() {
        let index = songs();
        assert_eq!(find(&index, "thousnad times"), [(5, 0), (2, 1)]);
        assert_eq!(find(&index, "helo from the other side"), [(2, 0)]);
        // The first letter must be right, as in a name.
        assert_eq!(find(&index, "jello from the other side"), []);
    }

    #[test]
    fn only_the_word_being_typed_matches_as_a_prefix() {
        let index = songs();
        assert_eq!(find(&index, "other si"), [(2, 0)]);
        assert_eq!(find(&index, "oth side"), [], "an earlier word is whole");
    }

    #[test]
    fn an_earlier_word_matches_a_longer_word_with_a_typo_for_what_it_leaves_off() {
        let index = LyricIndex::build([(1, vec!["dreams on my mind"]), (2, vec!["I loved you"])]);
        assert_eq!(find(&index, "dream on"), [(1, 0)]);
        assert_eq!(find(&index, "love you"), [(2, 0)]);
        // A word too short for a typo is still whole.
        assert_eq!(find(&index, "dre on"), []);
    }

    #[test]
    fn a_track_is_found_once_by_its_best_line() {
        let index = songs();
        // Both of track 5's lines have `thousand`, but only the second `called`; it is shorter than
        // track 2's.
        assert_eq!(find(&index, "called thousand"), [(5, 1), (2, 1)]);
        // Both of track 5's lines hold these; the first, shorter, is its best.
        assert_eq!(find(&index, "thousand times"), [(5, 0), (2, 1)]);
    }

    #[test]
    fn lines_rank_by_typos_then_prefixes_then_their_length() {
        let index = LyricIndex::build([
            (1, vec!["love me tender love me sweet"]),
            (2, vec!["love me do"]),
            (3, vec!["lovely me"]),
            (4, vec!["lobe me"]),
        ]);
        // Exact and short first; then exact and long; then a word matched as a prefix; and the
        // typo last.
        assert_eq!(find(&index, "love me"), [(2, 0), (1, 0), (4, 0)]);
        assert_eq!(find(&index, "me lov"), [(3, 0), (2, 0), (1, 0)], "a prefix only last");
        assert_eq!(find(&index, "me love"), [(2, 0), (1, 0), (3, 0), (4, 0)]);
    }

    #[test]
    fn a_leading_article_may_go_unmatched_but_ranks_lower() {
        // Track 1's line is shorter, and would rank first but for the article it lacks.
        let index =
            LyricIndex::build([(1, vec!["other side"]), (2, vec!["the other side of town"])]);
        assert_eq!(find(&index, "the other side"), [(2, 0), (1, 0)]);
        assert_eq!(find(&index, "other side"), [(1, 0), (2, 0)]);
    }

    #[test]
    fn a_line_matched_by_several_words_is_given_once_by_the_best() {
        // 64 lines: `sing` in every one, `singer` in every other, `zap` and `zapped` in the first.
        let lines: Vec<String> = (0..64)
            .map(|i| {
                let first = match i {
                    0 => "zap zapped",
                    _ if i % 2 == 0 => "singer",
                    _ => "",
                };
                format!("{first} sing filler{i}")
            })
            .collect();
        let index = LyricIndex::build([(1, lines.clone())]);
        // Each line's best quality, from the words it has.
        let expected = |query: &str| -> Vec<(u32, Quality)> {
            let chars: Vec<char> = query.chars().collect();
            (0..)
                .zip(&lines)
                .filter_map(|(line, text)| {
                    let quality = text
                        .split_whitespace()
                        .filter_map(|word| word_quality(query, &chars, word, true))
                        .min()?;
                    Some((line, quality))
                })
                .collect()
        };
        // Few lines are sorted; many go through slots.
        for (query, by_slots) in [("zap", false), ("sing", true)] {
            let words = matching_words(&index, query, true);
            assert!(words.len() > 1, "{query}");
            assert_eq!(index.merge_by_slots(&words), by_slots, "{query}");
            assert_eq!(index.matching_lines(query, true), expected(query), "{query}");
        }
    }

    #[test]
    fn tracks_added_in_any_order_tie_by_their_ids() {
        let index = LyricIndex::build([(9, vec!["so long"]), (2, vec!["so long"])]);
        assert_eq!(find(&index, "so long"), [(2, 0), (9, 0)]);
    }

    #[test]
    fn what_keep_leaves_out_is_not_found() {
        let index = songs();
        assert_eq!(index.search("ain't", |track| track != 1).len(), 1);
        assert!(index.search("", |_| true).is_empty());
        assert!(index.search("?!", |_| true).is_empty());
        assert!(LyricIndex::default().search("so", |_| true).is_empty());
    }

    /// The tracks found for `query`, with their lines' places, after step two, `tracks` being
    /// what the index was built of.
    fn lifted(tracks: &[(i64, Vec<&str>)], query: &str) -> Vec<(i64, u16)> {
        let index = LyricIndex::build(tracks.iter().cloned());
        let hits = index.search(query, |_| true);
        let ranked = lift_phrases(query, hits, |track| {
            tracks.iter().find(|(id, _)| *id == track).map(|(_, lines)| lines.clone())
        });
        ranked.hits.iter().map(|hit| (hit.track, hit.line)).collect()
    }

    #[test]
    fn a_line_holding_the_query_in_order_and_together_comes_first() {
        let tracks = [
            (1, vec!["side the other"]),
            (2, vec!["hello from the other side"]),
            (3, vec!["other people side"]),
        ];
        // Step one ranks the shortest lines first; step two lifts the only phrase.
        assert_eq!(
            find(&LyricIndex::build(tracks.clone()), "other side"),
            [(1, 0), (3, 0), (2, 0)]
        );
        assert_eq!(lifted(&tracks, "other side"), [(2, 0), (1, 0), (3, 0)]);
    }

    #[test]
    fn lifted_tracks_rank_as_lines_do_and_the_rest_keep_their_order() {
        let tracks = [
            (1, vec!["side other"]),
            (2, vec!["say it the other side of the world"]),
            (3, vec!["the other side"]),
            (4, vec!["side to other"]),
        ];
        assert_eq!(lifted(&tracks, "other side"), [(3, 0), (2, 0), (1, 0), (4, 0)]);
    }

    #[test]
    fn a_track_is_lifted_by_its_phrase_line_though_another_ranked_first() {
        let tracks = [(1, vec!["side other", "[Chorus]", "", "on the other side of town"])];
        assert_eq!(lifted(&tracks, "other side"), [(1, 3)], "places as the lyrics were given");
    }

    #[test]
    fn a_phrase_forgives_typos_and_the_word_being_typed() {
        let tracks = [(1, vec!["side other"]), (2, vec!["from the other side now"])];
        assert_eq!(lifted(&tracks, "othr sid"), [(2, 0), (1, 0)]);
        // An earlier word is whole, in the phrase as in the line.
        assert_eq!(lifted(&tracks, "oth side"), []);
        // And in step two too: "dream" is no prefix of "dreamers" there, so line 1 is no phrase.
        let tracks = [(1, vec!["on dreams", "dreamers on"])];
        assert_eq!(find(&LyricIndex::build(tracks.clone()), "dream on"), [(1, 0)]);
        assert_eq!(lifted(&tracks, "dream on"), [(1, 0)]);
    }

    #[test]
    fn a_phrase_matches_a_longer_word_with_a_typo_for_what_it_leaves_off() {
        let tracks = [(1, vec!["on my mind dreams"]), (2, vec!["dreams on my mind tonight"])];
        assert_eq!(lifted(&tracks, "dream on"), [(2, 0), (1, 0)]);
    }

    #[test]
    fn a_leading_article_is_not_part_of_the_phrase() {
        let tracks = [(1, vec!["side the other"]), (2, vec!["other side now"])];
        // Track 1 has the article, which step one ranks first; only track 2 has the phrase.
        assert_eq!(find(&LyricIndex::build(tracks.clone()), "the other side"), [(1, 0), (2, 0)]);
        assert_eq!(lifted(&tracks, "the other side"), [(2, 0), (1, 0)]);
    }

    #[test]
    fn only_the_first_tracks_are_read_back() {
        let last = i64::try_from(PHRASE_TRACKS).unwrap();
        let mut tracks: Vec<(i64, Vec<&str>)> =
            (1..last).map(|id| (id, vec!["side other"])).collect();
        tracks.push((last, vec!["other side now"]));
        assert_eq!(lifted(&tracks, "other side")[0], (last, 0));
        tracks.insert(0, (0, vec!["side other"]));
        assert_eq!(
            lifted(&tracks, "other side").last(),
            Some(&(last, 0)),
            "past the first {PHRASE_TRACKS}, not lifted"
        );
    }

    #[test]
    fn lyrics_are_read_only_for_a_phrase_and_only_what_they_give_is_lifted() {
        let hits = songs().search("ain't", |_| true);
        let unlifted = RankedLyrics { hits: hits.clone(), lifted: 0 };
        let read = |why: &'static str| move |_| -> Option<Vec<&str>> { panic!("{why}") };
        assert_eq!(lift_phrases("ain't", hits.clone(), read("one word")), unlifted);
        assert_eq!(lift_phrases("the ain't", hits.clone(), read("an article")), unlifted);
        assert_eq!(lift_phrases("say ain't", hits, |_| None::<Vec<&str>>), unlifted);
    }

    /// Where the lyrics section for `query` goes among the sections of `names`, the albums with
    /// those titles, when its first match is in `line`.
    fn placed(names: &[&str], line: &str, query: &str) -> usize {
        use crate::search::{Document, Index, Kind};
        let documents = (0..)
            .zip(names)
            .filter_map(|(id, name)| Document::from_album(id, Some((*name).to_owned())));
        let sections = Index::build(documents.collect::<Vec<_>>()).search(query, &Kind::ALL, 5);
        let first = &LyricIndex::build([(1, vec![line])]).search(query, |_| true)[0];
        lyrics_place(&sections, first)
    }

    #[test]
    fn lyrics_never_outrank_an_exact_name_and_otherwise_compare_as_names_do() {
        // A name matched exactly comes first, even before a line that is the query exactly.
        assert_eq!(placed(&["Other Side"], "other side", "other side"), 1);
        assert_eq!(placed(&["The Other Side"], "other side", "other side"), 1, "an article aside");
        // Otherwise as names compare: a shorter line before a longer name, and a line with no
        // typo before a name with one.
        assert_eq!(placed(&["Other Side of the Moon"], "the other side", "other side"), 0);
        assert_eq!(placed(&["Other Sid Now"], "other side now go", "other side now"), 0);
        // When as good, after the names.
        assert_eq!(placed(&["Other Side Now"], "other side now", "other side"), 1);
        assert_eq!(placed(&[], "other side", "other side"), 0);
    }

    #[test]
    fn lifting_says_how_many_it_lifted_and_when_it_reads() {
        let tracks =
            [(1, vec!["side other"]), (2, vec!["other side"]), (3, vec!["the other side"])];
        let index = LyricIndex::build(tracks.clone());
        let hits = index.search("other side", |_| true);
        let lyrics = |track| tracks.iter().find(|(id, _)| *id == track).map(|(_, l)| l.clone());
        assert_eq!(lift_phrases("other side", hits.clone(), lyrics).lifted, 2);
        assert_eq!(lift_phrases("side", hits, lyrics).lifted, 0);
        assert!(wants_phrases("other side"));
        assert!(!wants_phrases("side") && !wants_phrases("the side") && !wants_phrases(""));
    }

    #[test]
    fn a_page_continues_after_its_place_among_the_lifted_or_the_rest() {
        let tracks = [
            (1, vec!["side other"]),
            (2, vec!["other side"]),
            (3, vec!["the other side"]),
            (4, vec!["side to other"]),
        ];
        let index = LyricIndex::build(tracks.clone());
        let lyrics = |track| tracks.iter().find(|(id, _)| *id == track).map(|(_, l)| l.clone());
        let ranked = lift_phrases("other side", index.search("other side", |_| true), lyrics);
        assert_eq!(ranked.lifted, 2);
        for i in 0..ranked.hits.len() {
            assert_eq!(ranked.after(&ranked.place(i)), i + 1, "{i}");
        }
        // A match gone since, lifted or not, still marks where the next page starts.
        for i in [0, 2] {
            let mut gone = ranked.clone();
            gone.hits.remove(i);
            gone.lifted -= usize::from(i < ranked.lifted);
            assert_eq!(gone.after(&ranked.place(i)), i, "{i}");
        }
    }

    /// More tracks than step two reads back, each with one line holding `other side` and from
    /// none to three words more, so they rank by length and then by ID.
    fn many() -> (LyricIndex, Vec<LyricHit>) {
        let tracks = (1..=457).map(|id| {
            (id, vec![format!("other side{}", " la".repeat(usize::try_from(id % 4).unwrap()))])
        });
        let index = LyricIndex::build(tracks);
        let all = index.search("other side", |_| true);
        assert_eq!(all.len(), 457);
        (index, all)
    }

    #[test]
    fn a_window_keeps_what_the_search_keeps() {
        let (index, _) = many();
        let excluded = |track: i64| track % 3 == 0;
        let included = |track: i64| track % 2 == 0 || track == 7;
        let keeps: [&dyn Fn(i64) -> bool; 3] =
            [&|t| !excluded(t), &|t| included(t), &|t| !excluded(t) && included(t)];
        for keep in keeps {
            let expected = index.search("other side", keep);
            let window = window(&index, "other side", keep, false, None, 1000);
            assert_eq!((window.total, window.at), (expected.len(), 0));
            assert_eq!(window.hits, expected);
        }
    }

    #[test]
    fn a_window_leaves_out_a_track_whose_every_line_matches() {
        let index = LyricIndex::build([
            (1, vec!["other side".to_owned(), "the other side".to_owned()]),
            (2, vec!["other side".to_owned(), "the other side".to_owned()]),
        ]);
        let window = window(&index, "other side", |track| track != 1, false, None, 10);
        assert_eq!(window.total, 1);
        assert_eq!(window.hits.iter().map(|hit| hit.track).collect::<Vec<_>>(), [2]);
    }

    #[test]
    fn a_window_reaches_as_far_as_the_lift_can() {
        let (index, all) = many();
        let limit = 20;
        let at = |phrase, after: Option<LyricPlace>| {
            let window = window(&index, "other side", |_| true, phrase, after.as_ref(), limit);
            assert_eq!(window.total, all.len());
            assert_eq!(window.hits[..], all[window.at..][..window.hits.len()]);
            (window.at, window.hits.len())
        };
        let lifted = PHRASE_TRACKS + limit;
        let place = |rest, i: usize| Some((rest, all[i].clone()));
        assert_eq!(at(true, None), (0, lifted), "a first page");
        assert_eq!(at(true, place(false, 300)), (0, lifted), "after a lifted match");
        assert_eq!(at(true, place(true, 50)), (0, lifted), "within the lift's reach");
        assert_eq!(at(true, place(true, PHRASE_TRACKS - 2)), (0, lifted), "its last page");
        assert_eq!(at(true, place(true, PHRASE_TRACKS - 1)), (PHRASE_TRACKS, limit), "past it");
        assert_eq!(at(true, place(true, 450)), (451, 6), "the last page");
        assert_eq!(at(false, None), (0, limit), "no phrase");
        assert_eq!(at(false, place(true, 50)), (51, limit), "no phrase, after a match");
    }

    #[test]
    fn pages_walked_by_their_places_neither_repeat_nor_skip() {
        let (index, all) = many();
        let limit = 20;
        let mut after: Option<LyricPlace> = None;
        let mut walked: Vec<LyricHit> = Vec::new();
        loop {
            let window = window(&index, "other side", |_| true, true, after.as_ref(), limit);
            // As a caller pages it, nothing being lifted: from just after the place.
            let ranked = RankedLyrics { hits: window.hits, lifted: 0 };
            let from = after.as_ref().map_or(0, |place| ranked.after(place));
            let page = &ranked.hits[from..(from + limit).min(ranked.hits.len())];
            let Some(last) = page.last() else { break };
            walked.extend_from_slice(page);
            after = Some((true, last.clone()));
        }
        assert_eq!(walked, all);
    }

    #[test]
    fn a_window_and_a_place_read_back_from_their_wire_form() {
        let track = (1 << 53) + 1;
        let score = LyricScore { typos: 1, skipped: true, prefixes: 2, extra_words: 3 };
        let hit = LyricHit { score, track, line: 7 };
        let window = Window { total: 9, at: 4, hits: vec![hit.clone()] };
        let json = serde_json::to_string(&window).unwrap();
        assert!(json.contains(r#""track":"9007199254740993""#), "{json}");
        assert_eq!(serde_json::from_str::<Window>(&json).unwrap(), window);
        let place: LyricPlace = (true, hit);
        let json = serde_json::to_string(&place).unwrap();
        assert!(json.starts_with("[true,{"), "{json}");
        assert_eq!(serde_json::from_str::<LyricPlace>(&json).unwrap(), place);
        assert!(
            serde_json::from_str::<LyricPlace>(
                &json.replace(r#""9007199254740993""#, "9007199254740993")
            )
            .is_err()
        );
    }

    #[test]
    fn a_query_too_short_searches_no_lyrics() {
        assert!(searches_lyrics("abc") && searches_lyrics("a b c") && searches_lyrics("ñoñ"));
        assert!(!searches_lyrics("ab") && !searches_lyrics("a b!") && !searches_lyrics(""));
    }

    #[test]
    fn a_word_read_back_matches_as_it_would_be_looked_up() {
        let index = LyricIndex::build([(1, vec!["other others otter side sigh thousand"])]);
        let queries = ["other", "othr", "oth", "o", "sid", "side", "thousnad", "thousan", "x"];
        for (query, prefix) in queries.into_iter().flat_map(|query| [(query, true), (query, false)])
        {
            let chars: Vec<char> = query.chars().collect();
            let read: Vec<(u32, Quality)> = (0..index.size())
                .filter_map(|w| {
                    Some((w as u32, word_quality(query, &chars, index.word_at(w), prefix)?))
                })
                .collect();
            assert_eq!(read, matching_words(&index, query, prefix), "{query} {prefix}");
        }
    }
}
