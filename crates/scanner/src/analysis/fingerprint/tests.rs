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

mod same_recording {
    use std::path::Path;

    use super::*;
    use crate::testing::{analyze, encode, write_music_wav, write_spliced_music_wav};

    const VERSION: u32 = 7;
    const DURATION_MS: u64 = 20_000;

    fn on_record(fingerprint: &[u32], version: u32, duration_ms: u64) -> Fingerprinted<'_> {
        Fingerprinted { fingerprint, analyzer_version: version, duration_ms }
    }

    fn same(a: &[u32], b: &[u32]) -> bool {
        same_recording(&on_record(a, VERSION, DURATION_MS), &on_record(b, VERSION, DURATION_MS))
    }

    /// The fingerprint of a 20 s file of `seed`'s music, as WAV, MP3 and Opus.
    fn encodes(dir: &Path, seed: u64) -> [Vec<u32>; 3] {
        let wav = dir.join(format!("{seed}.wav"));
        write_music_wav(&wav, seed, 20.0);
        let mp3 = dir.join(format!("{seed}.mp3"));
        encode(&wav, &mp3, &["-c:a", "libmp3lame", "-b:a", "128k"]);
        let opus = dir.join(format!("{seed}.opus"));
        encode(&wav, &opus, &["-c:a", "libopus", "-b:a", "96k"]);
        [wav, mp3, opus].map(|path| analyze(&path).fingerprint)
    }

    /// The pair's coverage, and that it is under the bar: the rule's rejection is the coverage's.
    fn assert_rejected_on_coverage(a: &[u32], b: &[u32]) -> f64 {
        assert!(
            same(a, a) && same(b, b),
            "each matches itself, so the pair's rejection is its own"
        );
        let covered = coverage(a, b);
        assert!(covered < MATCH_COVERAGE_MIN, "{covered}");
        assert!(!same(a, b));
        covered
    }

    #[test]
    fn encodes_of_one_recording_match() {
        let tmp = tempfile::tempdir().unwrap();
        let prints = encodes(tmp.path(), 1);
        for (i, a) in prints.iter().enumerate() {
            for b in &prints[i..] {
                assert!(same(a, b), "coverage {}", coverage(a, b));
            }
        }
    }

    #[test]
    fn different_recordings_do_not_match() {
        let tmp = tempfile::tempdir().unwrap();
        let [one, ..] = encodes(tmp.path(), 1);
        let [two, ..] = encodes(tmp.path(), 2);
        assert_rejected_on_coverage(&one, &two);
    }

    #[test]
    fn a_shared_intro_is_not_enough() {
        let tmp = tempfile::tempdir().unwrap();
        let spliced = tmp.path().join("spliced.wav");
        write_spliced_music_wav(&spliced, 1, 2, 10.0, 20.0);
        let [one, ..] = encodes(tmp.path(), 1);
        let spliced = analyze(&spliced).fingerprint;
        let covered = assert_rejected_on_coverage(&one, &spliced);
        assert!(covered > 0.3, "the intro does match, or this proves nothing: {covered}");
    }

    #[test]
    fn silence_matches_nothing() {
        let rate = 11_025;
        let silence = fingerprint(rate, &[&vec![0.0; rate as usize * 20]]);
        let quiet: Vec<f32> = (0..rate as usize * 20)
            .map(|i| {
                ((i as u32).wrapping_mul(2_654_435_761) >> 16) as f32 / 65_536.0 * 0.001 - 0.0005
            })
            .collect();
        let quiet = fingerprint(rate, &[&quiet]);
        assert!(silence.len() >= FINGERPRINT_MIN_VALUES && quiet.len() >= FINGERPRINT_MIN_VALUES);
        assert!(is_flat(&silence), "silence is flat");
        // Without the flat guard the pair would pass the match: that is what the guard is for.
        assert!(coverage(&silence, &silence) >= MATCH_COVERAGE_MIN);
        assert!(!same(&silence, &silence));
        assert!(!same(&silence, &quiet));
        assert!(is_flat(&quiet), "quiet noise is flat too");
        // Music is not flat.
        let tmp = tempfile::tempdir().unwrap();
        let [music, ..] = encodes(tmp.path(), 1);
        assert!(!is_flat(&music));
    }

    #[test]
    fn versions_do_not_mix() {
        let tmp = tempfile::tempdir().unwrap();
        let [one, ..] = encodes(tmp.path(), 1);
        assert!(same(&one, &one));
        let a = on_record(&one, VERSION, DURATION_MS);
        assert!(!same_recording(&a, &on_record(&one, VERSION + 1, DURATION_MS)));
    }

    #[test]
    fn durations_must_agree() {
        let tmp = tempfile::tempdir().unwrap();
        let [one, ..] = encodes(tmp.path(), 1);
        let at = |ms| {
            same_recording(&on_record(&one, VERSION, DURATION_MS), &on_record(&one, VERSION, ms))
        };
        assert!(at(DURATION_MS));
        assert!(at(DURATION_MS + DURATION_TOLERANCE_MS));
        assert!(at(DURATION_MS - DURATION_TOLERANCE_MS));
        assert!(!at(DURATION_MS + 8_000));
        assert!(!at(DURATION_MS - 8_000));
    }

    #[test]
    fn short_fingerprints_match_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let [one, ..] = encodes(tmp.path(), 1);
        assert!(one.len() > FINGERPRINT_MIN_VALUES);
        let enough = &one[..FINGERPRINT_MIN_VALUES];
        assert!(same(enough, enough), "exactly 60 values are allowed");
        let short = &one[..FINGERPRINT_MIN_VALUES - 1];
        assert!(!same(short, short));
        assert!(!same(short, &one) && !same(&one, short));
        assert!(!same(&[], &[]));
    }

    /// Checking each fingerprint once and then comparing gives what the whole rule gives, for
    /// matching, different, flat and short fingerprints alike.
    #[test]
    fn checking_once_then_comparing_is_the_whole_rule() {
        let tmp = tempfile::tempdir().unwrap();
        let [one, mp3, ..] = encodes(tmp.path(), 1);
        let [two, ..] = encodes(tmp.path(), 2);
        let silence = fingerprint(11_025, &[&vec![0.0; 11_025 * 20]]);
        let short = one[..FINGERPRINT_MIN_VALUES - 1].to_vec();
        let prints = [&one, &mp3, &two, &silence, &short];
        assert_eq!(
            prints.map(|print| comparable_fingerprint(print)),
            [true, true, true, false, false]
        );
        for a in prints {
            for b in prints {
                let (a, b) =
                    (on_record(a, VERSION, DURATION_MS), on_record(b, VERSION, DURATION_MS));
                let once = comparable_fingerprint(a.fingerprint)
                    && comparable_fingerprint(b.fingerprint)
                    && same_recording_of_comparable(&a, &b);
                assert_eq!(once, same_recording(&a, &b));
            }
        }
        assert!(same_recording_of_comparable(
            &on_record(&one, VERSION, DURATION_MS),
            &on_record(&mp3, VERSION, DURATION_MS)
        ));
    }
}
