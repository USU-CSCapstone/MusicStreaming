//! Near misses (`requirements/search.md` §8): when a search finds nothing, the names it nearly
//! found, since a user who mistyped badly still meant something.
//!
//! The query is matched again, more loosely than a search matches it, and only by a caller whose
//! search found nothing, so a search that finds something never pays for it:
//!
//! - **a wrong first letter**, so `baylor` nearly finds Taylor;
//! - **one more typo** than a search allows a word of its length, so `swfiit` nearly finds Swift;
//! - **one word left unmatched**, the one the name lacks, when the query has more than one beyond
//!   a leading article, so `taylor swift live` nearly finds Taylor Swift.
//!
//! A word of fewer than three letters is matched as a search matches it, or one letter would
//! nearly find every name there is. Only the near misses that leave the fewest words unmatched
//! are offered: where a name matches every word, one that matches only some of them would only
//! be noise beside it. They rank by fewer typos, then fewer words matched only as a prefix,
//! then fewer words in the name beyond those matched, then as a search breaks ties. Names that
//! fold to the same words are one near miss. What a search would leave out, the caller's `keep`
//! leaves out here too, and so does a type of tag the caller asks for, so a near miss never
//! names what the search could not have found.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

use super::distance::distance;
use super::query::{
    MAX_FUZZY_CHARS, MAX_QUERY_WORDS, Quality, leading_article, matching_words, quality,
    typos_allowed,
};
use super::{Index, Kind, Union, words};
use crate::fold::ARTICLES;

/// Words shorter than this are matched as a search matches them, never more loosely.
const MIN_LOOSE_CHARS: usize = 3;

/// One near miss, with what places it among others: how nearly it matched, then the tie-break
/// of a search, written out in values, so near misses from two indexes compare as one index's.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct Miss {
    /// Words left unmatched, typos, words matched only as a prefix, and words beyond those
    /// matched: fewer is nearer.
    nearness: (u32, u32, u32, u32),
    kind: Kind,
    group: Option<String>,
    weight: Reverse<u32>,
    /// The name's folded words, which make two near misses one when they are the same.
    words: Vec<String>,
    id: i64,
}

impl Index {
    /// Up to `n` near misses for `query`, of `kinds`, of tags only those of `tag_type` if it names
    /// one, and kept by `keep`, nearest first, as each one's kind and ID: what a search that found
    /// nothing nearly found. No two have the same name, as folded. A type of tag is left out
    /// before the nearest are chosen, so another type's never stands in for a nearer one.
    pub fn near_misses(
        &self,
        query: &str,
        kinds: &[Kind],
        tag_type: Option<&str>,
        n: usize,
        keep: impl Fn(Kind, i64) -> bool,
    ) -> Vec<(Kind, i64)> {
        let misses = self.ranked_misses(query, kinds, tag_type, n, keep);
        misses.into_iter().map(|m| (m.kind, m.id)).collect()
    }

    /// As [`Index::near_misses`], with what places each among others, to merge with another
    /// index's.
    pub(super) fn ranked_misses(
        &self,
        query: &str,
        kinds: &[Kind],
        tag_type: Option<&str>,
        n: usize,
        keep: impl Fn(Kind, i64) -> bool,
    ) -> Vec<Miss> {
        self.misses(query, kinds, tag_type, n, keep, true)
    }

    /// As [`Index::ranked_misses`], matching every query word against every document, as it would
    /// without leaving out those already too far: what the pruned matching must equal.
    #[cfg(test)]
    pub(super) fn exhaustive_misses(&self, query: &str, kinds: &[Kind], n: usize) -> Vec<Miss> {
        self.misses(query, kinds, None, n, |_, _| true, false)
    }

