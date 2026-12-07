//! Malformed files: none panics, reads past the bound `design/identity.md` §1 states, or has a
//! key it should not.

use std::cell::Cell;
use std::io::{self, Cursor, Read, Seek, SeekFrom};
use std::panic::{self, AssertUnwindSafe};
use std::rc::Rc;

use super::*;
use crate::audio_key::source::Source;
use crate::audio_key::{HEADER_BUDGET, SAMPLE_LEN, SYNC_WINDOW, audio_key_from, ogg};

/// The most bytes a key other than an Ogg file's may read in spans: the MPEG or ADTS sync window
/// and the sample.
const SPANS: u64 = SYNC_WINDOW + SAMPLE_LEN;

/// Bytes read as a file, counting what is read from them.
struct Counting {
    bytes: Cursor<Vec<u8>>,
    read: Rc<Cell<u64>>,
}

impl Read for Counting {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.bytes.read(buf)?;
        self.read.set(self.read.get() + u64::try_from(n).unwrap());
        Ok(n)
    }
}

impl Seek for Counting {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        self.bytes.seek(to)
    }
}

/// The key of the file `name` holding `bytes`, failing the test if keying it panics or reads past
/// a bound: each kind of read is held to its own, and every byte read must be one of them.
fn checked(name: &str, bytes: &[u8]) -> io::Result<Option<AudioKey>> {
    let read = Rc::new(Cell::new(0));
    let input = Counting { bytes: Cursor::new(bytes.to_vec()), read: Rc::clone(&read) };
    let mut source = Source::new(Box::new(input), u64::try_from(bytes.len()).unwrap());
    let result = panic::catch_unwind(AssertUnwindSafe(|| audio_key_from(&mut source)))
        .unwrap_or_else(|_| panic!("{name} panicked"));
    let reads = source.reads;
    assert!(reads.header <= HEADER_BUDGET, "{name} read {reads:?}");
    assert!(reads.walk <= ogg::WALK_LIMIT, "{name} read {reads:?}");
    let spans = if bytes.starts_with(b"OggS") { ogg::SAMPLE_SPAN } else { SPANS };
    assert!(reads.span <= spans, "{name} read {reads:?}");
    assert_eq!(read.get(), reads.header + reads.walk + reads.span, "{name} read {reads:?}");
    result
}

/// Fails the test unless the file `name` holding `bytes` has no key, or fails to read.
fn assert_no_key(name: &str, bytes: &[u8]) {
    assert!(!matches!(checked(name, bytes), Ok(Some(_))), "{name} has a key");
}

/// A whole file of each container, and where its headers end: cut anywhere before that it has
/// no key. For MP3 and ADTS that is past the first frame, whose header needs the next one.
fn whole_files() -> Vec<(&'static str, Vec<u8>, usize)> {
    let audio = noise(3000);
    let packets = [noise(500), noise(700), noise(300)];
    let audio_pages: Vec<u8> = packets
        .iter()
        .zip(2..)
        .flat_map(|(packet, number)| ogg_page(0, number, &lacing(packet.len()), packet))
        .collect();
    let mp4_head = [atom(b"ftyp", b"M4A \0\0\0\0M4A isom"), atom(b"moov", &[0; 40])].concat();
    let vorbis = vorbis_headers();
    let opus = opus_headers();
    vec![
        ("WAV", wav(&[(b"fmt ", &[0; 16]), (b"data", &audio)]), 44),
        (
            "AIFF",
            aiff(b"AIFF", &[(b"COMM", &[0; 18]), (b"SSND", &[&[0; 8][..], &audio].concat())]),
            54,
        ),
        ("MP4", [&mp4_head[..], &atom(b"mdat", &audio)].concat(), mp4_head.len() + 8),
        ("FLAC", flac(&[7; 16], &audio), 56),
        ("MP3", [id3v2(20), mp3_frames(4)].concat(), 30 + 417),
        ("ADTS", [id3v2(9), (0..4).flat_map(|_| adts_frame(300)).collect()].concat(), 19 + 300),
        ("Ogg Vorbis", [&vorbis[..], &audio_pages].concat(), vorbis.len()),
        ("Ogg Opus", [&opus[..], &audio_pages].concat(), opus.len()),
    ]
}

