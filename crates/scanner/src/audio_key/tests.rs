mod malformed;

use std::fs;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use lofty::config::WriteOptions;
use lofty::prelude::*;
use lofty::tag::{Tag, TagType};

use super::*;
use crate::testing::{encode, noise, retag, strip_tags, write_sine_wav};

/// How long the encoded fixtures play: long enough that every format's region is longer than the
/// sample, so the sample is taken from the middle.
const SECONDS: f32 = 5.0;

/// Each format keyed, as a fixture name and the ffmpeg arguments that encode it. AAC in MP4 is
/// there twice: as ffmpeg writes it, with `moov` after `mdat`, and with `moov` first, where a
/// retag that grows `moov` moves `mdat`. The lossy formats are encoded at a bitrate or quality
/// that makes their region longer than the sample.
const FORMATS: [(&str, &[&str]); 10] = [
    ("flac.flac", &["-c:a", "flac"]),
    ("alac.m4a", &["-c:a", "alac"]),
    ("aac.m4a", &["-c:a", "aac", "-b:a", "256k"]),
    ("aac-moov-first.m4a", &["-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart"]),
    ("wav.wav", &["-c:a", "pcm_s16le"]),
    ("aiff.aiff", &["-c:a", "pcm_s16be"]),
    ("mp3.mp3", MP3),
    ("adts.aac", &["-c:a", "aac", "-b:a", "256k", "-f", "adts"]),
    ("vorbis.ogg", VORBIS),
    ("opus.opus", OPUS),
];

/// The ffmpeg arguments of an MP3 fixture.
const MP3: &[&str] = &["-c:a", "libmp3lame", "-b:a", "192k"];

/// The ffmpeg arguments of an Ogg Vorbis fixture.
const VORBIS: &[&str] = &["-c:a", "libvorbis", "-q:a", "10"];

/// The ffmpeg arguments of an Ogg Opus fixture.
const OPUS: &[&str] = &["-c:a", "libopus", "-b:a", "256k"];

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

/// The key of an Ogg region `len` bytes long whose page payloads are `payload`, by `recipe`,
/// with the Opus identification header `opus_head` when there is one.
fn ogg_key(recipe: &[u8], len: usize, opus_head: Option<&[u8]>, payload: &[u8]) -> AudioKey {
    let mut hasher = Sha256::new();
    hasher.update(recipe);
    hasher.update(u64::try_from(len).unwrap().to_le_bytes());
    if let Some(head) = opus_head {
        hasher.update(u64::try_from(head.len()).unwrap().to_le_bytes());
        hasher.update(head);
    }
    hasher.update(payload);
    AudioKey::from_bytes(hasher.finalize()[..16].try_into().unwrap())
}

