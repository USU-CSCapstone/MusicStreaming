//! Lyrics, ready to search a line at a time (`design/search.md` §2): what a line is, and the
//! index of every track's lines, kept small, since lyrics outweigh names many times over.
//!
//! A track's lyrics are its lines in order: a synced line each, or plain lyrics split at line
//! breaks ([`plain_lines`]). A line is folded into words as a name is ([`words`]). A line with no
//! words, and a section label alone on its line in brackets such as `[Chorus]`, are not indexed;
//! nor is a line again where the track already has it, since a track is one result however often
//! its words recur. Each line indexed keeps its place among the track's lines, for the lines
//! around it to be read back from where the lyrics are stored.
//!
//! The index holds, for each word, the lines it is in, and for each line, how many words it has,
//! but not which, which would double it (`design/search.md` §2.5): matching ranks the lines it
//! finds by what the postings say, and reads the text of only the best few back to see whether
//! they hold the query's words in order.
//!
//! - **a word's lines are ascending, kept as the gaps between them**, which are small for a
//!   common word, in variable-length bytes (seven bits to a byte), most of them one;
//! - **a line's track is found, not stored**: lines are kept a track at a time, and each track
//!   keeps where its lines end;
//! - **the words are kept end to end**, as a name index keeps them, rather than each in an
//!   allocation of its own.

use std::collections::{HashMap, HashSet};

use serde::Deserialize;

use super::query::Vocabulary;
use super::{span, words};

/// The lines of plain lyrics, as their line breaks divide them.
pub fn plain_lines(plain: &str) -> impl Iterator<Item = &str> {
    plain.lines()
}

/// A track's lyrics as stored, as lines: each timed line with when it starts, or plain lyrics
/// split at their line breaks. The lyric index numbers lines so, and so do the matches shown.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Stored {
    /// The lines, in order.
    pub lines: Vec<String>,
    /// When each line starts, in milliseconds, for timed lyrics.
    pub starts: Option<Vec<u64>>,
}

/// The API's `Lyrics`, as far as its lines go: `kind` follows from which of the two is set.
#[derive(Deserialize)]
struct ApiLyrics {
    lines: Option<Vec<ApiLine>>,
    plain: Option<String>,
}

/// A timed line of the API's `Lyrics`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiLine {
    start_ms: u64,
    text: String,
}

impl Stored {
    /// The lyrics stored as `plain` text or `synced` lines, each when it starts and its text:
    /// timed lines when there are any, else plain text, else none.
    pub fn new(plain: Option<String>, synced: Option<Vec<(u64, String)>>) -> Stored {
        match synced {
            Some(synced) => {
                let (starts, lines) = synced.into_iter().unzip();
                Stored { lines, starts: Some(starts) }
            }
            None => Stored {
                lines: plain
                    .as_deref()
                    .map_or_else(Vec::new, |plain| plain_lines(plain).map(str::to_owned).collect()),
                starts: None,
            },
        }
    }

    /// The lyrics in `json`, the API's `Lyrics` as `getLyrics` answers it, as [`Stored::new`]
    /// gives them from the columns the answer was made from. Fails on JSON of another shape.
    pub fn from_json(json: &str) -> serde_json::Result<Stored> {
        let ApiLyrics { lines, plain } = serde_json::from_str(json)?;
        let synced = lines.map(|lines| lines.into_iter().map(|l| (l.start_ms, l.text)).collect());
        Ok(Stored::new(plain, synced))
    }
}

/// Whether `line` is a line of lyrics, as the index and what shows a match count them: not blank,
/// nor a section label alone on its line.
pub fn is_lyric_line(line: &str) -> bool {
    !is_label(line) && !words(line).is_empty()
}

/// Whether `line` is a section label alone on its line, such as `[Chorus]` or `[Verse 2]`.
pub(super) fn is_label(line: &str) -> bool {
    let line = line.trim();
    line.starts_with('[') && line.ends_with(']')
}

