//! Match keys: the core's fold of a title and its artists (`design/identity.md` §3).
//!
//! A match key chooses which tracks to compare. It never joins two tracks by itself, since no
//! fold of tags is one-to-one with a recording. The scanner, the duplicate report and takeover
//! all call [`match_keys`], so every one of them, and every device, folds alike.

use unicode_normalization::char::is_combining_mark;

use crate::fold::{collapse_spaces, fold_accents, strip_article};

/// The version of the match-key recipe. A stored key made under an older version is recomputed.
pub const MATCH_KEY_VERSION: u32 = 1;

/// How far apart two durations may be, in milliseconds, for two tracks to be the same recording.
pub const DURATION_TOLERANCE_MS: u64 = 7_000;

/// The two keys of a track, each `None` when the title or the artists leave nothing to key on.
///
/// Both are the folded title, a space, and the folded artists. Folded parts hold no space, so
/// "ab" by "c" and "a" by "bc" stay apart. Compare only like with like: `full` with `full`,
/// `first_artist` with `first_artist` ([`MatchKeys::shares`]).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct MatchKeys {
    /// The title with the whole artist credit. The artists are folded, sorted and deduplicated,
    /// so their order in the tags does not matter.
    pub full: Option<String>,
    /// The title with only the first artist as the tags list them. It finds a track whose
    /// credit names a featured artist that another copy of the track leaves to the title.
    pub first_artist: Option<String>,
}

impl MatchKeys {
    /// Whether the two share a key: `full` equal on both sides, or `first_artist` equal on both.
    /// A key that is `None` shares nothing, not even with another `None`.
    pub fn shares(&self, other: &MatchKeys) -> bool {
        fn same(a: &Option<String>, b: &Option<String>) -> bool {
            matches!((a, b), (Some(a), Some(b)) if a == b)
        }
        same(&self.full, &other.full) || same(&self.first_artist, &other.first_artist)
    }
}

/// Fold a title and its artists, in credit order, into their match keys.
///
/// The title and each artist are accent-folded and lowercased. From the title a `feat.` clause
/// and the named noise are dropped (see [`is_noise`]): a bracketed group `( … )` or `[ … ]`, or
/// a ` - …` suffix, goes only when the whole of it is noise, so `(Live, Remastered 2011)` stays.
/// Every other bracket and suffix stays. A leading article goes from the title and from each
/// artist, then only letters and digits are kept (with the combining marks that follow them,
/// which spell Indic text). Nothing is transliterated. A title or artist that folds to nothing
/// gives no key: with an empty title both keys are `None`, and artists that fold to nothing are
/// left out, so with none left both keys are `None`.
pub fn match_keys(title: &str, artists: &[&str]) -> MatchKeys {
    let title = title_key(title);
    let mut artists: Vec<String> =
        artists.iter().map(|artist| artist_key(artist)).filter(|key| !key.is_empty()).collect();
    if title.is_empty() || artists.is_empty() {
        return MatchKeys::default();
    }
    let first_artist = format!("{title} {}", artists[0]);
    artists.sort();
    artists.dedup();
    MatchKeys {
        full: Some(format!("{title} {}", artists.join(" "))),
        first_artist: Some(first_artist),
    }
}

/// Whether two durations in milliseconds are within `tolerance_ms` of each other. True when
/// either is unknown: a missing duration never keeps two tracks apart. Duration is compared
/// here and never put in a key, which would split near-equal durations.
pub fn durations_agree(a: Option<u64>, b: Option<u64>, tolerance_ms: u64) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => a.abs_diff(b) <= tolerance_ms,
        _ => true,
    }
}

/// The folded artist: accents and case, a leading article, then letters and digits only.
fn artist_key(artist: &str) -> String {
    compact(strip_article(&collapse_spaces(&fold_accents(artist))))
}

/// The folded title: accents and case, then the feat clause and named noise dropped.
fn title_key(title: &str) -> String {
    let folded = fold_accents(title);
    let segments = split_suffixes(&folded);
    let mut kept: Vec<String> = Vec::new();
    for (index, segment) in segments.iter().enumerate() {
        // The first segment is the title itself; only a suffix after it can be wholly noise. A
        // suffix led by a feat clause loses only the clause, as a bare one does.
        if index > 0 && is_noise(segment) {
            continue;
        }
        kept.push(drop_clauses(segment, index > 0));
    }
    compact(strip_article(&collapse_spaces(&kept.join(" "))))
}

