//! Jewelcase shared core.
//!
//! Every rule that must behave identically on the server and on a device lives
//! here (`design/general.md` §3). The crate is pure: no I/O, no clock, no
//! platform APIs. Callers pass in what it needs.

mod decimal;
mod fold;
mod format;
mod identity;
mod lock;
pub mod playlist;
mod queue;
mod search;
mod sort;
mod waveform;

pub use fold::{artists_key, name_key, tag_key};
pub use format::Format;
pub use identity::{
    DURATION_TOLERANCE_MS, MATCH_KEY_VERSION, MatchKeys, canonical_identifier, durations_agree,
    match_keys,
};
pub use lock::Recover;
pub use queue::{
    Anchor, Edit, HISTORY_RUNS, ItemId, PlayRef, PlayRow, QueueCopy, QueueError, QueueState,
    Reading, Recipe, Repeat, Row, Run, Shuffle, Source, Span, SpanList, View, list_hash,
    positions_holding,
};
pub use search::{
    Document, Finishing, Index, IndexBuilder, Kind, LyricHit, LyricIndex, LyricIndexBuilder,
    LyricPlace, LyricScore, PHRASE_TRACKS, Rank, RankedLyrics, Score, Section, SectionPage, Stored,
    Union, Window, is_lyric_line, lift_phrases, lyrics_place, plain_lines, searches_lyrics,
    wants_phrases, window, words,
};
pub use sort::{SortField, SortRow, sort_key, sort_rows, tag_sort_key};
pub use waveform::{shape_waveform, waveform_level};