/// Every track's lyrics by their lines, ready to search.
#[derive(Debug, Default)]
pub struct LyricIndex {
    /// Every distinct word, sorted, end to end: word `w` is `text[span(&word_ends, w)]`, and a
    /// word's number is its place.
    text: String,
    word_ends: Vec<u32>,
    /// Each word's lines, ascending, as gaps in variable-length bytes:
    /// `postings[span(&posting_ends, w)]`.
    postings: Vec<u8>,
    posting_ends: Vec<u32>,
    /// Each line's place among its track's lines as given.
    line_numbers: Vec<u16>,
    /// Each line's words, counted, up to 255.
    line_lengths: Vec<u8>,
    /// The tracks' IDs, in the order they were added, and where each one's lines end: track `t`'s
    /// are `span(&track_ends, t)`.
    track_ids: Vec<i64>,
    track_ends: Vec<u32>,
}

/// A lyric index being built a track at a time, so that what building holds beyond the index is
/// one track's lines, never every track's: the lyrics can be read a batch at a time and dropped.
#[derive(Debug, Default)]
pub struct LyricIndexBuilder {
    /// The index so far, but for its vocabulary and postings, kept below until they are sorted.
    index: LyricIndex,
    /// Each word's number as it was first met, and its lines as gaps, and its last line.
    numbers: HashMap<String, u32>,
    postings: Vec<Vec<u8>>,
    last_lines: Vec<u32>,
}

impl LyricIndexBuilder {
    /// Adds track `id`'s lyrics, its lines in order. A track with no line to index is left out;
    /// past 65,535 lines, the rest of a track's are. Each track is added once, in any order.
    pub fn add<L: AsRef<str>>(&mut self, id: i64, lines: impl IntoIterator<Item = L>) {
        let start = self.index.line_numbers.len() as u32;
        let mut seen: HashSet<Vec<u32>> = HashSet::new();
        for (at, line) in lines.into_iter().enumerate() {
            let Ok(at) = u16::try_from(at) else { break };
            let line = line.as_ref();
            if is_label(line) {
                continue;
            }
            let words: Vec<u32> = words(line).into_iter().map(|word| self.number(word)).collect();
            if words.is_empty() || seen.contains(&words) {
                continue;
            }
            let l = self.index.line_numbers.len() as u32;
            self.index.line_numbers.push(at);
            self.index.line_lengths.push(u8::try_from(words.len()).unwrap_or(u8::MAX));
            for &w in &words {
                let last = &mut self.last_lines[w as usize];
                // A word twice in a line is one posting.
                if *last != l {
                    let gap = if *last == NONE { l } else { l - *last };
                    put_varint(&mut self.postings[w as usize], gap);
                    *last = l;
                }
            }
            seen.insert(words);
        }
        if self.index.line_numbers.len() as u32 > start {
            self.index.track_ids.push(id);
            self.index.track_ends.push(self.index.line_numbers.len() as u32);
        }
    }

    /// The number of `word`, given it if it is new.
    fn number(&mut self, word: String) -> u32 {
        if let Some(&w) = self.numbers.get(&word) {
            return w;
        }
        let w = self.postings.len() as u32;
        self.numbers.insert(word, w);
        self.postings.push(Vec::new());
        self.last_lines.push(NONE);
        w
    }

    /// The index of every track added.
    pub fn finish(self) -> LyricIndex {
        let LyricIndexBuilder { mut index, numbers, mut postings, last_lines: _ } = self;
        // Sorted, so words are found by prefix in one range, as a name's are.
        let mut vocabulary: Vec<(String, u32)> = numbers.into_iter().collect();
        vocabulary.sort_unstable();
        // Reserved at their final lengths, so none grows by doubling while every word's postings
        // are still held: that would set the build's peak.
        index.postings.reserve_exact(postings.iter().map(Vec::len).sum());
        index.posting_ends.reserve_exact(vocabulary.len());
        index.text.reserve_exact(vocabulary.iter().map(|(word, _)| word.len()).sum());
        index.word_ends.reserve_exact(vocabulary.len());
        for (word, w) in vocabulary {
            index.postings.extend_from_slice(&std::mem::take(&mut postings[w as usize]));
            index.posting_ends.push(index.postings.len() as u32);
            index.text.push_str(&word);
            index.word_ends.push(index.text.len() as u32);
        }
        index.shrink();
        index
    }
}

/// No line yet, as a word's last line.
const NONE: u32 = u32::MAX;

impl LyricIndex {
    /// An index of `tracks`' lyrics, each a track's ID and its lines in order, as
    /// [`LyricIndexBuilder`] builds it.
    pub fn build<L: AsRef<str>>(tracks: impl IntoIterator<Item = (i64, Vec<L>)>) -> LyricIndex {
        let mut builder = LyricIndexBuilder::default();
        for (id, lines) in tracks {
            builder.add(id, lines);
        }
        builder.finish()
    }

