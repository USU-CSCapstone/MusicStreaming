//! A Chromaprint fingerprint of the start of the mono downmix (`design/identity.md` §2).
//!
//! The third sink on the analysis block stream: the downmix the waveform reads, clamped and
//! converted to 16-bit samples, fed to `rusty-chromaprint` with its default configuration at the
//! file's native rate. It takes the first [`FINGERPRINT_SECONDS`] and ignores every block after
//! them, so the fingerprint costs a long track no more than a two-minute one.
//!
//! Deterministic: the same samples in the same order always give the same fingerprint.

use jewelcase_core::{DURATION_TOLERANCE_MS, durations_agree};
use rusty_chromaprint::{Configuration, Fingerprinter, match_fingerprints};

/// How much of the start of a track the fingerprint covers.
pub const FINGERPRINT_SECONDS: u32 = 120;

/// Audio shorter than this has no fingerprint. Chromaprint's filters delay it by 2.6 s and give
/// their first value at about 2.7 s, so shorter audio would give three at most, too few to
/// compare; a fixed bound makes that a rule rather than an accident of its filters.
pub const MIN_FINGERPRINT_SECONDS: u32 = 3;

/// Feeds the first [`FINGERPRINT_SECONDS`] of a stream of mono samples to Chromaprint.
pub struct FingerprintBuilder {
    /// `None` when Chromaprint refused the sample rate (1 kHz or less), which leaves the
    /// fingerprint empty.
    printer: Option<Fingerprinter>,
    /// The frames to take before the span is covered, of the file's native rate.
    remaining: u64,
    /// The frames that are too few for a fingerprint, of the file's native rate.
    too_few: u64,
    /// The frames taken so far.
    taken: u64,
    /// The block in hand, as Chromaprint takes it, kept to reuse its allocation.
    samples: Vec<i16>,
}

impl FingerprintBuilder {
    /// A builder for a mono stream at `sample_rate`, the file's native rate.
    pub fn new(sample_rate: u32) -> FingerprintBuilder {
        let mut printer = Fingerprinter::new(&Configuration::default());
        let printer = printer.start(sample_rate, 1).is_ok().then_some(printer);
        let rate = u64::from(sample_rate);
        FingerprintBuilder {
            printer,
            remaining: rate * u64::from(FINGERPRINT_SECONDS),
            too_few: rate * u64::from(MIN_FINGERPRINT_SECONDS),
            taken: 0,
            samples: Vec::new(),
        }
    }

    /// Adds the next samples of the downmix, in order, up to the span; the rest are ignored
    /// without being converted.
    pub fn push_mono(&mut self, mono: &[f32]) {
        let Some(printer) = self.printer.as_mut() else {
            return;
        };
        let take = usize::try_from(self.remaining).map_or(mono.len(), |left| left.min(mono.len()));
        if take == 0 {
            return;
        }
        self.samples.clear();
        self.samples.extend(mono[..take].iter().map(|&sample| to_i16(sample)));
        printer.consume(&self.samples);
        self.remaining -= take as u64;
        self.taken += take as u64;
    }

    /// The fingerprint, about 8 values a second of the span; empty for audio under
    /// [`MIN_FINGERPRINT_SECONDS`] or a rate Chromaprint refused.
    pub fn finish(self) -> Vec<u32> {
        let Some(mut printer) = self.printer else {
            return Vec::new();
        };
        if self.taken < self.too_few {
            return Vec::new();
        }
        printer.finish();
        printer.fingerprint().to_vec()
    }
}

/// A sample of the downmix as a 16-bit one: full scale is 32,768, so a 16-bit source comes back
/// exactly, and anything beyond full scale is clamped.
fn to_i16(sample: f32) -> i16 {
    // A NaN casts to 0.
    (sample * 32_768.0).clamp(f32::from(i16::MIN), f32::from(i16::MAX)) as i16
}

/// The score under which a matched segment counts as the same audio, of the 32 bits a value
/// holds that may differ.
pub const MATCH_SCORE_MAX: f64 = 4.0;

