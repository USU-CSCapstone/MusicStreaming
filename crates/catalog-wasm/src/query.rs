//! The catalog's shared queries by name ([`jewelcase_catalog::query`]), answered from the device
//! database with the search index built from its documents, and with what a lyric index of the
//! lyrics the device holds found.

use std::collections::HashMap;

use jewelcase_catalog::query::{self, LyricOutcome, LyricsFound, number};
use jewelcase_catalog::search;
use jewelcase_core::{Finishing, IndexBuilder, Stored, Window};
use wasm_bindgen::prelude::*;

use super::Catalog;

/// What a lyric index is asked for a search's lyrics, as `LyricSearch.search` takes it, and what
/// the plan read for `lyricAnswer` and `lyricUnsearched`, which take it: see
/// [`query::LyricPlan`]. Call `free()` when done with it, after its answer.
#[wasm_bindgen]
pub struct LyricPlan {
    /// The plan.
    plan: query::LyricPlan,
    /// The place the page continues after, as `[rest, hit]` JSON.
    after: Option<String>,
    /// How many matches are shown.
    limit: u32,
}

#[wasm_bindgen]
impl LyricPlan {
    /// Whether the search searches lyrics; when it does not, the rest is left empty.
    #[wasm_bindgen(getter)]
    pub fn searches(&self) -> bool {
        self.plan.searches
    }

    /// Whether the query can be a phrase.
    #[wasm_bindgen(getter)]
    pub fn phrase(&self) -> bool {
        self.plan.phrase
    }

    /// The tracks left out for being hidden, ascending.
    #[wasm_bindgen(getter)]
    pub fn exclude(&self) -> Vec<i64> {
        self.plan.exclude.clone()
    }

    /// Under a tag filter or narrowed to a container, the only tracks kept, ascending.
    #[wasm_bindgen(getter)]
    pub fn include(&self) -> Option<Vec<i64>> {
        self.plan.include.clone()
    }

    /// The place the page continues after, as `[rest, hit]` JSON.
    #[wasm_bindgen(getter)]
    pub fn after(&self) -> Option<String> {
        self.after.clone()
    }

    /// How many matches are shown.
    #[wasm_bindgen(getter)]
    pub fn limit(&self) -> u32 {
        self.limit
    }
}

/// A search index under construction: the documents read into a builder, then the builder's sorts.
pub(crate) enum Building {
    Reading { library: i64, reading: search::Reading, builder: IndexBuilder },
    Finishing(Finishing),
}

#[wasm_bindgen]
impl Catalog {
    /// Builds the search index of `library` (the file's own) from the device's documents,
    /// replacing an earlier one, which is let go first, so that the two are never held at once.
    /// If the build fails there is none. The caller decides when: the index is not kept in step
    /// with `commit`. Holds the worker until it is done; see `indexBegin` for a build in parts.
    #[wasm_bindgen(js_name = buildIndex)]
    pub fn build_index(&mut self, library: &str) -> Result<(), JsError> {
        self.index_begin(library)?;
        while !self.index_step(u32::MAX)? {}
        Ok(())
    }

    /// Starts building the search index of `library` (the file's own) in parts, which
    /// `indexStep` does one after another: the earlier index, and any build under way, are let
    /// go. The rows must not change before the last part, or the index is of neither version: the
    /// caller begins again then.
    #[wasm_bindgen(js_name = indexBegin)]
    pub fn index_begin(&mut self, library: &str) -> Result<(), JsError> {
        let library = number(library, "library")?;
        self.index = None;
        self.building = Some(Building::Reading {
            library,
            reading: search::Reading::default(),
            builder: IndexBuilder::default(),
        });
        Ok(())
    }

    /// Does one part of the build `indexBegin` started, about `limit` documents' or sorted
    /// elements' worth of work, and says whether the index is now built. If it fails there is
    /// none, and no build under way.
    #[wasm_bindgen(js_name = indexStep)]
    pub fn index_step(&mut self, limit: u32) -> Result<bool, JsError> {
        let limit = limit as usize;
        let Some(building) = self.building.take() else {
            return Err(JsError::new("no index is being built"));
        };
        match building {
            Building::Reading { library, mut reading, mut builder } => {
                let all =
                    search::documents_from(&self.conn, library, &mut reading, limit, |document| {
                        builder.add(document)
                    })?;
                self.building = Some(if all {
                    Building::Finishing(builder.finishing())
                } else {
                    Building::Reading { library, reading, builder }
                });
                Ok(false)
            }
            Building::Finishing(mut finishing) => {
                if finishing.step(limit) {
                    self.index = Some(finishing.into_index());
                    return Ok(true);
                }
                self.building = Some(Building::Finishing(finishing));
                Ok(false)
            }
        }
    }

    /// Lets go of the search index, if there is one, and of a build under way, so another
    /// library's can take its memory.
    #[wasm_bindgen(js_name = dropIndex)]
    pub fn drop_index(&mut self) {
        self.index = None;
        self.building = None;
    }