    /// Lets go of what building left spare.
    fn shrink(&mut self) {
        self.text.shrink_to_fit();
        self.word_ends.shrink_to_fit();
        self.postings.shrink_to_fit();
        self.posting_ends.shrink_to_fit();
        self.line_numbers.shrink_to_fit();
        self.line_lengths.shrink_to_fit();
        self.track_ids.shrink_to_fit();
        self.track_ends.shrink_to_fit();
    }

    /// How many bytes the index holds, all told, for the tests and the benchmark to measure.
    #[cfg(test)]
    pub(super) fn bytes(&self) -> usize {
        self.parts().iter().map(|(_, bytes)| bytes).sum()
    }

    /// What each part of the index holds, in bytes, for the benchmark to say where they go.
    #[cfg(test)]
    pub(super) fn parts(&self) -> [(&'static str, usize); 5] {
        let vocabulary = self.text.capacity() + self.word_ends.capacity() * size_of::<u32>();
        let postings = self.postings.capacity() + self.posting_ends.capacity() * size_of::<u32>();
        let tracks = self.track_ids.capacity() * size_of::<i64>()
            + self.track_ends.capacity() * size_of::<u32>();
        [
            ("postings", postings),
            ("line lengths", self.line_lengths.capacity()),
            ("line places", self.line_numbers.capacity() * size_of::<u16>()),
            ("tracks", tracks),
            ("vocabulary", vocabulary),
        ]
    }

    /// How many tracks have lines indexed.
    pub fn tracks(&self) -> usize {
        self.track_ids.len()
    }

    /// How many lines are indexed.
    pub(super) fn lines(&self) -> usize {
        self.line_numbers.len()
    }

    /// The number of `word`, if any line has it, looked for one word at a time, as a test's small
    /// index allows.
    #[cfg(test)]
    pub(super) fn word(&self, word: &str) -> Option<u32> {
        (0..self.size()).find(|&w| self.word_at(w) == word).map(|w| w as u32)
    }

    /// The lines word `w` is in, ascending.
    pub(super) fn lines_of(&self, w: u32) -> impl Iterator<Item = u32> + '_ {
        let mut previous = 0;
        Varints(&self.postings[span(&self.posting_ends, w as usize)]).map(move |gap| {
            previous += gap;
            previous
        })
    }

    /// How many bytes word `w`'s lines take, at least one a line.
    pub(super) fn posting_bytes(&self, w: u32) -> usize {
        span(&self.posting_ends, w as usize).len()
    }

    /// How many words line `l` has, up to 255.
    pub(super) fn length(&self, l: u32) -> u8 {
        self.line_lengths[l as usize]
    }

    /// The track line `l` is of, by its ID, and the line's place among the track's lines.
    #[cfg(test)]
    pub(super) fn place(&self, l: u32) -> (i64, u16) {
        self.track_walk().place(l)
    }

    /// A walk through the tracks, from the first, for lines asked for in ascending order.
    pub(super) fn track_walk(&self) -> Tracks<'_> {
        Tracks { index: self, t: 0 }
    }
}

/// A walk through an index's tracks for its lines in ascending order: each line's track is found
/// from the last one's, so a whole walk reads each track once.
pub(super) struct Tracks<'a> {
    index: &'a LyricIndex,
    t: usize,
}

impl Tracks<'_> {
    /// The track line `l` is of, by its ID, and the line's place among the track's lines. Lines
    /// are asked for in ascending order.
    pub(super) fn place(&mut self, l: u32) -> (i64, u16) {
        let ends = &self.index.track_ends;
        if ends[self.t] <= l {
            // Galloping, as for postings: the next line's track is usually this one or near.
            let rest = &ends[self.t..];
            let mut step = 1;
            while step < rest.len() && rest[step] <= l {
                step *= 2;
            }
            self.t += rest[..(step + 1).min(rest.len())].partition_point(|&end| end <= l);
        }
        (self.index.track_ids[self.t], self.index.line_numbers[l as usize])
    }
}

impl Vocabulary for LyricIndex {
    fn size(&self) -> usize {
        self.word_ends.len()
    }

    fn word_at(&self, w: usize) -> &str {
        &self.text[span(&self.word_ends, w)]
    }
}

