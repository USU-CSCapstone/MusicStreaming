use std::fs;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use super::*;
use crate::testing::{encode, noise, retag, strip_tags, write_sine_wav};

/// How long the encoded fixtures play: long enough that every format's region is longer than the
/// sample, so the sample is taken from the middle.
const SECONDS: f32 = 5.0;

/// Each format keyed so far, as a fixture name and the ffmpeg arguments that encode it. AAC is
/// there twice: as ffmpeg writes it, with `moov` after `mdat`, and with `moov` first, where a
/// retag that grows `moov` moves `mdat`.
const FORMATS: [(&str, &[&str]); 6] = [
    ("flac.flac", &["-c:a", "flac"]),
    ("alac.m4a", &["-c:a", "alac"]),
    ("aac.m4a", &["-c:a", "aac", "-b:a", "256k"]),
    ("aac-moov-first.m4a", &["-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart"]),
    ("wav.wav", &["-c:a", "pcm_s16le"]),
    ("aiff.aiff", &["-c:a", "pcm_s16be"]),
];

/// A sine at `hz` encoded into `dir` as `name` with ffmpeg's `args`.
fn encoded(dir: &Path, name: &str, args: &[&str], hz: f32) -> PathBuf {
    let wav = dir.join(format!("{hz}.source.wav"));
    if !wav.exists() {
        write_sine_wav(&wav, hz, 0.3, SECONDS);
    }
    let out = dir.join(format!("{hz}-{name}"));
    encode(&wav, &out, args);
    out
}

/// The key of the file at `path`, which must have one.
fn key(path: &Path) -> AudioKey {
    let key = audio_key(path).unwrap_or_else(|e| panic!("reading {}: {e}", path.display()));
    key.unwrap_or_else(|| panic!("no key for {}", path.display()))
}

/// What the key of the file at `path` is taken over.
fn basis(path: &Path) -> Basis {
    locate(&mut Source::open(path).unwrap()).unwrap()
}

/// The key over `body` by `recipe`, worked out here from the recipe as the design states it.
fn expected(recipe: &[u8], len: usize, body: &[u8]) -> AudioKey {
    let mut hasher = Sha256::new();
    hasher.update(recipe);
    hasher.update(u64::try_from(len).unwrap().to_le_bytes());
    hasher.update(body);
    AudioKey::from_bytes(hasher.finalize()[..16].try_into().unwrap())
}

/// The sampled key of a region holding `audio`.
fn sampled(audio: &[u8]) -> AudioKey {
    let skip = audio.len().saturating_sub(64 * 1024) / 2;
    let sample = &audio[skip..audio.len().min(skip + 64 * 1024)];
    expected(SAMPLED_RECIPE, audio.len(), sample)
}

/// A retag, named for messages.
type Retag<'a> = (&'a str, &'a dyn Fn(&Path));

/// Retags the file at `path` four ways in turn, a short title, a longer one, a cover of several
/// hundred KB and a full strip, checking that each changed the file and none its key.
fn assert_retags_keep_the_key(path: &Path) {
    let want = key(path);
    let cover = noise(300 * 1024);
    let long_title = "A much longer title than the one before ".repeat(20);
    let steps: [Retag; 4] = [
        ("a short title", &|p| retag(p, "A", None)),
        ("a longer title", &|p| retag(p, &long_title, None)),
        ("an embedded cover", &|p| retag(p, "A", Some(&cover))),
        ("a full strip", &strip_tags),
    ];
    let mut before = fs::read(path).unwrap();
    for (what, step) in steps {
        step(path);
        let after = fs::read(path).unwrap();
        assert!(after != before, "{what} left {} as it was", path.display());
        assert_eq!(key(path), want, "{what} changed the key of {}", path.display());
        before = after;
    }
}

#[test]
fn a_retag_keeps_the_key() {
    let tmp = tempfile::tempdir().unwrap();
    for (name, args) in FORMATS {
        let path = encoded(tmp.path(), name, args, 440.0);
        assert_retags_keep_the_key(&path);
    }
}