    /// The near misses of [`Index::ranked_misses`]; `prune` leaves out a document once it is too
    /// far to be one.
    fn misses(
        &self,
        query: &str,
        kinds: &[Kind],
        tag_type: Option<&str>,
        n: usize,
        keep: impl Fn(Kind, i64) -> bool,
        prune: bool,
    ) -> Vec<Miss> {
        let mut query_words = words(query);
        query_words.truncate(MAX_QUERY_WORDS);
        if query_words.is_empty() || n == 0 {
            return Vec::new();
        }
        let optional = leading_article(&query_words, |word| ARTICLES.contains(&word.as_str()));
        let required = query_words.len() - optional;
        // Of tags, only those of `tag_type`, if it names one, which none here may be.
        let tag_group = tag_type.map(|tag_type| self.group_number(tag_type));
        let of_type = |kind: Kind, d: u32| {
            kind != Kind::Tag || tag_group.is_none_or(|group| group == Some(self.group_of(d)))
        };

        // For each query word, how well every document loosely matched it; and for each
        // document, how many of the required words it matched.
        let mut best: Vec<Vec<Quality>> = Vec::with_capacity(query_words.len());
        let mut matched = vec![0u32; self.ids.len()];
        let mut candidates = Vec::new();
        // A near miss leaves at most one required word unmatched, so once two are matched, a
        // document that matched neither is out, and one left out by each word after it: then only
        // those still in reach are matched, against their own words rather than the whole
        // vocabulary, which a pasted line of many words would otherwise scan for each. The
        // article goes last, as it decides nothing but how near.
        let mut in_reach: Option<Vec<u32>> = None;
        let mut seen = Vec::new();
        let order = (optional..query_words.len()).chain(0..optional);
        for (done, i) in order.enumerate() {
            let required_word = i >= optional;
            let mut qualities = vec![0; self.ids.len()];
            let mut mark = |d: u32, q: Quality| {
                let slot = &mut qualities[d as usize];
                if *slot == 0 && required_word {
                    if matched[d as usize] == 0 {
                        candidates.push(d);
                    }
                    matched[d as usize] += 1;
                }
                if *slot == 0 || q < *slot {
                    *slot = q;
                }
            };
            match &in_reach {
                None => {
                    let all = 0..self.vocabulary_len() as u32;
                    for (w, q) in self.loosely_matching_words(&query_words[i], all) {
                        self.posting(w as usize).iter().for_each(|&d| mark(d, q));
                    }
                }
                Some(docs) => {
                    // The words of the documents in reach, each once.
                    seen.resize(self.vocabulary_len(), false);
                    let mut theirs = Vec::new();
                    for &d in docs {
                        for &w in self.document_words(d as usize) {
                            if !std::mem::replace(&mut seen[w as usize], true) {
                                theirs.push(w);
                            }
                        }
                    }
                    theirs.iter().for_each(|&w| seen[w as usize] = false);
                    let found = self.loosely_matching_words(&query_words[i], theirs.into_iter());
                    let found: HashMap<u32, Quality> = found.into_iter().collect();
                    for &d in docs {
                        for w in self.document_words(d as usize) {
                            if let Some(&q) = found.get(w) {
                                mark(d, q);
                            }
                        }
                    }
                }
            }
            best.push(qualities);
            // After `done + 1` required words, one still in reach has matched all but one at most.
            if prune && required_word && done >= 1 {
                let least = done as u32;
                let docs: Vec<u32> =
                    candidates.iter().copied().filter(|&d| matched[d as usize] >= least).collect();
                if docs.is_empty() {
                    return Vec::new();
                }
                in_reach = Some(docs);
            }
        }

        let mut scored: Vec<((u32, u32, u32, u32), u32)> = Vec::new();
        for d in candidates {
            let missed = required as u32 - matched[d as usize];
            let (kind, id) = (self.kinds[d as usize], self.ids[d as usize]);
            // One word may go unmatched. A query of one has none to spare, and needs no rule for
            // it: a document is a candidate only once it matches a required word.
            if missed > 1 || !kinds.contains(&kind) || !of_type(kind, d) || !keep(kind, id) {
                continue;
            }
            let (mut typos, mut prefixes, mut matched_all) = (0, 0, 0);
            for qualities in &best {
                let q = qualities[d as usize];
                if q > 0 {
                    typos += u32::from((q - 1) / 2);
                    prefixes += u32::from((q - 1) % 2);
                    matched_all += 1;
                }
            }
            let extra = (self.doc_words(d).count() as u32).saturating_sub(matched_all);
            scored.push(((missed, typos, prefixes, extra), d));
        }
        // Document order is a search's tie-break.
        scored.sort_unstable();
        let fewest_missed = scored.first().map(|((missed, ..), _)| *missed);
        scored.retain(|((missed, ..), _)| Some(*missed) == fewest_missed);

        let mut seen: HashSet<Vec<&str>> = HashSet::new();
        let mut misses = Vec::new();
        for (nearness, d) in scored {
            if misses.len() == n {
                break;
            }
            if !seen.insert(self.doc_words(d).collect()) {
                continue;
            }
            let at = d as usize;
            let (kind, group) = (self.kinds[at], self.group_of(d));
            let (weight, id) = (self.weight(d), self.ids[at]);
            let words = self.doc_words(d).map(str::to_owned).collect();
            let group = self.group(group);
            misses.push(Miss { nearness, kind, group, weight: Reverse(weight), words, id });
        }
        misses
    }

