//! Search matching and ranking (`requirements/search.md` §3–§4, `design/general.md` §3).
//!
//! One implementation for the server and the device, so both return the same results
//! in the same order. Pure and deterministic: nothing here depends on the platform, the locale,
//! or hash order.
//!
//! Names are folded into words: compatibility forms written plainly (`ﬁ` is `fi`, fullwidth `Ａ`
//! is `a`), accents dropped, case folded with final `ς` as `σ`, apostrophes joining (so `aint` is
//! `Ain't`), anything else that is not a letter or digit separating (so `™` too, not `tm`).
//! Every word of the query must match a word of the name, in any order and two perhaps the same
//! one, in one of three ways:
//!
//! - **exactly**;
//! - **as a prefix**, so results appear from the first character typed;
//! - **with typos**: one for a word of 4 to 7 characters, two from 8, counting a transposed
//!   pair as one. The first character must be right, which keeps the words to try few enough
//!   to meet the time budget, and is the letter people mistype least.
//!
//! The one exception is a leading article in a query of more than one word, which may go
//! unmatched, so `the beatles` finds Beatles.
//!
//! Matches rank by, in order: the whole name matching exactly, a leading article optional on
//! either side (the guardrail that keeps an exact match from being buried); fewer typos; the
//! query's leading article matched, so typing `the` narrows toward names that have it; fewer words
//! matched only as a prefix; fewer words in the name beyond those the query matched. Ties break
//! by kind (tracks, then albums, then artists, then playlists, then tags), then weight, heaviest
//! first, then folded name, then ID. Only a tag weighs anything: the tracks that carry it, so of
//! equally good tags the one with more music comes first.

mod build;
mod distance;
#[cfg(test)]
mod full_scale;
mod lyric_query;
mod lyrics;
mod near;
mod query;
mod rank;
#[cfg(test)]
mod tests;
mod union;
mod words;

pub use build::{Finishing, IndexBuilder};
pub use lyric_query::{
    LyricHit, LyricPlace, LyricScore, PHRASE_TRACKS, RankedLyrics, Window, lift_phrases,
    lyrics_place, searches_lyrics, wants_phrases, window,
};
pub use lyrics::{LyricIndex, LyricIndexBuilder, Stored, is_lyric_line, plain_lines};
pub use query::Score;
pub use rank::Rank;
pub use union::Union;
pub use words::words;

/// What a name names. The order is the tie-break: the more specific thing first
/// (`requirements/search.md` §4).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Kind {
    Track,
    Album,
    Artist,
    Playlist,
    /// A tag, of the type its document's group names: each type is a section of its own.
    Tag,
}

impl Kind {
    /// Every kind, in tie-break order.
    pub const ALL: [Kind; 5] = [Kind::Track, Kind::Album, Kind::Artist, Kind::Playlist, Kind::Tag];
}

/// A thing to find by its name. The constructors are the rule for what is searched, so the
/// server and a device index the same corpus (`requirements/search.md` §2.1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Document {
    kind: Kind,
    /// The section of its kind it is in, where a kind has several: a tag's type.
    group: Option<String>,
    id: i64,
    name: String,
    /// What puts it ahead of a match as good as it, heaviest first.
    weight: u32,
}

impl Document {
    /// A track, by its title.
    pub fn from_track(id: i64, title: String) -> Document {
        Document { kind: Kind::Track, group: None, id, name: title, weight: 0 }
    }

    /// An album, by its title. The unknown album, which has none, is not searched.
    pub fn from_album(id: i64, title: Option<String>) -> Option<Document> {
        title.map(|name| Document { kind: Kind::Album, group: None, id, name, weight: 0 })
    }

    /// An artist, by their name. The unknown artist, who has none, is not searched.
    pub fn from_artist(id: i64, name: Option<String>) -> Option<Document> {
        name.map(|name| Document { kind: Kind::Artist, group: None, id, name, weight: 0 })
    }

    /// A playlist, by its title.
    pub fn from_playlist(id: i64, title: String) -> Document {
        Document { kind: Kind::Playlist, group: None, id, name: title, weight: 0 }
    }

