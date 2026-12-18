//! The one decode pass against a signal with known loudness and peak, and against generated
//! music for its fingerprint.

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use jewelcase_core::waveform_level;
use jewelcase_ffmpeg::{Config, Ffmpeg};
use jewelcase_scanner::testing::{
    BareStore, encode, write_music_wav, write_sine_wav, write_spliced_music_wav,
};
use jewelcase_scanner::{ANALYZER_VERSION, AnalysisResult, Analyzer, FINGERPRINT_SECONDS, Stop};
use rusty_chromaprint::Configuration;

#[test]
fn sine_measures_as_expected() {
    let tmp = tempfile::tempdir().unwrap();
    let wav = tmp.path().join("sine.wav");
    // 1 kHz at half scale: -6.02 dBFS peak per channel. EBU R128 sums the
    // channels' mean-square power (-6.02 dB) and subtracts 0.691, so a
    // stereo half-scale sine lands near -6.7 LUFS before K-weighting's
    // small gain at 1 kHz.
    write_sine_wav(&wav, 1000.0, 0.5, 3.0);
    let flac = tmp.path().join("sine.flac");
    encode(&wav, &flac, &["-c:a", "flac"]);

    let ffmpeg = Ffmpeg::new(Config::default()).unwrap();
    let caps = ffmpeg.verify().expect("ffmpeg verify");
    assert!(caps.missing.is_empty(), "missing decoders: {:?}", caps.missing);

    let analyzer = Analyzer::new(ffmpeg, Arc::new(BareStore::default()));

    for path in [&wav, &flac] {
        let r = analyzer.analyze_file(path, &Stop::never()).expect("analyze");
        let lufs = r.integrated_lufs.expect("loudness");
        assert!((lufs - -6.7).abs() < 1.0, "{}: {lufs} LUFS", path.display());
        let peak = r.true_peak_dbtp.expect("peak");
        assert!((peak - -6.02).abs() < 0.3, "{}: {peak} dBTP", path.display());
        assert_eq!(r.waveform.len(), 512);
        // Every bin holds the sine's RMS, its peak / sqrt(2) or 3 dB below it, as a level in half
        // decibels.
        let level = waveform_level(0.5 / 2f64.sqrt());
        assert!(r.waveform.iter().all(|r| r.abs_diff(level) <= 1), "{:?}", r.waveform);
        assert_eq!(r.analyzer_version, ANALYZER_VERSION);
    }
}

/// An analyzer with no store behind it.
fn analyzer() -> Analyzer {
    Analyzer::new(Ffmpeg::new(Config::default()).unwrap(), Arc::new(BareStore::default()))
}

/// Analyzes `path`, which must succeed.
fn analyze(path: &Path) -> AnalysisResult {
    analyzer().analyze_file(path, &Stop::never()).expect("analyze")
}

/// How many values Chromaprint gives for `seconds` of audio: one every 1,365 samples at its
/// 11,025 Hz, about 8 a second, once its filters' delay of about 2.6 s has passed.
fn values_for(seconds: f32) -> f32 {
    let config = Configuration::default();
    let delay = config.delay() as f32 / config.sample_rate() as f32;
    (seconds - delay) / config.item_duration_in_seconds()
}

/// The share of bits that differ between the values `a` and `b` hold at the same places in
/// `range`: near 0 for the same audio, near a half for unrelated audio.
fn bit_errors(a: &[u32], b: &[u32], range: std::ops::Range<usize>) -> f32 {
    let differ: u32 =
        a[range.clone()].iter().zip(&b[range.clone()]).map(|(x, y)| (x ^ y).count_ones()).sum();
    differ as f32 / (32 * range.len()) as f32
}

/// Analysing 20 s of music gives a fingerprint of about 8 values a second.
#[test]
fn music_fingerprints_at_about_8_values_a_second() {
    let tmp = tempfile::tempdir().unwrap();
    let wav = tmp.path().join("music.wav");
    write_music_wav(&wav, 1, 20.0);
    let fingerprint = analyze(&wav).fingerprint;
    let expected = values_for(20.0);
    assert!((fingerprint.len() as f32 - expected).abs() <= 1.0, "{} values", fingerprint.len());
    assert!((7.0..=8.5).contains(&(fingerprint.len() as f32 / 20.0)), "{}", fingerprint.len());
}