    /// The vocabulary words `word` loosely matches, of those `among`, and how well: whatever its
    /// first letter, with one typo more than a search allows a word as long, or as a search
    /// matches it, of the whole vocabulary, if it is shorter than [`MIN_LOOSE_CHARS`].
    fn loosely_matching_words(
        &self,
        word: &str,
        among: impl Iterator<Item = u32>,
    ) -> Vec<(u32, Quality)> {
        let chars: Vec<char> = word.chars().collect();
        if chars.len() < MIN_LOOSE_CHARS || chars.len() > MAX_FUZZY_CHARS {
            return matching_words(self, word, true);
        }
        let max_typos = typos_allowed(chars.len()) + 1;
        let mut found = Vec::new();
        let mut candidate: Vec<char> = Vec::with_capacity(MAX_FUZZY_CHARS + max_typos as usize);
        for w in among {
            candidate.clear();
            let chars_of = self.word(w as usize).chars();
            candidate.extend(chars_of.take(MAX_FUZZY_CHARS + max_typos as usize));
            // Shorter by more than the typos allowed, it cannot be within them.
            if candidate.len() + usize::from(max_typos) < chars.len() {
                continue;
            }
            if let Some((typos, prefix)) = distance(&chars, &candidate, max_typos, true) {
                found.push((w, quality(typos, prefix)));
            }
        }
        found
    }
}

impl Union<'_> {
    /// As [`Index::near_misses`], over every index as one.
    pub fn near_misses(
        &self,
        query: &str,
        kinds: &[Kind],
        tag_type: Option<&str>,
        n: usize,
        keep: impl Fn(Kind, i64) -> bool,
    ) -> Vec<(Kind, i64)> {
        // Each index's nearest `n` distinct names hold the union's: a name among the union's
        // nearest `n` has fewer than `n` names nearer than it anywhere, so in its own index too.
        let mut misses: Vec<Miss> = self
            .0
            .iter()
            .flat_map(|index| index.ranked_misses(query, kinds, tag_type, n, &keep))
            .collect();
        misses.sort_unstable();
        // Each index offers its own fewest missed; together, the fewest of all.
        let fewest_missed = misses.first().map(|miss| miss.nearness.0);
        misses.retain(|miss| Some(miss.nearness.0) == fewest_missed);
        let mut seen = HashSet::new();
        misses.retain(|miss| seen.insert(miss.words.clone()));
        misses.truncate(n);
        misses.into_iter().map(|miss| (miss.kind, miss.id)).collect()
    }
}
