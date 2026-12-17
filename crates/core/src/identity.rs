//! Match keys: the core's fold of a title and its artists (`design/identity.md` §3).
//!
//! A match key chooses which tracks to compare. It never joins two tracks by itself, since no
//! fold of tags is one-to-one with a recording. The scanner, the duplicate report and takeover
//! all call [`match_keys`], so every one of them, and every device, folds alike.

use std::borrow::Cow;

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
/// The title and each artist are accent-folded and lowercased. From the title and from each
/// artist a `feat.` clause is dropped, so `A feat. B` counts as `A` (a name that opens with the
/// word is kept). A bare clause in an artist needs the dot (`feat.`, `ft.`) or `featuring`, so
/// "Little Feat & Bonnie Raitt" stays whole. From the title the named noise is dropped too (see
/// [`is_noise`]): a bracketed group `( … )` or `[ … ]`, or a ` - …` suffix, goes only when the whole of it is noise, so `(Live, Remastered 2011)` stays.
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

/// The canonical form of an identifier value, or `None` when the value is malformed for its
/// scheme, so a malformed tag makes no row (`design/identity.md` §3).
///
/// - `isrc`: uppercase, hyphens and spaces removed, then two letters, three letters or digits and
///   seven digits (12 ASCII characters).
/// - `musicbrainz.recording`: a UUID in the 8-4-4-4-12 hyphenated form, lowercase.
/// - Any other scheme: the value unchanged, surrounding whitespace included.
///
/// For the two known schemes surrounding whitespace is trimmed first, since tag values often
/// carry it. The value is borrowed when it is already canonical.
pub fn canonical_identifier<'a>(scheme: &str, value: &'a str) -> Option<Cow<'a, str>> {
    match scheme {
        "isrc" => canonical_isrc(value.trim()),
        "musicbrainz.recording" => canonical_uuid(value.trim()),
        _ => Some(Cow::Borrowed(value)),
    }
}

fn canonical_isrc(value: &str) -> Option<Cow<'_, str>> {
    let canonical = |ch: &u8| ch.is_ascii_uppercase() || ch.is_ascii_digit();
    let bytes = value.as_bytes();
    let already = bytes.len() == 12 && bytes.iter().all(canonical);
    let code: Cow<str> = if already {
        Cow::Borrowed(value)
    } else {
        Cow::Owned(
            value
                .chars()
                .filter(|ch| !matches!(ch, '-' | ' '))
                .collect::<String>()
                .to_ascii_uppercase(),
        )
    };
    let b = code.as_bytes();
    let valid = b.len() == 12
        && b[..2].iter().all(u8::is_ascii_uppercase)
        && b[2..5].iter().all(canonical)
        && b[5..].iter().all(u8::is_ascii_digit);
    valid.then_some(code)
}

fn canonical_uuid(value: &str) -> Option<Cow<'_, str>> {
    let b = value.as_bytes();
    let valid = b.len() == 36
        && b.iter().enumerate().all(|(i, ch)| match i {
            8 | 13 | 18 | 23 => *ch == b'-',
            _ => ch.is_ascii_hexdigit(),
        });
    if !valid {
        return None;
    }
    if b.iter().any(u8::is_ascii_uppercase) {
        Some(Cow::Owned(value.to_ascii_lowercase()))
    } else {
        Some(Cow::Borrowed(value))
    }
}

/// The folded artist: accents and case, a feat clause dropped (so "A feat. B" is "A", as the
/// title form gives), a leading article, then letters and digits only. Noise is not dropped.
fn artist_key(artist: &str) -> String {
    let folded = fold_accents(artist);
    compact(strip_article(&collapse_spaces(&drop_clauses(&folded, false, false))))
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
        kept.push(drop_clauses(segment, index > 0, true));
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

/// `segment` without its feat bracket groups (and, for a title, its noise groups) and without a
/// bare feat clause, which runs to the next bracket or the end. A `suffix` may open with the
/// clause. One pass: the brackets are paired once and the feat prefix is read in place.
fn drop_clauses(segment: &str, suffix: bool, drop_noise: bool) -> String {
    let chars: Vec<char> = segment.chars().collect();
    let ends = group_ends(&chars);
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if let Some(close) = ends[i] {
            let inner = &chars[i + 1..close];
            let noise = drop_noise && is_noise(&inner.iter().collect::<String>());
            if !(noise || is_feat(inner)) {
                out.extend(&chars[i..=close]);
            }
            i = close + 1;
        } else if !ch.is_whitespace()
            && ((i == 0 && suffix) || (i > 0 && chars[i - 1].is_whitespace()))
            && if drop_noise { is_feat(&chars[i..]) } else { is_dotted_feat(&chars[i..]) }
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

/// For each index of `chars`, the index of the bracket closing the group that opens there, if it
/// does. `(` pairs only with `)` and `[` only with `]`, each counted on its own, so the other
/// kind inside a group is ignored. One pass with a stack per kind.
fn group_ends(chars: &[char]) -> Vec<Option<usize>> {
    let mut ends = vec![None; chars.len()];
    let mut round: Vec<usize> = Vec::new();
    let mut square: Vec<usize> = Vec::new();
    for (i, &ch) in chars.iter().enumerate() {
        match ch {
            '(' => round.push(i),
            '[' => square.push(i),
            ')' => {
                if let Some(open) = round.pop() {
                    ends[open] = Some(i);
                }
            }
            ']' => {
                if let Some(open) = square.pop() {
                    ends[open] = Some(i);
                }
            }
            _ => {}
        }
    }
    ends
}

/// Whether `text` opens with a bare feat clause in an artist name: `feat.` or `ft.` (the dot is
/// required, as "Little Feat & X" is a name) or `featuring`, with something after it.
fn is_dotted_feat(text: &[char]) -> bool {
    [("featuring", false), ("feat", true), ("ft", true)].iter().any(|&(word, dot)| {
        let len = word.chars().count();
        text.len() > len
            && word.chars().zip(text).all(|(w, &c)| w == c)
            && (text[len] == '.' || (!dot && text[len].is_whitespace()))
            && text[len..].iter().any(|ch| *ch != '.' && !ch.is_whitespace())
    })
}

/// Whether `text` opens with a feat clause: `feat`, `ft` or `featuring` as a whole word (ended
/// by a dot or a space) with something after it. "Feather" and "Featherweight" are not.
fn is_feat(text: &[char]) -> bool {
    let start = text.iter().position(|ch| !ch.is_whitespace()).unwrap_or(text.len());
    let text = &text[start..];
    ["featuring", "feat", "ft"].iter().any(|word| {
        let len = word.chars().count();
        text.len() > len
            && word.chars().zip(text).all(|(w, &c)| w == c)
            && (text[len] == '.' || text[len].is_whitespace())
            && text[len..].iter().any(|ch| *ch != '.' && !ch.is_whitespace())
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