#[test]
fn different_audio_differs() {
    let tmp = tempfile::tempdir().unwrap();
    for (name, args) in FORMATS {
        let a = encoded(tmp.path(), name, args, 440.0);
        let b = encoded(tmp.path(), name, args, 660.0);
        assert_ne!(key(&a), key(&b), "{name}");
    }
}

#[test]
fn a_flac_with_md5_reads_no_audio() {
    let tmp = tempfile::tempdir().unwrap();
    let path = encoded(tmp.path(), "flac.flac", &["-c:a", "flac"], 440.0);
    let bytes = fs::read(&path).unwrap();
    let Basis::FlacMd5 { md5, len } = basis(&path) else { panic!("ffmpeg's FLAC is sampled") };
    assert_eq!(md5, bytes[26..42], "STREAMINFO's MD5");
    assert_eq!(key(&path), expected(FLAC_MD5_RECIPE, usize::try_from(len).unwrap(), &md5));
}

#[test]
fn a_flac_without_md5_is_sampled() {
    let tmp = tempfile::tempdir().unwrap();
    let path = encoded(tmp.path(), "flac.flac", &["-c:a", "flac"], 440.0);
    let with_md5 = key(&path);
    assert!(matches!(basis(&path), Basis::FlacMd5 { .. }), "ffmpeg writes the MD5");

    // ffmpeg writes STREAMINFO first, straight after `fLaC`: its MD5 is at 8 + 18.
    let mut bytes = fs::read(&path).unwrap();
    assert_eq!(&bytes[..4], b"fLaC");
    assert_ne!(bytes[26..42], [0; 16]);
    bytes[26..42].fill(0);
    fs::write(&path, &bytes).unwrap();

    assert!(matches!(basis(&path), Basis::Sampled(_)), "a zero MD5 is sampled");
    assert_ne!(key(&path), with_md5);
    assert_retags_keep_the_key(&path);
    assert!(matches!(basis(&path), Basis::Sampled(_)), "a retag kept the MD5 zero");
}

#[test]
fn a_truncated_flac_has_another_key() {
    let tmp = tempfile::tempdir().unwrap();
    let path = encoded(tmp.path(), "flac.flac", &["-c:a", "flac"], 440.0);
    let bytes = fs::read(&path).unwrap();
    let cut = tmp.path().join("cut.flac");
    fs::write(&cut, &bytes[..bytes.len() - bytes.len() / 4]).unwrap();

    let (Basis::FlacMd5 { md5: whole_md5, len: whole_len }, Basis::FlacMd5 { md5, len }) =
        (basis(&path), basis(&cut))
    else {
        panic!("both keep their MD5")
    };
    assert_eq!(md5, whole_md5, "the cut kept the header");
    assert!(len < whole_len);
    assert_ne!(key(&cut), key(&path));
}

#[test]
fn a_short_region_is_hashed_whole() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("short.wav");
    let mut audio = noise(1000);
    fs::write(&path, wav(&[(b"data", &audio)])).unwrap();
    assert_eq!(key(&path), expected(SAMPLED_RECIPE, audio.len(), &audio));

    // Every byte counts, the first as much as the middle.
    audio[0] ^= 1;
    fs::write(&path, wav(&[(b"data", &audio)])).unwrap();
    assert_eq!(key(&path), expected(SAMPLED_RECIPE, audio.len(), &audio));
}

#[test]
fn a_long_region_is_sampled_from_its_middle() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("long.wav");
    let mut audio = noise(3 * 64 * 1024);
    fs::write(&path, wav(&[(b"data", &audio)])).unwrap();
    let want = expected(SAMPLED_RECIPE, audio.len(), &audio[64 * 1024..2 * 64 * 1024]);
    assert_eq!(key(&path), want);

    // A byte outside the middle is not read; one inside it is.
    audio[10] ^= 1;
    fs::write(&path, wav(&[(b"data", &audio)])).unwrap();
    assert_eq!(key(&path), want);
    audio[100_000] ^= 1;
    fs::write(&path, wav(&[(b"data", &audio)])).unwrap();
    assert_ne!(key(&path), want);
}