    /// What a lyric index is asked for the operation `name`, `search` or `searchSection`, with
    /// `params` as `query` takes them, for `user` in `library` (decimal IDs), as
    /// [`query::lyric_plan`] plans it, with what it read for the answer. Throws for another name
    /// and for parameters the server would refuse, a cursor of another section among them. The
    /// plan is of the file as it is now: the caller answers it with the `Catalog` that made it,
    /// and only while the file is unchanged.
    #[wasm_bindgen(js_name = lyricPlan)]
    pub fn lyric_plan(
        &self,
        user: &str,
        library: &str,
        name: &str,
        params: &str,
    ) -> Result<LyricPlan, JsError> {
        let (user, library) = (number(user, "user")?, number(library, "library")?);
        let plan = query::lyric_plan(&self.conn, user, library, name, params)?;
        let after = plan.after.as_ref().map(serde_json::to_string).transpose()?;
        let limit = u32::try_from(plan.limit)?;
        Ok(LyricPlan { plan, after, limit })
    }

    /// The answer `query` gives the search `plan` planned, with what a lyric index found for it:
    /// `window`, the JSON text `LyricSearch.search` returned, and `texts`, the lyrics of the
    /// tracks `tracks` (decimal IDs) names, one for one, each the API's `Lyrics` JSON. A track of
    /// the window whose lyrics are not given is not lifted, and its match is left out. The texts
    /// are read for this answer and not kept; nothing the plan read is read again, so the file
    /// must be as it was when this `Catalog` made the plan. `lyricCoverage` is `partial` when a
    /// track the search keeps has lyrics the file's sidecar does not hold. A device with no
    /// lyric index asks with the window `{"total":0,"at":0,"hits":[]}` and no texts. A plan that
    /// searches no lyrics is answered as `query` answers it. The plan is borrowed: the caller
    /// frees it. Throws as `query` does, and on a malformed window, ID or text, whose error
    /// never quotes the text.
    #[wasm_bindgen(js_name = lyricAnswer)]
    pub fn lyric_answer(
        &self,
        plan: &LyricPlan,
        window: &str,
        tracks: Vec<String>,
        texts: Vec<String>,
    ) -> Result<String, JsError> {
        if tracks.len() != texts.len() {
            return Err(JsError::new("tracks and texts must be as many"));
        }
        let window: Window = serde_json::from_str(window)?;
        let mut stored = HashMap::with_capacity(tracks.len());
        for (track, text) in tracks.iter().zip(&texts) {
            let text = Stored::from_json(text)
                .map_err(|_| JsError::new("the lyrics are not the API's Lyrics JSON"))?;
            stored.insert(number(track, "track")?, text);
        }
        let found = LyricOutcome::Searched(LyricsFound { window, texts: &stored });
        let (index, missed) = (self.index.as_ref(), Some(&self.missed_lyrics));
        Ok(query::answer_lyrics(&self.conn, &plan.plan, index, found, missed)?)
    }

    /// The answer `query` gives the search `plan` planned when no lyrics could be searched: the
    /// names alone, and, where the plan searches lyrics, `lyricCoverage` set to `indexing` if
    /// `indexing` (the lyric index is still being built), and otherwise (it failed to build, or
    /// no key is kept) to `partial` when a track the search keeps has lyrics, else absent.
    /// Nothing the plan read is read again, so the file must be as it was when the plan was
    /// made by this `Catalog`. A plan that searches no lyrics is answered as `query` answers it.
    /// The plan is borrowed: the caller frees it. Throws as `query` does.
    #[wasm_bindgen(js_name = lyricUnsearched)]
    pub fn lyric_unsearched(&self, plan: &LyricPlan, indexing: bool) -> Result<String, JsError> {
        let outcome = if indexing { LyricOutcome::Indexing } else { LyricOutcome::NotSearched };
        let index = self.index.as_ref();
        Ok(query::answer_lyrics(&self.conn, &plan.plan, index, outcome, None)?)
    }

    /// Answers the operation `name` (an API operation's ID, such as `listTracks`) with `params`,
    /// a JSON object spelled as the API's query and path parameters, for `user` in `library`
    /// (decimal IDs). Returns the JSON text the server sends, serialized once and passed to JS as
    /// it is. Throws on an unknown name, parameters the API would refuse, or a query that fails;
    /// `search` and search recipes throw until `buildIndex` has run. A list's counted total is
    /// remembered until the next `stage`, `commit` or `sql`.
    pub fn query(
        &self,
        user: &str,
        library: &str,
        name: &str,
        params: &str,
    ) -> Result<String, JsError> {
        let (user, library) = (number(user, "user")?, number(library, "library")?);
        Ok(query::answer(
            &self.conn,
            user,
            library,
            name,
            params,
            self.index.as_ref(),
            Some(&self.totals),
        )?)
    }
}