/// `n` MPEG-1 Layer III frames at 128 kbit/s and 44.1 kHz, 417 bytes each.
fn mp3_frames(n: usize) -> Vec<u8> {
    (0..n).flat_map(|_| [&[0xFF, 0xFB, 0x90, 0x00][..], &noise(413)].concat()).collect()
}

/// The header pages of an Ogg Vorbis stream: identification, then comment and setup.
fn vorbis_headers() -> Vec<u8> {
    let id = [&b"\x01vorbis"[..], &[0; 23]].concat();
    let rest = [&b"\x03vorbis"[..], &[0; 10], b"\x05vorbis", &[0; 20]].concat();
    [ogg_page(0x02, 0, &lacing(30), &id), ogg_page(0, 1, &[17, 27], &rest)].concat()
}

/// The header pages of an Ogg Opus stream: `OpusHead`, then `OpusTags`.
fn opus_headers() -> Vec<u8> {
    let tags = [&b"OpusTags"[..], &[0; 8]].concat();
    [ogg_page(0x02, 0, &lacing(19), &opus_head(19)), ogg_page(0, 1, &lacing(16), &tags)].concat()
}

/// An `OpusHead` packet `len` bytes long.
fn opus_head(len: usize) -> Vec<u8> {
    let mut head = [&b"OpusHead"[..], &[1, 2, 0x38, 0x01, 0x80, 0xBB, 0, 0, 0, 0, 0]].concat();
    head.resize(len, 0);
    head
}

/// The Ogg `headers`, zeros, and one page of `payload` whose header starts 20 bytes before the end
/// of the 96 KiB window the sample's payloads are taken within.
fn straddling(headers: &[u8], payload: &[u8]) -> Vec<u8> {
    let page = ogg_page(0, 2, &lacing(payload.len()), payload);
    // The region is the zeros and the page: its sample's offset is half of what exceeds 64 KiB.
    let zeros = page.len() + 2 * 96 * 1024 - 64 * 1024 - 40;
    let offset = (zeros + page.len() - 64 * 1024) / 2;
    assert_eq!(zeros, offset + 96 * 1024 - 20);
    [headers, &vec![0; zeros], &page].concat()
}

/// A RIFF/WAVE file holding the chunk bytes `body` as they are.
fn riff(body: &[u8]) -> Vec<u8> {
    [&b"RIFF"[..], &u32::try_from(body.len() + 4).unwrap().to_le_bytes(), b"WAVE", body].concat()
}

/// A FORM/AIFF file holding the chunk bytes `body` as they are.
fn form(body: &[u8]) -> Vec<u8> {
    [&b"FORM"[..], &u32::try_from(body.len() + 4).unwrap().to_be_bytes(), b"AIFF", body].concat()
}

/// A FLAC metadata block header.
fn block(last: bool, kind: u8, len: u32) -> Vec<u8> {
    let [_, a, b, c] = len.to_be_bytes();
    vec![if last { 0x80 | kind } else { kind }, a, b, c]
}

/// A FLAC's start, `fLaC` and a STREAMINFO with an MD5, not the last block.
fn flac_start() -> Vec<u8> {
    [&b"fLaC"[..], &block(false, 0, 34), &[&[0; 18][..], &[7; 16]].concat()].concat()
}

/// The magic bytes each container starts with, as `locate` tells them apart.
const MAGICS: [(&str, &[u8]); 10] = [
    ("FLAC", b"fLaC"),
    ("WAV", b"RIFF\x24\0\0\0WAVE"),
    ("AIFF", b"FORM\x24\0\0\0AIFF"),
    ("AIFF-C", b"FORM\x24\0\0\0AIFC"),
    ("MP4", b"\0\0\0\x20ftypM4A "),
    ("Ogg", b"OggS"),
    ("ID3v2", b"ID3\x04\0\0\0\0\0\0"),
    ("MP3", b"\xFF\xFB\x90\x00"),
    ("ADTS", b"\xFF\xF1\x50\x80"),
    ("an appended ID3v2", b"3DI\x04\0\x10\0\0\0\0"),
];