/// A track longer than [`FINGERPRINT_SECONDS`] is fingerprinted over that span alone: its 125 s
/// give the values of 120 s, 40 fewer than all of it would. (The sink's own tests show they are
/// the very values of its first 120 s; analysing both files here would double a slow test.)
#[test]
fn a_long_track_is_fingerprinted_over_its_first_120_seconds() {
    let tmp = tempfile::tempdir().unwrap();
    let wav = tmp.path().join("long.wav");
    let span = FINGERPRINT_SECONDS as f32;
    write_music_wav(&wav, 1, span + 5.0);
    let r = analyze(&wav);
    assert!(
        (r.fingerprint.len() as f32 - values_for(span)).abs() <= 1.0,
        "{}",
        r.fingerprint.len()
    );
    assert!(r.waveform.iter().rev().take(4).all(|&level| level > 0), "the decode went on");
}

/// The same 16-bit audio as WAV and as FLAC decodes to the same samples, and so gives the same
/// fingerprint.
#[test]
fn lossless_encodes_fingerprint_alike() {
    let tmp = tempfile::tempdir().unwrap();
    let (wav, flac) = (tmp.path().join("music.wav"), tmp.path().join("music.flac"));
    write_music_wav(&wav, 1, 20.0);
    encode(&wav, &flac, &["-c:a", "flac"]);
    let fingerprint = analyze(&wav).fingerprint;
    assert!(!fingerprint.is_empty());
    assert_eq!(analyze(&flac).fingerprint, fingerprint);
}

/// Audio under 3 s has no fingerprint, and is otherwise analysed as any other: a measured result,
/// not a failure. The store's half, that such a result stores no fingerprint and is not analysed
/// again, is `short_audio_stores_no_fingerprint_and_is_not_retried` in the server's store tests.
#[test]
fn short_audio_has_no_fingerprint() {
    let tmp = tempfile::tempdir().unwrap();
    let wav = tmp.path().join("short.wav");
    write_music_wav(&wav, 1, 2.9);
    let r = analyze(&wav);
    assert!(r.fingerprint.is_empty(), "{} values", r.fingerprint.len());
    assert!(r.integrated_lufs.is_some() && r.audio_hash.is_some());
    assert_eq!(r.waveform.len(), 512);
    assert_eq!(r.analyzer_version, ANALYZER_VERSION);
}

/// The music fixtures do what fingerprint tests need of them: two seeds fingerprint as unrelated
/// audio, a lossy encode of one fingerprints as it does, and a file spliced from two seeds as the
/// first up to the splice and the second after it.
#[test]
fn music_of_two_seeds_fingerprints_apart_and_an_encode_alike() {
    let tmp = tempfile::tempdir().unwrap();
    let file = |name: &str| tmp.path().join(name);
    write_music_wav(&file("1.wav"), 1, 20.0);
    write_music_wav(&file("2.wav"), 2, 20.0);
    write_spliced_music_wav(&file("1-2.wav"), 1, 2, 10.0, 20.0);
    encode(&file("1.wav"), &file("1.mp3"), &["-c:a", "libmp3lame", "-b:a", "128k"]);
    let [one, two, spliced, mp3] =
        ["1.wav", "2.wav", "1-2.wav", "1.mp3"].map(|name| analyze(&file(name)).fingerprint);
    let all = 0..one.len().min(two.len()).min(mp3.len());
    assert!(bit_errors(&one, &two, all.clone()) > 0.4, "two seeds");
    assert!(bit_errors(&one, &mp3, all) < 0.05, "an MP3");
    // A value reads the 2.6 s of Chromaprint's delay before it, so those near the splice read
    // both sides.
    let splice = usize::try_from(values_for(10.0) as i64).unwrap();
    assert!(bit_errors(&one, &spliced, 0..splice - 8) < 0.01, "before the splice");
    let after = splice + 24..spliced.len();
    assert!(bit_errors(&two, &spliced, after.clone()) < 0.01, "after the splice");
    assert!(bit_errors(&one, &spliced, after) > 0.4, "the first after the splice");
}

/// Times the analysis of 4 minutes of music as FLAC, the best of five runs, and prints it. Run
/// with `cargo test --release -p jewelcase-scanner --test analysis analysis_bench -- --ignored
/// --nocapture`.
#[test]
#[ignore = "a benchmark, run on request"]
fn analysis_bench() {
    let tmp = tempfile::tempdir().unwrap();
    let (wav, flac) = (tmp.path().join("music.wav"), tmp.path().join("music.flac"));
    write_music_wav(&wav, 1, 240.0);
    encode(&wav, &flac, &["-c:a", "flac"]);
    let analyzer = analyzer();
    let mut best = Duration::MAX;
    for _ in 0..5 {
        let start = Instant::now();
        let r = analyzer.analyze_file(&flac, &Stop::never()).unwrap();
        best = best.min(start.elapsed());
        assert!(!r.fingerprint.is_empty());
    }
    println!("analysing 4 minutes of FLAC: {:.3} s, the best of 5", best.as_secs_f64());
}