/// The share of the shorter fingerprint that segments under [`MATCH_SCORE_MAX`] must cover.
pub const MATCH_COVERAGE_MIN: f64 = 0.8;

/// Fewer values than this (about 10 s) are too little to tell one recording from another.
pub const FINGERPRINT_MIN_VALUES: usize = 60;

/// A track's fingerprint with what the comparison needs to know of it.
#[derive(Debug, Clone, Copy)]
pub struct Fingerprinted<'a> {
    pub fingerprint: &'a [u32],
    /// The analyzer version that made the fingerprint.
    pub analyzer_version: u32,
    pub duration_ms: u64,
}

/// Whether two analysed tracks are the same recording (`design/identity.md` §2): one analyzer
/// version, enough values and not flat, durations within [`DURATION_TOLERANCE_MS`], and segments
/// under [`MATCH_SCORE_MAX`] covering [`MATCH_COVERAGE_MIN`] of the shorter fingerprint. The
/// cheap conditions come first. Never panics: a match Chromaprint refuses is no match.
pub fn same_recording(a: &Fingerprinted, b: &Fingerprinted) -> bool {
    a.analyzer_version == b.analyzer_version
        && comparable_fingerprint(a.fingerprint)
        && comparable_fingerprint(b.fingerprint)
        && same_recording_of_comparable(a, b)
}

/// Whether a fingerprint can match anything: at least [`FINGERPRINT_MIN_VALUES`] values, and not
/// flat. [`same_recording`] asks it of both sides on every call; a caller comparing one
/// fingerprint with many asks it once, then compares with [`same_recording_of_comparable`].
pub fn comparable_fingerprint(fingerprint: &[u32]) -> bool {
    fingerprint.len() >= FINGERPRINT_MIN_VALUES && !is_flat(fingerprint)
}

/// [`same_recording`] for two fingerprints that have each passed [`comparable_fingerprint`]: the
/// rest of the rule, without that check, which sorts a copy of each. Given a fingerprint that
/// fails it, the answer means nothing.
pub fn same_recording_of_comparable(a: &Fingerprinted, b: &Fingerprinted) -> bool {
    a.analyzer_version == b.analyzer_version
        && durations_agree(Some(a.duration_ms), Some(b.duration_ms), DURATION_TOLERANCE_MS)
        && coverage(a.fingerprint, b.fingerprint) >= MATCH_COVERAGE_MIN
}

/// Whether fewer than half the values are distinct, which is what silence and near-silence give.
fn is_flat(fingerprint: &[u32]) -> bool {
    let mut values = fingerprint.to_vec();
    values.sort_unstable();
    values.dedup();
    values.len() * 2 < fingerprint.len()
}

/// The share of the shorter fingerprint that segments under [`MATCH_SCORE_MAX`] cover, 0 when
/// Chromaprint refuses the pair.
fn coverage(a: &[u32], b: &[u32]) -> f64 {
    let Ok(segments) = match_fingerprints(a, b, &Configuration::default()) else {
        return 0.0;
    };
    let a_shorter = a.len() <= b.len();
    let shorter = if a_shorter { a.len() } else { b.len() };
    if shorter == 0 {
        return 0.0;
    }
    // The segments' ranges in the shorter fingerprint, in items. Segments are not promised to be
    // disjoint, so their union is counted, never their sum, which could pass 1.
    let mut ranges: Vec<(usize, usize)> = segments
        .iter()
        .filter(|segment| segment.score < MATCH_SCORE_MAX)
        .map(|segment| {
            let start = if a_shorter { segment.offset1 } else { segment.offset2 };
            (start.min(shorter), start.saturating_add(segment.items_count).min(shorter))
        })
        .collect();
    ranges.sort_unstable();
    let (mut covered, mut reached) = (0, 0);
    for (start, end) in ranges {
        let start = start.max(reached);
        if end > start {
            covered += end - start;
            reached = end;
        }
    }
    covered as f64 / shorter as f64
}

#[cfg(test)]
mod tests;