#[test]
fn malformed_files_are_safe() {
    let mut cases: Vec<(String, Vec<u8>)> = vec![("an empty file".into(), Vec::new())];
    for (name, magic) in MAGICS {
        cases.push((format!("{name}: one byte"), magic[..1].to_vec()));
        cases.push((format!("{name}: its magic and nothing"), magic.to_vec()));
        cases.push((format!("{name}: garbage after its magic"), [magic, &noise(4096)].concat()));
    }

    let ftyp = atom(b"ftyp", b"M4A \0\0\0\0M4A isom");
    let moov = atom(b"moov", &[0; 40]);
    let audio = noise(1000);
    let near_max = u64::MAX - 8;
    let mp4: Vec<(&str, Vec<u8>)> = vec![
        (
            "an atom of 32-bit size 0xFFFFFFFF",
            [&ftyp[..], &u32::MAX.to_be_bytes(), b"free", &audio].concat(),
        ),
        (
            "an mdat of 32-bit size 0xFFFFFFFF",
            [&ftyp[..], &u32::MAX.to_be_bytes(), b"mdat", &audio].concat(),
        ),
        (
            "an atom whose 64-bit size overflows",
            [&ftyp[..], &1u32.to_be_bytes(), b"free", &near_max.to_be_bytes(), &audio].concat(),
        ),
        (
            "an mdat whose 64-bit size overflows",
            [&ftyp[..], &1u32.to_be_bytes(), b"mdat", &near_max.to_be_bytes(), &audio].concat(),
        ),
        (
            "a 64-bit size of u64::MAX",
            [&ftyp[..], &1u32.to_be_bytes(), b"mdat", &u64::MAX.to_be_bytes(), &audio].concat(),
        ),
        (
            "a 64-bit size under its header",
            [&ftyp[..], &1u32.to_be_bytes(), b"mdat", &15u64.to_be_bytes(), &audio].concat(),
        ),
        ("a 64-bit size cut short", [&ftyp[..], &1u32.to_be_bytes(), b"mdat", &[0, 0, 0]].concat()),
        (
            "an atom to the end of the file before any mdat",
            [&ftyp[..], &0u32.to_be_bytes(), b"free", &audio].concat(),
        ),
        ("an empty mdat", [&ftyp[..], &atom(b"mdat", &[]), &moov].concat()),
        ("no mdat", [&ftyp[..], &moov].concat()),
    ];
    for (name, bytes) in mp4 {
        cases.push((format!("MP4: {name}"), bytes));
    }
    for size in 2..8u32 {
        let bytes =
            [&ftyp[..], &size.to_be_bytes(), b"free", &moov, &atom(b"mdat", &audio)].concat();
        cases.push((format!("MP4: an atom of size {size}"), bytes));
    }
    // Size 1 says a 64-bit size follows: here the next atom's header, which reaches far past the
    // file.
    let bytes = [&ftyp[..], &1u32.to_be_bytes(), b"free", &moov, &atom(b"mdat", &audio)].concat();
    cases.push(("MP4: an atom of size 1, whose 64-bit size reaches past the file".into(), bytes));

    let zero_chunks: Vec<u8> = (0..10_000).flat_map(|_| chunk(b"junk", &[0; 4], &[])).collect();
    let riff_cases: Vec<(&str, Vec<u8>)> = vec![
        ("a data chunk of size 0xFFFFFFFF", riff(&chunk(b"data", &u32::MAX.to_le_bytes(), &audio))),
        (
            "a data chunk past the end of the file",
            riff(&chunk(b"data", &2000u32.to_le_bytes(), &audio)),
        ),
        ("an empty data chunk", riff(&chunk(b"data", &[0; 4], &[]))),
        (
            "a chunk of size 0xFFFFFFFF before data",
            riff(
                &[
                    chunk(b"LIST", &u32::MAX.to_le_bytes(), &[]),
                    chunk(b"data", &[0xE8, 3, 0, 0], &audio),
                ]
                .concat(),
            ),
        ),
        (
            "ten thousand chunks of size 0",
            riff(&[&zero_chunks[..], &chunk(b"data", &[0xE8, 3, 0, 0], &audio)].concat()),
        ),
        ("a chunk header cut short", riff(b"fmt \x10\0")),
        ("no data chunk", riff(&chunk(b"fmt ", &[16, 0, 0, 0], &[0; 16]))),
    ];
    for (name, bytes) in riff_cases {
        cases.push((format!("WAV: {name}"), bytes));
    }
    let ssnd = |size: u32, offset: u32| {
        chunk(b"SSND", &size.to_be_bytes(), &[&offset.to_be_bytes()[..], &[0; 4], &audio].concat())
    };
    let be_zero_chunks: Vec<u8> = (0..10_000).flat_map(|_| chunk(b"junk", &[0; 4], &[])).collect();
    let aiff_cases: Vec<(&str, Vec<u8>)> = vec![
        ("an SSND offset past its chunk", form(&ssnd(1008, 1001))),
        ("an SSND offset of 0xFFFFFFFF", form(&ssnd(1008, u32::MAX))),
        // The fields are read from what follows, so the size, not the end of the file, fails.
        ("an SSND of size 0", form(&[&chunk(b"SSND", &[0; 4], &[])[..], &[0; 8], &audio].concat())),
        (
            "an SSND under its own fields",
            form(&[&chunk(b"SSND", &4u32.to_be_bytes(), &[0; 4])[..], &[0; 4], &audio].concat()),
        ),
        ("an SSND of size 0 at the end of the file", form(&chunk(b"SSND", &[0; 4], &[]))),
        ("an SSND of size 0xFFFFFFFF", form(&ssnd(u32::MAX, 0))),
        ("an SSND with no sound", form(&ssnd(8, 0))),
        ("ten thousand chunks of size 0", form(&[&be_zero_chunks[..], &ssnd(1008, 0)].concat())),
        (
            "a chunk of size 0xFFFFFFFF before SSND",
            form(&[chunk(b"COMM", &u32::MAX.to_be_bytes(), &[]), ssnd(1008, 0)].concat()),
        ),
    ];
    for (name, bytes) in aiff_cases {
        cases.push((format!("AIFF: {name}"), bytes));
    }

    let padding_blocks: Vec<u8> = (0..10_000).flat_map(|_| block(false, 1, 0)).collect();
    let flac_cases: Vec<(&str, Vec<u8>)> = vec![
        (
            "a block length past the end of the file",
            [&flac_start()[..], &block(false, 1, 0xFF_FFFF), &audio].concat(),
        ),
        (
            "a last block past the end of the file",
            [&flac_start()[..], &block(true, 1, 0xFF_FFFF), &audio].concat(),
        ),
        (
            "a STREAMINFO under 34 bytes",
            [&b"fLaC"[..], &block(true, 0, 10), &[0; 10], &audio].concat(),
        ),
        ("a STREAMINFO cut short", [&b"fLaC"[..], &block(true, 0, 34), &[7; 20]].concat()),
        (
            "a first block that is not STREAMINFO",
            [&b"fLaC"[..], &block(true, 1, 34), &[7; 34], &audio].concat(),
        ),
        (
            "a last flag that never comes, to the end",
            [&flac_start()[..], &block(false, 1, 100), &[0; 100]].concat(),
        ),
        (
            "a last flag that never comes, past the budget",
            [&flac_start()[..], &padding_blocks, &audio].concat(),
        ),
        ("a block of the invalid type", [&flac_start()[..], &block(true, 127, 0), &audio].concat()),
        ("no frames", [&flac_start()[..], &block(true, 1, 0)].concat()),
        ("a zero MD5 and no frames", [&b"fLaC"[..], &block(true, 0, 34), &[0; 34]].concat()),
    ];
    for (name, bytes) in flac_cases {
        cases.push((format!("FLAC: {name}"), bytes));
    }

    let id3_chain: Vec<u8> = (0..5_000).flat_map(|_| id3v2(0)).collect();
    let id3_cases: Vec<(&str, Vec<u8>)> = vec![
        (
            "a size past the end of the file",
            [&b"ID3\x04\0\0\x7F\x7F\x7F\x7F"[..], &mp3_frames(4)].concat(),
        ),
        ("a footer past the end of the file", [&b"ID3\x04\0\x10\0\0\0\x08"[..], &[0; 10]].concat()),
        ("a size that is not synchsafe", [&b"ID3\x04\0\0\0\0\0\x80"[..], &mp3_frames(4)].concat()),
        ("five thousand tags in a row", [&id3_chain[..], &mp3_frames(4)].concat()),
        ("five thousand tags before fLaC", [&id3_chain[..], &flac(&[7; 16], &audio)].concat()),
        ("a tag and nothing after it", id3v2(20)),
    ];
    for (name, bytes) in id3_cases {
        cases.push((format!("ID3v2: {name}"), bytes));
    }

    let frames = |header: [u8; 4]| -> Vec<u8> {
        (0..8).flat_map(|_| [&header[..], &noise(413)].concat()).collect()
    };
    // Each header claims a 417-byte frame, and 417 is 2 more than a multiple of the period, so
    // no claimed frame ever starts where a header does.
    let false_syncs: Vec<u8> =
        [0xFF, 0xFB, 0x90, 0x00, 0x00].iter().copied().cycle().take(128 * 1024).collect();
    let mpeg_cases: Vec<(&str, Vec<u8>)> = vec![
        ("a bitrate index of 15", frames([0xFF, 0xFB, 0xF0, 0x00])),
        ("free format", frames([0xFF, 0xFB, 0x00, 0x00])),
        ("a sample rate index of 3", frames([0xFF, 0xFB, 0x9C, 0x00])),
        ("the reserved version", frames([0xFF, 0xEB, 0x90, 0x00])),
        ("Layer II", frames([0xFF, 0xFD, 0x90, 0x00])),
        ("Layer I", frames([0xFF, 0xFF, 0x90, 0x00])),
        ("false syncs filling the window", false_syncs.clone()),
        ("false syncs after an ID3v2 tag", [id3v2(20), false_syncs].concat()),
        ("a single frame cut short", mp3_frames(1)[..400].to_vec()),
        ("only tail tags", [&b"TAG"[..], &[0; 125]].concat()),
        (
            "ADTS of a sample rate index of 13",
            (0..8)
                .flat_map(|_| {
                    let mut frame = adts_frame(300);
                    frame[2] = 0x50 & 0xC3 | 13 << 2;
                    frame
                })
                .collect(),
        ),
        (
            "ADTS frames shorter than their header",
            (0..64).flat_map(|_| [0xFF, 0xF1, 0x50, 0x80, 0x00, 0x9F, 0xFC]).collect(),
        ),
    ];
    for (name, bytes) in mpeg_cases {
        cases.push((format!("MPEG: {name}"), bytes));
    }

    let apetagex = |size: u32, flags: u32| {
        [
            &b"APETAGEX"[..],
            &2000u32.to_le_bytes(),
            &size.to_le_bytes(),
            &[0; 4],
            &flags.to_le_bytes(),
            &[0; 8],
        ]
        .concat()
    };
    let lyrics = |size: &[u8]| [&b"LYRICSBEGIN"[..], b"IND0000210", size, b"LYRICS200"].concat();
    let id3v1_chain: Vec<u8> = (0..1_000).flat_map(|_| [&b"TAG"[..], &[0; 125]].concat()).collect();
    let lyrics3v1_chain: Vec<u8> =
        (0..10).flat_map(|_| [&b"LYRICSBEGIN"[..], &[b'a'; 5000], b"LYRICSEND"].concat()).collect();
    let tail_cases: Vec<(&str, Vec<u8>)> = vec![
        ("an APE footer whose size exceeds the file", apetagex(0x7FFF_FFFF, 0)),
        ("an APE footer whose header goes past the start", apetagex(1700, 1 << 31)),
        ("an APE size under its footer", apetagex(31, 0)),
        ("a Lyrics3 v2 size that is not digits", lyrics(b"0000x1")),
        ("a Lyrics3 v2 size past the start", lyrics(b"999999")),
        ("a Lyrics3 v2 size that misses LYRICSBEGIN", lyrics(b"000005")),
        ("a Lyrics3 v1 block without LYRICSBEGIN", [&[b'a'; 6000][..], b"LYRICSEND"].concat()),
        ("an appended ID3v2 past the start", b"3DI\x04\0\x10\x7F\x7F\x7F\x7F".to_vec()),
        ("an appended ID3v2 that is not synchsafe", b"3DI\x04\0\x10\0\0\0\x80".to_vec()),
        ("a thousand ID3v1 tags", id3v1_chain),
        ("ten Lyrics3 v1 blocks", lyrics3v1_chain),
    ];
    for (name, tail) in tail_cases {
        cases.push((format!("tail tags: {name}"), [mp3_frames(4), tail].concat()));
    }

    let vorbis = vorbis_headers();
    let opus = opus_headers();
    let audio_page = ogg_page(0, 2, &lacing(500), &noise(500));
    let bad_crc = |page: &[u8]| {
        let mut page = page.to_vec();
        page[22] ^= 0xFF;
        page
    };
    let endless_comment: Vec<u8> =
        (1..5_000).flat_map(|number| ogg_page(0x01, number, &[255], &[0; 255])).collect();
    let id_page = ogg_page(0x02, 0, &lacing(30), &[&b"\x01vorbis"[..], &[0; 23]].concat());
    let ogg_cases: Vec<(&str, Vec<u8>)> = vec![
        (
            "a first page whose 255 lacing values of 255 never end a packet",
            [
                ogg_page(0x02, 0, &[255; 255], &[&opus_head(19)[..], &[0; 65_006]].concat()),
                audio_page.clone(),
            ]
            .concat(),
        ),
        (
            "a comment page whose 255 lacing values of 255 never end a packet",
            [&id_page[..], &ogg_page(0, 1, &[255; 255], &[0; 65_025])].concat(),
        ),
        (
            "an OpusHead shorter than 19 bytes",
            [ogg_page(0x02, 0, &[12], &opus_head(12)), audio_page.clone()].concat(),
        ),
        (
            "an OpusHead longer than its longest",
            [ogg_page(0x02, 0, &lacing(300), &opus_head(300)), audio_page.clone()].concat(),
        ),
        (
            "a first packet under 8 bytes",
            [ogg_page(0x02, 0, &[4], b"Opus"), audio_page.clone()].concat(),
        ),
        (
            "a page header claiming a huge segment table",
            [&b"OggS\0\x02"[..], &[0; 20], &[255], &[255; 10]].concat(),
        ),
        ("a page of another version", [&b"OggS\x01"[..], &vorbis[5..], &audio_page].concat()),
        ("a header page of another stream", {
            let mut other = opus.clone();
            let second = 27 + 1 + 19;
            other[second + 14] ^= 1;
            [other, audio_page.clone()].concat()
        }),
        (
            "every page with a bad CRC",
            [
                vorbis.clone(),
                bad_crc(&audio_page),
                bad_crc(&ogg_page(0, 3, &lacing(700), &noise(700))),
            ]
            .concat(),
        ),
        (
            "a comment header that never ends, to the end of the file",
            [&id_page[..], &endless_comment[..50 * 283]].concat(),
        ),
        (
            "a comment header that never ends, past the page cap",
            [&id_page[..], &endless_comment].concat(),
        ),
        ("no audio pages", vorbis.clone()),
        (
            "zeros, then a page whose header straddles the window's end",
            straddling(&vorbis, &noise(500)),
        ),
        (
            "zeros, then another page whose header straddles the window's end",
            straddling(&vorbis, &[7; 500]),
        ),
        (
            "a page of no segments, then junk",
            [&vorbis[..], &ogg_page(0, 2, &[], &[]), &noise(1000)].concat(),
        ),
        (
            "pages of no segments",
            [vorbis.clone(), ogg_page(0, 2, &[], &[]), ogg_page(0, 3, &[], &[])].concat(),
        ),
        ("an audio page cut short", [&vorbis[..], &audio_page[..100]].concat()),
        (
            "Speex",
            [
                ogg_page(0x02, 0, &lacing(80), &[&b"Speex   "[..], &[0; 72]].concat()),
                audio_page.clone(),
            ]
            .concat(),
        ),
        (
            "FLAC in Ogg",
            [ogg_page(0x02, 0, &lacing(51), &[&b"\x7FFLAC"[..], &[0; 46]].concat()), audio_page]
                .concat(),
        ),
    ];
    for (name, bytes) in ogg_cases {
        cases.push((format!("Ogg: {name}"), bytes));
    }

    for (name, bytes) in &cases {
        assert_no_key(name, bytes);
    }
}

#[test]
fn truncated_files_are_safe() {
    for (name, bytes, headers) in whole_files() {
        assert!(checked(name, &bytes).unwrap().is_some(), "{name} whole has a key");
        for len in 0..headers {
            assert_no_key(&format!("{name} cut to {len} bytes, mid-header"), &bytes[..len]);
        }
        for len in headers..bytes.len() {
            // Cut in its audio it may have a key; it must still be safe.
            let _ = checked(&format!("{name} cut to {len} bytes"), &bytes[..len]);
        }
    }
}

#[test]
fn a_whole_file_reads_within_the_bound() {
    // Large regions read the most: the whole sample, and for MPEG and Ogg the window too.
    let tmp = tempfile::tempdir().unwrap();
    for (name, args) in FORMATS {
        let path = encoded(tmp.path(), name, args, 440.0);
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(checked(name, &bytes).unwrap(), Some(key(&path)), "{name}");
    }
}
