//! A Chromaprint fingerprint of the start of the mono downmix (`design/identity.md` §2).
//!
//! The third sink on the analysis block stream: the downmix the waveform reads, clamped and
//! converted to 16-bit samples, fed to `rusty-chromaprint` with its default configuration at the
//! file's native rate. It takes the first [`FINGERPRINT_SECONDS`] and ignores every block after
//! them, so the fingerprint costs a long track no more than a two-minute one.
//!
//! Deterministic: the same samples in the same order always give the same fingerprint.

use rusty_chromaprint::{Configuration, Fingerprinter};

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

#[cfg(test)]
mod tests {
    use super::*;

    /// `seconds` of a mono signal at `rate` whose pitch moves every quarter second, so Chromaprint
    /// has something to tell apart.
    fn signal(rate: u32, seconds: u32) -> Vec<f32> {
        (0..rate * seconds)
            .map(|i| {
                let t = i as f32 / rate as f32;
                let hz = 220.0 * (1.0 + ((i / (rate / 4)) % 7) as f32 / 7.0);
                0.5 * (2.0 * std::f32::consts::PI * hz * t).sin()
            })
            .collect()
    }

    fn fingerprint(rate: u32, blocks: &[&[f32]]) -> Vec<u32> {
        let mut builder = FingerprintBuilder::new(rate);
        for block in blocks {
            builder.push_mono(block);
        }
        builder.finish()
    }

    #[test]
    fn a_16_bit_sample_comes_back_exactly_and_the_rest_is_clamped() {
        for value in [i16::MIN, -1, 0, 1, 12_345, i16::MAX] {
            assert_eq!(to_i16(f32::from(value) / 32_768.0), value);
        }
        assert_eq!(to_i16(1.5), i16::MAX);
        assert_eq!(to_i16(-1.5), i16::MIN);
        assert_eq!(to_i16(f32::NAN), 0);
    }

    #[test]
    fn blocks_beyond_the_span_change_nothing() {
        let rate = 11_025;
        let audio = signal(rate, FINGERPRINT_SECONDS + 5);
        let span = (rate * FINGERPRINT_SECONDS) as usize;
        let capped = fingerprint(rate, &[&audio[..span]]);
        // Split unevenly around the end of the span, as decoded blocks fall.
        assert_eq!(fingerprint(rate, &[&audio[..span - 100], &audio[span - 100..]]), capped);
        assert_eq!(fingerprint(rate, &[&audio[..span + 1000], &audio[span + 1000..]]), capped);
        assert!(capped.len() > 900, "{}", capped.len());
    }

    #[test]
    fn audio_under_three_seconds_has_none() {
        let rate = 44_100;
        let audio = signal(rate, 4);
        let just_under = (rate * MIN_FINGERPRINT_SECONDS) as usize - 1;
        assert!(fingerprint(rate, &[&audio[..just_under]]).is_empty());
        assert!(fingerprint(rate, &[]).is_empty());
        assert!(!fingerprint(rate, &[&audio[..just_under + 1]]).is_empty());
    }

    #[test]
    fn a_rate_chromaprint_refuses_gives_none() {
        assert!(fingerprint(1_000, &[&signal(1_000, 10)]).is_empty());
    }
}