/// The sequence number of the first audio page of the Ogg file at `path`.
fn first_audio_page_number(path: &Path) -> u32 {
    let Basis::OggPages { region, .. } = basis(path) else { panic!("{} is Ogg", path.display()) };
    let at = usize::try_from(region.start).unwrap();
    let bytes = fs::read(path).unwrap();
    u32::from_le_bytes(bytes[at + 18..at + 22].try_into().unwrap())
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
fn tail_tags_are_skipped() {
    let tmp = tempfile::tempdir().unwrap();
    let path = encoded(tmp.path(), "mp3.mp3", MP3, 440.0);
    let bare = fs::read(&path).unwrap();
    let want = key(&path);

    let id3v1 = [&b"TAG"[..], &[b' '; 125]].concat();
    let enhanced = [&b"TAG+"[..], &[b' '; 223]].concat();
    let lyrics3v1 = [&b"LYRICSBEGIN"[..], b"some words", b"LYRICSEND"].concat();
    let fields = [&b"LYRICSBEGIN"[..], b"IND0000210", b"LYR00005words"].concat();
    let lyrics3v2 = [&fields[..], format!("{:06}", fields.len()).as_bytes(), b"LYRICS200"].concat();
    let appended_id3v2 =
        [&b"ID3"[..], &[4, 0, 0x10, 0, 0, 0, 12], &[0; 12], b"3DI", &[4, 0, 0x10, 0, 0, 0, 12]]
            .concat();
    let (ape, ape_without_header) = (ape(true), ape(false));
    let cases: [(&str, Vec<&[u8]>); 10] = [
        ("ID3v1", vec![&id3v1]),
        ("ID3v1 with TAG+", vec![&enhanced, &id3v1]),
        ("APEv2 with a header", vec![&ape]),
        ("APEv2 without a header", vec![&ape_without_header]),
        ("Lyrics3 v1 and ID3v1", vec![&lyrics3v1, &id3v1]),
        ("Lyrics3 v2 and ID3v1", vec![&lyrics3v2, &id3v1]),
        ("APEv2, Lyrics3 v2 and ID3v1", vec![&ape, &lyrics3v2, &id3v1]),
        ("Lyrics3 v2, APEv2 and ID3v1", vec![&lyrics3v2, &ape_without_header, &id3v1]),
        ("an ID3v2 tag with a footer", vec![&appended_id3v2]),
        ("all of them", vec![&appended_id3v2, &ape, &lyrics3v2, &enhanced, &id3v1]),
    ];
    for (name, tails) in cases {
        fs::write(&path, [vec![&bare[..]], tails].concat().concat()).unwrap();
        assert_eq!(key(&path), want, "{name}");
    }

    // As lofty writes them.
    fs::write(&path, &bare).unwrap();
    for scheme in [TagType::Ape, TagType::Id3v1] {
        let mut tag = Tag::new(scheme);
        tag.insert_text(ItemKey::TrackTitle, "A title".into());
        tag.save_to_path(&path, WriteOptions::default()).unwrap();
    }
    let tagged = fs::read(&path).unwrap();
    assert_eq!(&tagged[tagged.len() - 128..tagged.len() - 125], b"TAG");
    assert!(tagged.windows(8).any(|w| w == b"APETAGEX"));
    assert_eq!(key(&path), want, "lofty's APEv2 and ID3v1");
}

#[test]
fn an_opus_gain_change_changes_the_key() {
    let tmp = tempfile::tempdir().unwrap();
    let path = encoded(tmp.path(), "opus.opus", OPUS, 440.0);
    let before = fs::read(&path).unwrap();
    let want = key(&path);

    // The identification header is the first page's one packet; its output gain is at 16.
    let head = 27 + usize::from(before[26]);
    let page_len = head + before[27..head].iter().map(|&v| usize::from(v)).sum::<usize>();
    assert_eq!(&before[head..head + 8], b"OpusHead");
    assert_eq!(before[22..26], ogg::crc(&before[..page_len]).to_le_bytes(), "the CRC is Ogg's");
    let mut after = before.clone();
    after[head + 16] ^= 0x10;
    let crc = ogg::crc(&after[..page_len]);
    after[22..26].copy_from_slice(&crc.to_le_bytes());
    fs::write(&path, &after).unwrap();

    assert_eq!(after[page_len..], before[page_len..], "the other pages are untouched");
    assert_ne!(key(&path), want);
}

#[test]
fn ogg_page_renumbering_keeps_the_key() {
    let tmp = tempfile::tempdir().unwrap();
    for (name, args) in [("vorbis.ogg", VORBIS), ("opus.opus", OPUS)] {
        let path = encoded(tmp.path(), name, args, 440.0);
        let want = key(&path);
        let number = first_audio_page_number(&path);
        retag(&path, "A", Some(&noise(300 * 1024)));
        assert!(first_audio_page_number(&path) > number, "{name}: the cover added pages");
        assert_eq!(key(&path), want, "{name}");
    }
}

#[test]
fn a_cover_of_megabytes_keeps_the_key() {
    let tmp = tempfile::tempdir().unwrap();
    for (name, args) in [("vorbis.ogg", VORBIS), ("opus.opus", OPUS)] {
        let path = encoded(tmp.path(), name, args, 440.0);
        let want = key(&path);
        retag(&path, "A", Some(&noise(8 * 1024 * 1024)));
        // The comment header's page headers alone are more than the shared budget holds.
        let mut source = Source::open(&path).unwrap();
        locate(&mut source).unwrap();
        assert!(source.reads.walk > HEADER_BUDGET, "{name}: {:?}", source.reads);
        assert_eq!(key(&path), want, "{name}");
    }
}

#[test]
fn a_large_page_after_the_offset_is_read_whole() {
    // The region is a 65,000-byte page and four of the largest pages, 65,307 bytes each. The
    // sample's offset falls 39 bytes into the second large page, so the first page after it starts
    // 65,268 bytes on and ends past the 96 KiB the payloads are taken within: it is read whole to
    // check its CRC, and its payload is taken to the window's end.
    let large: u64 = 27 + 255 + 255 * 255;
    let (small, len) = (65_000, 65_000 + 4 * large);
    let offset = (len - 64 * 1024) / 2;
    let (first, window_end) = (small + 2 * large, offset + 96 * 1024);
    assert_eq!(offset, small + large + 39);
    assert!(first + large > window_end, "the page ends past the window");

    let audio = noise(64_719 + 4 * 65_025);
    let small_lacing = [&[255; 253][..], &[204]].concat();
    let large_payload = |i: u32| {
        let i = usize::try_from(i).unwrap();
        &audio[64_719 + i * 65_025..64_719 + (i + 1) * 65_025]
    };
    let taken = usize::try_from(window_end - first - 282).unwrap();
    let len = usize::try_from(len).unwrap();
    for opus in [false, true] {
        let (recipe, head) =
            if opus { (OPUS_RECIPE, Some(&big_page_head()[..])) } else { (OGG_RECIPE, None) };
        let want = ogg_key(recipe, len, head, &large_payload(2)[..taken]);
        // As encoded, and as retagged: a longer comment over one more page, and every audio page
        // renumbered.
        for (comment, split) in [(17, false), (3_000, true)] {
            let headers = ogg_headers(opus, comment, split);
            let number = u32::try_from(headers.len()).unwrap();
            let small_page = ogg_page(0, number, &small_lacing, &audio[..64_719]);
            let large_pages = (0..4).flat_map(|i| {
                let flags = if i == 0 { 0 } else { 0x01 };
                ogg_page(flags, number + 1 + i, &[255; 255], large_payload(i))
            });
            let file = [headers.concat(), small_page, large_pages.collect()].concat();
            let path = tmp_file(&file);
            let got = audio_key(path.path()).unwrap();
            assert_eq!(got, Some(want), "opus {opus}, comment {comment}");
        }
    }
}

/// The `OpusHead` of the large-page files.
fn big_page_head() -> Vec<u8> {
    [&b"OpusHead"[..], &[1, 2, 0x38, 0x01, 0x80, 0xBB, 0, 0, 0, 0, 0]].concat()
}

/// The header pages of an Ogg Vorbis or, with `opus`, Opus stream whose comment packet is
/// `comment` bytes long, over one page, or two with `split`.
fn ogg_headers(opus: bool, comment: usize, split: bool) -> Vec<Vec<u8>> {
    let (first, packet, rest) = if opus {
        (big_page_head(), [&b"OpusTags"[..], &noise(comment - 8)].concat(), Vec::new())
    } else {
        let id = [&b"\x01vorbis"[..], &[0; 23]].concat();
        let setup = [&b"\x05vorbis"[..], &[0; 20]].concat();
        (id, [&b"\x03vorbis"[..], &noise(comment - 7)].concat(), setup)
    };
    let mut pages = vec![ogg_page(0x02, 0, &lacing(first.len()), &first)];
    let rest_lacing = if rest.is_empty() { Vec::new() } else { lacing(rest.len()) };
    if split {
        pages.push(ogg_page(0, 1, &[255], &packet[..255]));
        let tail = &packet[255..];
        let lacing = [lacing(tail.len()), rest_lacing].concat();
        pages.push(ogg_page(0x01, 2, &lacing, &[tail, &rest].concat()));
    } else {
        let lacing = [lacing(packet.len()), rest_lacing].concat();
        pages.push(ogg_page(0, 1, &lacing, &[&packet[..], &rest].concat()));
    }
    pages
}

/// A temporary file holding `bytes`.
fn tmp_file(bytes: &[u8]) -> tempfile::NamedTempFile {
    let file = tempfile::NamedTempFile::new().unwrap();
    fs::write(file.path(), bytes).unwrap();
    file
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
    // MPEG-1 Layer III at 128 kbit/s and 44.1 kHz: 417-byte frames.
    let mp3_frames: Vec<u8> =
        (0..4).flat_map(|_| [&[0xFF, 0xFB, 0x90, 0x00][..], &noise(413)].concat()).collect();
    let false_sync = [0x00, 0xFF, 0xFB, 0x90, 0x00, 0x00, 0x00];
    let adts_frames: Vec<u8> = (0..4).flat_map(|_| adts_frame(300)).collect();
    let packets = [noise(500), noise(700), noise(300)];
    let audio_pages: Vec<u8> = packets
        .iter()
        .zip(2..)
        .flat_map(|(p, seq)| ogg_page(0, seq, &lacing(p.len()), p))
        .collect();
    let pages_payload = packets.concat();
    let vorbis_id = [&b"\x01vorbis"[..], &[0; 23]].concat();
    let vorbis_comment = [&b"\x03vorbis"[..], &[0; 10]].concat();
    let vorbis_setup = [&b"\x05vorbis"[..], &[0; 20]].concat();
    let vorbis = [
        ogg_page(0x02, 0, &lacing(vorbis_id.len()), &vorbis_id),
        ogg_page(
            0,
            1,
            &[&lacing(17)[..], &lacing(27)].concat(),
            &[vorbis_comment, vorbis_setup].concat(),
        ),
        audio_pages.clone(),
    ]
    .concat();
    let opus_head = [&b"OpusHead"[..], &[1, 2, 0x38, 0x01, 0x80, 0xBB, 0, 0, 0, 0, 0]].concat();
    let opus_tags = [&b"OpusTags"[..], &noise(292)].concat();
    let opus = [
        ogg_page(0x02, 0, &lacing(opus_head.len()), &opus_head),
        // The comment packet runs over two pages.
        ogg_page(0, 1, &[255], &opus_tags[..255]),
        ogg_page(0x01, 2, &[45], &opus_tags[255..]),
        audio_pages.clone(),
    ]
    .concat();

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
        ("MP3", mp3_frames.clone(), sampled(&mp3_frames)),
        (
            "MP3 after two ID3v2 tags, junk and a false sync, before an ID3v1 tag",
            [
                id3v2(20),
                id3v2(5),
                false_sync.to_vec(),
                mp3_frames.clone(),
                b"TAG".to_vec(),
                vec![0; 125],
            ]
            .concat(),
            sampled(&mp3_frames),
        ),
        ("ADTS", adts_frames.clone(), sampled(&adts_frames)),
        (
            "ADTS after an ID3v2 tag",
            [id3v2(9), adts_frames.clone()].concat(),
            sampled(&adts_frames),
        ),
        ("Ogg Vorbis", vorbis, ogg_key(OGG_RECIPE, audio_pages.len(), None, &pages_payload)),
        (
            "Ogg Opus, its comment packet over two pages",
            opus,
            ogg_key(OPUS_RECIPE, audio_pages.len(), Some(&opus_head), &pages_payload),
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

/// An ADTS frame `len` bytes long, its header without a CRC: AAC LC, 44.1 kHz, stereo.
fn adts_frame(len: usize) -> Vec<u8> {
    let len16 = u16::try_from(len).unwrap();
    let header = [
        0xFF,
        0xF1,
        0x50,
        0x80 | u8::try_from(len16 >> 11).unwrap(),
        u8::try_from((len16 >> 3) & 0xFF).unwrap(),
        u8::try_from((len16 & 7) << 5).unwrap() | 0x1F,
        0xFC,
    ];
    [&header[..], &noise(len - 7)].concat()
}

/// The segment table of one packet `len` bytes long that ends on its page.
fn lacing(len: usize) -> Vec<u8> {
    let mut table = vec![255; len / 255];
    table.push(u8::try_from(len % 255).unwrap());
    table
}

/// An Ogg page of stream 7 numbered `number`, with header flags `flags`, segment table `lacing`
/// and payload `payload`, and its CRC.
fn ogg_page(flags: u8, number: u32, lacing: &[u8], payload: &[u8]) -> Vec<u8> {
    let mut page = [
        &b"OggS"[..],
        &[0, flags],
        &0u64.to_le_bytes(),
        &7u32.to_le_bytes(),
        &number.to_le_bytes(),
        &[0; 4],
        &[u8::try_from(lacing.len()).unwrap()],
        lacing,
        payload,
    ]
    .concat();
    let crc = ogg::crc(&page);
    page[22..26].copy_from_slice(&crc.to_le_bytes());
    page
}

/// An APEv2 tag holding a title, with a header when `header` is set.
fn ape(header: bool) -> Vec<u8> {
    let item = [&5u32.to_le_bytes()[..], &0u32.to_le_bytes(), b"Title\0", b"Words"].concat();
    let size = u32::try_from(item.len() + 32).unwrap();
    let has_header = if header { 1u32 << 31 } else { 0 };
    let frame = |flags: u32| {
        [&b"APETAGEX"[..], &2000u32.to_le_bytes(), &size.to_le_bytes(), &1u32.to_le_bytes()]
            .concat()
            .into_iter()
            .chain(flags.to_le_bytes())
            .chain([0; 8])
            .collect::<Vec<u8>>()
    };
    let head = if header { frame(has_header | 1 << 29) } else { Vec::new() };
    [head, item, frame(has_header)].concat()
}