#[test]
fn each_locator_finds_its_region() {
    let tmp = tempfile::tempdir().unwrap();
    let audio = noise(1001);
    let md5: [u8; 16] = std::array::from_fn(|i| u8::try_from(i).unwrap() + 1);
    let ssnd = [&[0, 0, 0, 4, 0, 0, 0, 0][..], b"skip", &audio].concat();
    let comm = [0u8; 18];
    let ftyp = atom(b"ftyp", b"M4A \0\0\0\0M4A isom");
    let moov = atom(b"moov", &[0; 40]);
    let large_mdat =
        [&1u32.to_be_bytes()[..], b"mdat", &(16 + 1001u64).to_be_bytes(), &audio].concat();
    let open_mdat = [&0u32.to_be_bytes()[..], b"mdat", &audio].concat();

    let cases: Vec<(&str, Vec<u8>, AudioKey)> = vec![
        (
            "WAV, an odd chunk before data",
            wav(&[(b"LIST", b"odd"), (b"data", &audio)]),
            sampled(&audio),
        ),
        (
            "WAV, an odd chunk after data",
            wav(&[(b"data", &audio), (b"id3 ", b"tag")]),
            sampled(&audio),
        ),
        (
            "AIFF, SSND with an offset",
            aiff(b"AIFF", &[(b"COMM", &comm), (b"SSND", &ssnd)]),
            sampled(&audio),
        ),
        (
            "AIFF-C",
            aiff(b"AIFC", &[(b"FVER", b"abcd"), (b"SSND", &ssnd), (b"ID3 ", b"tag")]),
            sampled(&audio),
        ),
        (
            "MP4, mdat before moov",
            [ftyp.clone(), atom(b"mdat", &audio), moov.clone()].concat(),
            sampled(&audio),
        ),
        (
            "MP4, moov before mdat",
            [ftyp.clone(), moov.clone(), atom(b"free", &[0; 8]), atom(b"mdat", &audio)].concat(),
            sampled(&audio),
        ),
        ("MP4, a 64-bit mdat", [ftyp.clone(), large_mdat, moov.clone()].concat(), sampled(&audio)),
        (
            "MP4, an mdat to the end of the file",
            [ftyp.clone(), moov.clone(), open_mdat].concat(),
            sampled(&audio),
        ),
        (
            "MP4, a tail too short for an atom",
            [ftyp.clone(), atom(b"mdat", &audio), moov.clone(), b"TAG".to_vec()].concat(),
            sampled(&audio),
        ),
        (
            "MP4, a tail that is no atom",
            [
                ftyp.clone(),
                atom(b"mdat", &audio),
                moov.clone(),
                [&b"TAG"[..], &[0xFF; 125]].concat(),
            ]
            .concat(),
            sampled(&audio),
        ),
        ("FLAC with an MD5", flac(&md5, &audio), expected(FLAC_MD5_RECIPE, audio.len(), &md5)),
        ("FLAC without an MD5", flac(&[0; 16], &audio), sampled(&audio)),
        (
            "FLAC after an ID3v2 tag",
            [id3v2(20), flac(&md5, &audio)].concat(),
            expected(FLAC_MD5_RECIPE, audio.len(), &md5),
        ),
    ];
    for (name, bytes, want) in cases {
        let path = tmp.path().join("case");
        fs::write(&path, bytes).unwrap();
        assert_eq!(audio_key(&path).unwrap(), Some(want), "{name}");
    }
}