/// `text` keeping only letters and digits, and the combining marks right after a kept character.
/// `char::is_alphanumeric` is false for marks such as the Devanagari virama, which spell part of
/// a word; a mark after a dropped character (a stray one after punctuation) goes with it.
fn compact(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut after_kept = false;
    for ch in text.chars() {
        if ch.is_alphanumeric() || (after_kept && is_combining_mark(ch)) {
            out.push(ch);
            after_kept = true;
        } else {
            after_kept = false;
        }
    }
    out
}

const DASHES: [char; 3] = ['-', '–', '—'];

/// `title` cut at each top-level ` - ` (a dash with a space either side, outside any bracket).
fn split_suffixes(title: &str) -> Vec<String> {
    let chars: Vec<char> = title.chars().collect();
    let mut segments = Vec::new();
    let mut current = String::new();
    let mut depth = 0usize;
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '(' | '[' => depth += 1,
            ')' | ']' => depth = depth.saturating_sub(1),
            _ => {}
        }
        if depth == 0
            && chars[i].is_whitespace()
            && chars.get(i + 1).is_some_and(|ch| DASHES.contains(ch))
            && chars.get(i + 2).is_some_and(|ch| ch.is_whitespace())
        {
            segments.push(std::mem::take(&mut current));
            i += 3;
            continue;
        }
        current.push(chars[i]);
        i += 1;
    }
    segments.push(current);
    segments
}

/// `segment` without its noise or feat bracket groups and without a bare feat clause, which runs
/// to the next bracket or the end. A `suffix` may open with the clause.
fn drop_clauses(segment: &str, suffix: bool) -> String {
    let chars: Vec<char> = segment.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if let Some(close) = group_end(&chars, i) {
            let inner: String = chars[i + 1..close].iter().collect();
            if !(is_noise(&inner) || is_feat(&inner)) {
                out.extend(&chars[i..=close]);
            }
            i = close + 1;
        } else if ((i == 0 && suffix) || (i > 0 && chars[i - 1].is_whitespace()))
            && is_feat(&chars[i..].iter().collect::<String>())
        {
            while i < chars.len() && !matches!(chars[i], '(' | '[') {
                i += 1;
            }
        } else {
            out.push(ch);
            i += 1;
        }
    }
    out
}

/// The index of the bracket closing the group that opens at `open`, if one does.
fn group_end(chars: &[char], open: usize) -> Option<usize> {
    let close = match chars[open] {
        '(' => ')',
        '[' => ']',
        _ => return None,
    };
    let mut depth = 0usize;
    for (offset, &ch) in chars[open..].iter().enumerate() {
        if ch == chars[open] {
            depth += 1;
        } else if ch == close {
            depth -= 1;
            if depth == 0 {
                return Some(open + offset);
            }
        }
    }
    None
}

/// Whether `text` opens with a feat clause: `feat`, `ft` or `featuring` as a whole word (ended
/// by a dot or a space) with something after it. "Feather" and "Featherweight" are not.
fn is_feat(text: &str) -> bool {
    let text = text.trim_start();
    ["featuring", "feat", "ft"].iter().any(|word| {
        text.strip_prefix(word).is_some_and(|rest| {
            rest.starts_with(|ch: char| ch == '.' || ch.is_whitespace())
                && !rest.trim_start_matches(|ch: char| ch == '.' || ch.is_whitespace()).is_empty()
        })
    })
}

/// Whether the whole of `text` is named noise, which a title may carry and a recording does
/// not: `remaster…` (a year, "digitally" and "version" may go with it), `album version`,
/// `explicit` (or `explicit version`), `bonus track`, and `deluxe…` (`deluxe edition`,
/// `deluxe version`). Anything else beside these words, as in "live, remastered", is not noise.
fn is_noise(text: &str) -> bool {
    let words: Vec<&str> =
        text.split(|ch: char| !ch.is_alphanumeric()).filter(|w| !w.is_empty()).collect();
    let is_year = |word: &str| word.len() == 4 && word.bytes().all(|b| b.is_ascii_digit());
    match words.as_slice() {
        [] => false,
        ["album", "version"] | ["explicit"] | ["explicit", "version"] | ["bonus", "track"] => true,
        ["deluxe", rest @ ..] => rest.iter().all(|w| matches!(*w, "edition" | "version")),
        words => {
            words.iter().any(|w| w.starts_with("remaster"))
                && words.iter().all(|w| {
                    w.starts_with("remaster")
                        || is_year(w)
                        || matches!(*w, "digital" | "digitally" | "version")
                })
        }
    }
}

#[cfg(test)]
mod tests;
