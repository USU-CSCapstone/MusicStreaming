//! One library's lyric index, for a device's lyric worker (`design/search.md` §2.6): built from
//! the API's lyrics a track at a time, then asked for step one of a search as one window of
//! matches, whose wire form is the core's.

use jewelcase_core::{LyricIndex, LyricIndexBuilder, LyricPlace, Stored, window};
use wasm_bindgen::prelude::*;

use crate::whole;

/// A lyric index being built, then built. Call `free()` when done with one.
#[wasm_bindgen]
#[derive(Default)]
pub struct LyricSearch {
    /// The tracks added so far, until `finish`.
    builder: LyricIndexBuilder,
    /// The index, once `finish` has built it.
    index: Option<LyricIndex>,
}

#[wasm_bindgen]
impl LyricSearch {
    /// An index with no tracks yet.
    #[wasm_bindgen(constructor)]
    pub fn new() -> LyricSearch {
        LyricSearch::default()
    }

    /// Adds track `id`, a decimal string, with `lyrics_json`, its lyrics as the API's `Lyrics`
    /// JSON. Throws on a malformed ID or lyrics, and once the index is built. The error never quotes
    /// the lyrics.
    pub fn add(&mut self, id: &str, lyrics_json: &str) -> Result<(), JsError> {
        if self.index.is_some() {
            return Err(JsError::new("the lyric index is built"));
        }
        let id: i64 = id.parse()?;
        let stored = Stored::from_json(lyrics_json)
            .map_err(|_| JsError::new("the lyrics are not the API's Lyrics JSON"))?;
        self.builder.add(id, stored.lines);
        Ok(())
    }

    /// Builds the index of the tracks added. Throws if it is built already.
    pub fn finish(&mut self) -> Result<(), JsError> {
        if self.index.is_some() {
            return Err(JsError::new("the lyric index is built"));
        }
        self.index = Some(std::mem::take(&mut self.builder).finish());
        Ok(())
    }

    /// How many tracks the index holds. Throws until it is built.
    pub fn tracks(&self) -> Result<f64, JsError> {
        Ok(self.built()?.tracks() as f64)
    }

    /// Step one of a search for `q`, as the core's `Window` in JSON: `{total, at, hits}`, each hit
    /// `{score, track, line}` with the track's ID a decimal string. `exclude` holds the tracks
    /// never kept and `include`, when given, the only tracks kept, each sorted ascending;
    /// `phrase` is whether the query can be a phrase; `after`, when given, the place a page
    /// continues after, as `[rest, hit]`. Throws until the index is built, and on an unsorted
    /// set or a malformed place.
    pub fn search(
        &self,
        q: &str,
        exclude: &[i64],
        include: Option<Vec<i64>>,
        phrase: bool,
        after: Option<String>,
        limit: f64,
    ) -> Result<String, JsError> {
        let index = self.built()?;
        if !exclude.is_sorted() || !include.as_deref().is_none_or(<[i64]>::is_sorted) {
            return Err(JsError::new("track sets must be sorted ascending"));
        }
        let after: Option<LyricPlace> = after.as_deref().map(serde_json::from_str).transpose()?;
        let has = |set: &[i64], id: i64| set.binary_search(&id).is_ok();
        let keep = |id| !has(exclude, id) && include.as_deref().is_none_or(|set| has(set, id));
        let limit = usize::try_from(whole(limit)).unwrap_or(usize::MAX);
        Ok(serde_json::to_string(&window(index, q, keep, phrase, after.as_ref(), limit))?)
    }

    /// The index, or why it cannot be asked yet.
    fn built(&self) -> Result<&LyricIndex, JsError> {
        self.index.as_ref().ok_or_else(|| JsError::new("the lyric index is not built yet"))
    }
}