    /// A tag of the type `tag_type`, such as `genre`, by its name, carried by `tracks` tracks.
    /// Each type is its own section, and of tags that match equally well the one with more music
    /// comes first, as the likelier meant (`requirements/search.md` §4).
    pub fn from_tag(id: i64, tag_type: String, name: String, tracks: u64) -> Document {
        let weight = u32::try_from(tracks).unwrap_or(u32::MAX);
        Document { kind: Kind::Tag, group: Some(tag_type), id, name, weight }
    }
}

/// One kind's matches, or one group's of a kind that has groups, best first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Section {
    pub kind: Kind,
    /// The group, for a kind that has them: a tag's type.
    pub group: Option<String>,
    /// The best `limit` matches' IDs.
    pub ids: Vec<i64>,
    /// How many matched in all.
    pub total: usize,
    /// How well the best match matched: sections are ordered by it, and a section of lyrics is
    /// placed among them by it ([`lyrics_place`]).
    pub best: Score,
}

/// A page of one kind's matches, best first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SectionPage {
    pub ids: Vec<i64>,
    /// How many matched in all.
    pub total: usize,
    /// The rank of the page's last match while more follow it, to continue after.
    pub next: Option<Rank>,
}

/// Names by their words, ready to search. Each part is one flat array, ranges of which belong to
/// a word or a document, rather than a value per word or document, so an index of hundreds of
/// thousands of names is a handful of allocations, and builds in little more memory than it keeps.
#[derive(Debug, Default)]
pub struct Index {
    /// Every distinct word, sorted, end to end: word `w` is `text[span(&word_ends, w)]`.
    text: String,
    word_ends: Vec<u32>,
    /// For each word, the documents holding it, ascending: `postings[span(&posting_ends, w)]`.
    postings: Vec<u32>,
    posting_ends: Vec<u32>,
    /// Documents in tie-break order (by kind, then group, then weight, heaviest first, then folded
    /// name, then ID): each one's kind and ID.
    kinds: Vec<Kind>,
    ids: Vec<i64>,
    /// Where the tags start. Only a tag has a group or a weight, and tags sort last, so those are
    /// kept for that block alone: document `d`'s are at `d - tags_from`.
    tags_from: u32,
    /// Each tag's group, an index of `groups`, and weight.
    groups_of: Vec<u32>,
    weights: Vec<u32>,
    /// Every distinct group, sorted, after the empty one of the documents with none, so group
    /// indexes compare as the groups do.
    groups: Vec<String>,
    /// Each document's words as vocabulary indexes, in name order: `words[span(&ends, d)]`.
    words: Vec<u32>,
    ends: Vec<u32>,
}

/// Item `i`'s range of a flat array whose items end at `ends`, each where the one before it
/// ended.
fn span(ends: &[u32], i: usize) -> std::ops::Range<usize> {
    let start = if i == 0 { 0 } else { ends[i - 1] as usize };
    start..ends[i] as usize
}

impl Index {
    /// How many distinct words there are.
    fn vocabulary_len(&self) -> usize {
        self.word_ends.len()
    }

    /// The vocabulary's word `w`.
    fn word(&self, w: usize) -> &str {
        &self.text[span(&self.word_ends, w)]
    }

    /// Document `d`'s group, an index of `groups`: 0, none, for all but a tag.
    fn group_of(&self, d: u32) -> u32 {
        d.checked_sub(self.tags_from).map_or(0, |t| self.groups_of[t as usize])
    }

    /// Document `d`'s weight: 0 for all but a tag.
    fn weight(&self, d: u32) -> u32 {
        d.checked_sub(self.tags_from).map_or(0, |t| self.weights[t as usize])
    }

    /// The documents holding word `w`, ascending.
    fn posting(&self, w: usize) -> &[u32] {
        &self.postings[span(&self.posting_ends, w)]
    }

    /// Document `d`'s words, as vocabulary indexes.
    fn document_words(&self, d: usize) -> &[u32] {
        &self.words[span(&self.ends, d)]
    }
}