/// Appends `n` in variable-length bytes: seven bits to a byte, low first, the high bit set on
/// every byte but the last.
fn put_varint(out: &mut Vec<u8>, mut n: u32) {
    while n >= 0x80 {
        out.push((n as u8) | 0x80);
        n >>= 7;
    }
    out.push(n as u8);
}

/// The numbers in bytes [`put_varint`] wrote.
struct Varints<'a>(&'a [u8]);

impl Iterator for Varints<'_> {
    type Item = u32;

    fn next(&mut self) -> Option<u32> {
        let mut n = 0u32;
        let mut shift = 0;
        loop {
            let (&byte, rest) = self.0.split_first()?;
            self.0 = rest;
            n |= u32::from(byte & 0x7F) << shift;
            if byte & 0x80 == 0 {
                return Some(n);
            }
            shift += 7;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Each line `word` is in: its track, its place, and how many words it has.
    fn found(index: &LyricIndex, word: &str) -> Vec<(i64, u16, u8)> {
        let Some(w) = index.word(word) else { return Vec::new() };
        index
            .lines_of(w)
            .map(|l| {
                let (track, at) = index.place(l);
                (track, at, index.length(l))
            })
            .collect()
    }

    #[test]
    fn lines_are_indexed_by_their_words_with_their_places() {
        let index = LyricIndex::build([
            (7, vec!["Say it ain't so", "I will not go", "Say it ain’t so!"]),
            (3, vec!["", "[Chorus]", "so long", "  "]),
        ]);
        assert_eq!((index.tracks(), index.lines()), (2, 3));
        assert_eq!(
            found(&index, "so"),
            [(7, 0, 4), (3, 2, 2)],
            "the repeated line once, at its first place; the blank and the label not at all"
        );
        assert_eq!(found(&index, "go"), [(7, 1, 4)]);
        assert_eq!(found(&index, "aint"), [(7, 0, 4)], "folded as a name is");
        assert_eq!(found(&index, "chorus"), []);
        assert_eq!(found(&index, "nowhere"), []);
    }

    #[test]
    fn a_word_twice_in_a_line_is_that_line_once_and_counts_twice() {
        let index = LyricIndex::build([(1, vec!["love love me do"]), (2, vec!["love is all"])]);
        assert_eq!(found(&index, "love"), [(1, 0, 4), (2, 0, 3)]);
        let words: Vec<&str> = (0..index.size()).map(|w| index.word_at(w)).collect();
        assert_eq!(words, ["all", "do", "is", "love", "me"], "sorted");
        assert_eq!(index.word("me"), Some(4));
    }

    #[test]
    fn a_words_lines_read_back_from_the_gaps_between_them() {
        // `rain` is first on the third line indexed, then on three more, so no gap between them is
        // the line it ends at: each is read back only by adding up the gaps before it.
        let index = LyricIndex::build([
            (1, vec!["sun", "sky", "rain on me", "sun", "more rain", "dry", "dry", "rain again"]),
            (2, vec!["no rain here"]),
        ]);
        assert_eq!(found(&index, "rain"), [(1, 2, 3), (1, 4, 2), (1, 7, 2), (2, 0, 3)]);
    }

    #[test]
    fn a_track_with_nothing_to_index_is_left_out() {
        let index = LyricIndex::build([(1, vec!["", "[Instrumental]"]), (2, vec!["la"])]);
        assert_eq!((index.tracks(), index.lines()), (1, 1));
        assert!(LyricIndex::build(Vec::<(i64, Vec<&str>)>::new()).bytes() < 64);
    }

    #[test]
    fn numbers_read_back_from_their_bytes() {
        let numbers = [0, 1, 127, 128, 300, 16_383, 16_384, u32::MAX];
        let mut bytes = Vec::new();
        for n in numbers {
            put_varint(&mut bytes, n);
        }
        assert_eq!(Varints(&bytes).collect::<Vec<_>>(), numbers);
        assert_eq!(bytes.len(), 1 + 1 + 1 + 2 + 2 + 2 + 3 + 5);
    }

    #[test]
    fn blanks_and_labels_are_not_lines() {
        assert!(is_lyric_line("Say it ain't so") && is_lyric_line("[Chorus] la la"));
        assert!(!is_lyric_line("") && !is_lyric_line("  ") && !is_lyric_line("?!"));
        assert!(!is_lyric_line("[Chorus]") && !is_lyric_line(" [Verse 2] "));
    }

    #[test]
    fn plain_lyrics_are_lines_at_their_breaks() {
        assert_eq!(
            plain_lines("one\ntwo\r\n\nthree").collect::<Vec<_>>(),
            ["one", "two", "", "three"]
        );
    }

    #[test]
    fn stored_lyrics_are_lines_in_either_form() {
        let synced = vec![(0, "one".to_owned()), (900, String::new())];
        let stored = Stored::new(None, Some(synced));
        assert_eq!(
            (stored.lines, stored.starts),
            (vec!["one".to_owned(), String::new()], Some(vec![0, 900]))
        );
        let stored = Stored::new(Some("one\n\n[Chorus]\ntwo".to_owned()), None);
        assert_eq!(stored.lines, ["one", "", "[Chorus]", "two"]);
        assert_eq!(stored.starts, None);
        assert!(Stored::new(None, None).lines.is_empty());
    }

    /// A track's lyrics as `track_lyrics`' `plain` and `synced` columns hold them.
    type Columns = (Option<String>, Option<Vec<(u64, String)>>);

    /// Lyrics in each shape the scanner and the fixture store.
    fn shapes() -> Vec<Columns> {
        let synced = |lines: &[(u64, &str)]| {
            Some(lines.iter().map(|&(start, text)| (start, text.to_owned())).collect())
        };
        vec![
            (None, synced(&[(0, "Say it ain't so"), (2500, "I will not go")])),
            (None, synced(&[(0, "one"), (900, ""), (1800, "[Chorus]")])),
            (Some("Lights off\nOther side of the world".to_owned()), None),
            (None, None),
            (Some("[Verse]\nHello from the other side\n\n[Chorus]\nla la".to_owned()), None),
            (Some("\u{FEFF}Hello\nthere".to_owned()), None),
            (Some("one\r\ntwo\r\n\r\nthree\r\n".to_owned()), None),
        ]
    }

    /// The API's `Lyrics` JSON for `plain` and `synced` columns, as `getLyrics` answers.
    fn api_json(plain: &Option<String>, synced: &Option<Vec<(u64, String)>>) -> String {
        let value = match synced {
            Some(lines) => serde_json::json!({
                "kind": "synced",
                "lines": lines
                    .iter()
                    .map(|(start, text)| serde_json::json!({ "startMs": start, "text": text }))
                    .collect::<Vec<_>>(),
                "plain": null,
            }),
            None => serde_json::json!({
                "kind": if plain.is_some() { "plain" } else { "none" },
                "lines": null,
                "plain": plain,
            }),
        };
        value.to_string()
    }

    #[test]
    fn lyrics_from_the_api_are_the_lines_stored() {
        for (plain, synced) in shapes() {
            let json = api_json(&plain, &synced);
            let from_json = Stored::from_json(&json).unwrap();
            assert_eq!(from_json, Stored::new(plain, synced), "{json}");
        }
        for malformed in ["", "[]", "{\"lines\": 3}", "{\"lines\": [{\"text\": \"a\"}]}", "{"] {
            assert!(Stored::from_json(malformed).is_err(), "{malformed}");
        }
    }

    #[test]
    fn an_index_built_from_the_apis_lyrics_finds_what_the_stored_ones_do() {
        let mut from_api = LyricIndexBuilder::default();
        let mut from_columns = LyricIndexBuilder::default();
        for (id, (plain, synced)) in (1..).zip(shapes()) {
            from_api.add(id, Stored::from_json(&api_json(&plain, &synced)).unwrap().lines);
            from_columns.add(id, Stored::new(plain, synced).lines);
        }
        let (from_api, from_columns) = (from_api.finish(), from_columns.finish());
        assert_eq!(from_api.tracks(), 6, "the lyrics with no lines are left out");
        assert_eq!(from_api.tracks(), from_columns.tracks());
        for query in ["other side", "hello", "chorus", "two", "three", "one", "say aint", "la"] {
            let hits = from_api.search(query, |_| true);
            assert_eq!(hits, from_columns.search(query, |_| true), "{query}");
            assert!(!hits.is_empty() || query == "chorus", "{query}");
        }
        assert_eq!(found(&from_api, "three"), [(7, 3, 1)], "a place past a blank line");
    }
}