#[test]
fn a_fragmented_mp4_has_no_key() {
    let tmp = tempfile::tempdir().unwrap();
    let ftyp = atom(b"ftyp", b"iso6\0\0\0\0iso6dash");
    let moov = atom(b"moov", &[0; 40]);
    let moof = atom(b"moof", &[0; 24]);
    let sidx = atom(b"sidx", &[0; 32]);
    let mdat = atom(b"mdat", &noise(1001));
    let cases: [(&str, Vec<u8>); 5] = [
        ("a moof", [ftyp.clone(), moov.clone(), moof.clone(), mdat.clone()].concat()),
        ("a sidx", [ftyp.clone(), moov.clone(), sidx, mdat.clone()].concat()),
        ("a second mdat", [ftyp.clone(), mdat.clone(), mdat.clone(), moov.clone()].concat()),
        ("a moof after the mdat", [ftyp.clone(), mdat.clone(), moof, moov.clone()].concat()),
        ("an empty mdat, then another", [ftyp, atom(b"mdat", &[]), mdat, moov].concat()),
    ];
    for (name, bytes) in cases {
        let path = tmp.path().join("case");
        fs::write(&path, bytes).unwrap();
        assert_eq!(audio_key(&path).unwrap(), None, "{name}");
    }

    // Two tracks that share an intro share their first fragment, so keying by it would join them.
    let args = [
        "-c:a",
        "aac",
        "-b:a",
        "256k",
        "-movflags",
        "+dash+frag_keyframe+empty_moov+default_base_moof",
        "-frag_duration",
        "2000000",
    ];
    for hz in [440.0, 660.0] {
        let wav = tmp.path().join(format!("{hz}.wav"));
        write_intro_then_sine(&wav, hz);
        let path = tmp.path().join(format!("{hz}.m4a"));
        encode(&wav, &path, &args);
        let bytes = fs::read(&path).unwrap();
        assert!(bytes.windows(4).any(|w| w == b"moof"), "ffmpeg fragmented {hz}.m4a");
        assert_eq!(audio_key(&path).unwrap(), None, "{hz}.m4a");
    }
}

/// A stereo 16-bit WAV of 3 s of silence and then 3 s of a sine at `hz`.
fn write_intro_then_sine(path: &Path, hz: f32) {
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: 44_100,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut w = hound::WavWriter::create(path, spec).unwrap();
    for i in 0..6 * 44_100u32 {
        let t = f64::from(i) / 44_100.0;
        let sine = 0.3 * (2.0 * std::f64::consts::PI * f64::from(hz) * t).sin();
        let v = if t < 3.0 { 0 } else { (sine * f64::from(i16::MAX)) as i16 };
        w.write_sample(v).unwrap();
        w.write_sample(v).unwrap();
    }
    w.finalize().unwrap();
}

/// A RIFF/WAVE file holding `chunks`, each padded to an even length.
fn wav(chunks: &[(&[u8; 4], &[u8])]) -> Vec<u8> {
    let body: Vec<u8> = chunks
        .iter()
        .flat_map(|(id, data)| chunk(id, &u32::try_from(data.len()).unwrap().to_le_bytes(), data))
        .collect();
    [&b"RIFF"[..], &u32::try_from(body.len() + 4).unwrap().to_le_bytes(), b"WAVE", &body].concat()
}

/// A FORM file of `kind` holding `chunks`, each padded to an even length.
fn aiff(kind: &[u8; 4], chunks: &[(&[u8; 4], &[u8])]) -> Vec<u8> {
    let body: Vec<u8> = chunks
        .iter()
        .flat_map(|(id, data)| chunk(id, &u32::try_from(data.len()).unwrap().to_be_bytes(), data))
        .collect();
    [&b"FORM"[..], &u32::try_from(body.len() + 4).unwrap().to_be_bytes(), kind, &body].concat()
}

/// An IFF chunk: `id`, its encoded `size`, `data`, and a pad byte when `data` is odd.
fn chunk(id: &[u8; 4], size: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let pad: &[u8] = if data.len() % 2 == 1 { &[0] } else { &[] };
    [&id[..], size, data, pad].concat()
}

/// An MP4 atom of `kind` holding `data`, with a 32-bit size.
fn atom(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
    [&u32::try_from(data.len() + 8).unwrap().to_be_bytes()[..], kind, data].concat()
}

/// A FLAC whose STREAMINFO holds `md5`, with a padding block after it and `frames` after that.
fn flac(md5: &[u8; 16], frames: &[u8]) -> Vec<u8> {
    let streaminfo = [&[0u8; 18][..], md5].concat();
    let padding = [0u8; 10];
    [&b"fLaC"[..], &[0, 0, 0, 34], &streaminfo, &[0x81, 0, 0, 10], &padding, frames].concat()
}

/// An ID3v2.4 tag of `len` bytes after its header, all of them padding.
fn id3v2(len: u8) -> Vec<u8> {
    [&b"ID3"[..], &[4, 0, 0, 0, 0, 0, len], &vec![0; usize::from(len)]].concat()
}
