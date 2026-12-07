//! The catalog's shared queries by name ([`jewelcase_catalog::query`]), answered from the device
//! database with the search index built from its documents, and with what a lyric index of the
//! lyrics the device holds found.

use std::collections::HashMap;

use jewelcase_catalog::query::{self, LyricsFound, number};
use jewelcase_catalog::search;
use jewelcase_core::{Finishing, IndexBuilder, Stored, Window};
use wasm_bindgen::prelude::*;

use super::Catalog;

/// What a lyric index is asked for a search's lyrics, as `LyricSearch.search` takes it: see
/// [`query::LyricPlan`].
#[wasm_bindgen(getter_with_clone)]
pub struct LyricPlan {
    /// Whether the search searches lyrics; when it does not, the rest is left empty.
    pub searches: bool,
    /// Whether the query can be a phrase.
    pub phrase: bool,
    /// The tracks left out for being hidden, ascending.
    pub exclude: Vec<i64>,
    /// Under a tag filter or narrowed to a container, the only tracks kept, ascending.
    pub include: Option<Vec<i64>>,
    /// The place the page continues after, as `[rest, hit]` JSON.
    pub after: Option<String>,
    /// How many matches are shown.
    pub limit: u32,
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
    /// [`query::lyric_plan`] plans it. Throws for another name and for parameters the server
    /// would refuse, a cursor of another section among them.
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
        Ok(LyricPlan {
            searches: plan.searches,
            phrase: plan.phrase,
            exclude: plan.exclude,
            include: plan.include,
            after: plan.after.as_ref().map(serde_json::to_string).transpose()?,
            limit: u32::try_from(plan.limit)?,
        })
    }

    /// The answer `query` gives `name` (`search` or `searchSection`) with `params`, with what a
    /// lyric index found for its `lyricPlan`: `window`, the JSON text `LyricSearch.search`
    /// returned, and `texts`, the lyrics of the tracks `tracks` (decimal IDs) names, one for one,
    /// each the API's `Lyrics` JSON. A track of the window whose lyrics are not given is not
    /// lifted, and its match is left out. The texts are read for this answer and not kept.
    /// Throws as `query` does, for another name, and on a malformed window, ID or text, whose error never quotes the text.
    #[wasm_bindgen(js_name = lyricAnswer)]
    #[expect(clippy::too_many_arguments, reason = "query's own, and what the lyric index found")]
    pub fn lyric_answer(
        &self,
        user: &str,
        library: &str,
        name: &str,
        params: &str,
        window: &str,
        tracks: Vec<String>,
        texts: Vec<String>,
    ) -> Result<String, JsError> {
        let (user, library) = (number(user, "user")?, number(library, "library")?);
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
        let found = LyricsFound { window, texts: &stored };
        Ok(query::answer_lyrics(
            &self.conn,
            user,
            library,
            name,
            params,
            self.index.as_ref(),
            found,
        )?)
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
