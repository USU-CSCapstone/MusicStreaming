//! Fixtures: generated audio, tags and albums, an image, ffmpeg helpers, a library, the sidecar
//! stamp of a file without sidecars, a synchronous scan, and waits on the scanner.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

use globset::GlobSet;
use lofty::config::WriteOptions;
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::prelude::*;
use lofty::tag::{ItemKey, ItemValue, Tag, TagItem, TagType};

use super::{InspectStore, InspectTrack};
use crate::library::LibraryConfig;
use crate::queue::Scanner;
use crate::scan::{Disk, Files, Scan, ScanContext, ScanId, ScanOptions, Trigger, run_scan};
use crate::scope::Scope;
use crate::sidecar::{SidecarResolver, SidecarStamp};
use crate::store::Store;

/// Write a stereo 16-bit WAV of a sine at `hz` and `amplitude` lasting
/// `seconds`.
pub fn write_sine_wav(path: &Path, hz: f32, amplitude: f32, seconds: f32) {
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: 44_100,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut w = hound::WavWriter::create(path, spec).unwrap();
    let n = (seconds * spec.sample_rate as f32) as i64;
    for i in 0..n {
        let t = i as f32 / spec.sample_rate as f32;
        let v = (amplitude * (2.0 * std::f32::consts::PI * hz * t).sin() * i16::MAX as f32) as i16;
        w.write_sample(v).unwrap();
        w.write_sample(v).unwrap();
    }
    w.finalize().unwrap();
}

/// A tiny valid WAV: 0.2 s of quiet tone.
pub fn write_small_wav(path: &Path) {
    write_sine_wav(path, 440.0, 0.1, 0.2);
}

/// A 2x1 PNG, for sidecar art: not square, so a width and height swapped show.
pub const PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0xF4, 0x22, 0x7F,
    0x8A, 0x00, 0x00, 0x00, 0x0E, 0x49, 0x44, 0x41, 0x54, 0x78, 0xDA, 0x63, 0xF8, 0xCF, 0xC0, 0xF0,
    0x1F, 0x84, 0x01, 0x11, 0xF7, 0x03, 0xFD, 0xFE, 0xAD, 0xBB, 0x99, 0x00, 0x00, 0x00, 0x00, 0x49,
    0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
];

/// The sidecar stamp a scan gives any file that no sidecar or lyrics file applies to, worked
/// out in `dir`, which must hold no sidecar. Records made without a scan carry it so that a scan
/// finds them unchanged.
pub fn stamp_without_sidecars(dir: &Path) -> SidecarStamp {
    let audio = dir.join("track.flac");
    SidecarResolver::new(dir, GlobSet::empty()).stamp(dir, &audio, &BTreeMap::new()).stamp
}

/// Give the WAV at `path` an ID3v2 tag holding `title`, `artist` and `album`, replacing the ID3v2
/// tag it had.
pub fn tag_wav(path: &Path, title: &str, artist: &str, album: &str) {
    let mut tag = Tag::new(TagType::Id3v2);
    tag.insert_text(ItemKey::TrackTitle, title.into());
    tag.insert_text(ItemKey::TrackArtist, artist.into());
    tag.insert_text(ItemKey::AlbumTitle, album.into());
    tag.save_to_path(path, WriteOptions::default()).unwrap();
}

/// Give the WAV at `path` an ID3v2 tag holding the text `items`, replacing the ID3v2 tag it had.
pub fn tag_wav_with(path: &Path, items: &[(ItemKey, &str)]) {
    text_tag(items).save_to_path(path, WriteOptions::default()).unwrap();
}

/// Give the WAV at `path` an ID3v2 tag holding `value` in the custom field `field`, a `TXXX`
/// frame, as a plugin writes a field of its own, replacing the ID3v2 tag it had.
pub fn tag_wav_with_field(path: &Path, field: &str, value: &str) {
    use lofty::TextEncoding;
    use lofty::id3::v2::{ExtendedTextFrame, Frame, Id3v2Tag};
    let mut tag = Id3v2Tag::new();
    tag.insert(Frame::UserText(ExtendedTextFrame::new(
        TextEncoding::UTF8,
        field.to_owned(),
        value.to_owned(),
    )));
    tag.save_to_path(path, WriteOptions::default()).unwrap();
}

/// Give the WAV at `path` an ID3v2 tag holding the text `items` and the PNG `art` as its front
/// cover, replacing the ID3v2 tag it had.
pub fn tag_wav_with_art(path: &Path, items: &[(ItemKey, &str)], art: &[u8]) {
    let mut tag = text_tag(items);
    let picture = Picture::unchecked(art.to_vec()).pic_type(PictureType::CoverFront);
    tag.push_picture(picture.mime_type(MimeType::Png).build());
    tag.save_to_path(path, WriteOptions::default()).unwrap();
}

/// Retag the file at `path` as a tagger would, in its format's own tag scheme: `title` as its
/// title, and `cover` as its front cover when given, replacing the tag of that scheme it had.
pub fn retag(path: &Path, title: &str, cover: Option<&[u8]>) {
    let scheme = lofty::read_from_path(path).unwrap().primary_tag_type();
    let mut tag = Tag::new(scheme);
    tag.insert_text(ItemKey::TrackTitle, title.into());
    if let Some(art) = cover {
        let picture = Picture::unchecked(art.to_vec()).pic_type(PictureType::CoverFront);
        tag.push_picture(picture.mime_type(MimeType::Png).build());
    }
    tag.save_to_path(path, WriteOptions::default()).unwrap();
}

/// Remove every tag lofty finds in the file at `path`.
pub fn strip_tags(path: &Path) {
    let schemes: Vec<TagType> =
        lofty::read_from_path(path).unwrap().tags().iter().map(Tag::tag_type).collect();
    for scheme in schemes {
        // lofty's `remove_from_path` opens the file read-only, and so fails to write it.
        let mut file = fs::OpenOptions::new().read(true).write(true).open(path).unwrap();
        scheme.remove_from(&mut file, WriteOptions::default()).unwrap();
    }
}

/// `len` bytes that do not compress, to stand in for an embedded cover.
pub fn noise(len: usize) -> Vec<u8> {
    let mut state = 0x9E37_79B9_7F4A_7C15u64;
    (0..len)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state.to_le_bytes()[0]
        })
        .collect()
}

/// An ID3v2 tag holding the text `items`.
fn text_tag(items: &[(ItemKey, &str)]) -> Tag {
    let mut tag = Tag::new(TagType::Id3v2);
    for (key, value) in items {
        tag.push(TagItem::new(*key, ItemValue::Text((*value).to_owned())));
    }
    tag
}

/// Write `n` small tagged WAVs to `root/artist/album`, named `01 - Track 1.wav` onwards and
/// titled `Track 1` onwards. Each track's tone is its own, by artist, album and track number, so
/// no two tracks, of one album or of two, share audio and so an audio key.
pub fn make_album(root: &Path, artist: &str, album: &str, n: usize) {
    for i in 1..=n {
        let p = root.join(artist).join(album).join(format!("{i:02} - Track {i}.wav"));
        // FNV-1a over the three, each field ended by a byte no name holds, into 200..2200 Hz.
        let mut hash = 0xcbf2_9ce4_8422_2325u64;
        let fields = [artist.as_bytes(), album.as_bytes(), &i.to_le_bytes()];
        for byte in fields.iter().flat_map(|f| f.iter().chain(&[0xff])) {
            hash = (hash ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3);
        }
        write_sine_wav(&p, 200.0 + (hash % 2000) as f32, 0.1, 0.2);
        tag_wav(&p, &format!("Track {i}"), artist, album);
    }
}

/// Library 1, with `root` as its one root and no excludes.
pub fn library(root: &Path) -> LibraryConfig {
    LibraryConfig { id: 1, roots: vec![root.to_path_buf()], excludes: Vec::new() }
}

/// Run one scan of `scopes` synchronously against `store`.
pub fn scan_once(
    store: &dyn Store,
    lib: &LibraryConfig,
    trigger: Trigger,
    scopes: Vec<Scope>,
) -> Scan {
    scan_through(store, lib, trigger, scopes, &Disk)
}

/// [`scan_once`], reaching files to key and test them through `files` (`crate::scan::Files`).
pub(super) fn scan_through(
    store: &dyn Store,
    lib: &LibraryConfig,
    trigger: Trigger,
    scopes: Vec<Scope>,
    files: &dyn Files,
) -> Scan {
    let options = ScanOptions::default();
    let mut scan = store.create_scan(lib.id, trigger, &scopes).unwrap();
    let shutdown = AtomicBool::new(false);
    let ctx = ScanContext { store, library: lib, shutdown: &shutdown, options: &options, files };
    run_scan(&ctx, &mut scan);
    scan
}

/// Run one manual scan of every root of `lib` synchronously against `store`.
pub fn scan_library(store: &dyn Store, lib: &LibraryConfig) -> Scan {
    scan_once(store, lib, Trigger::Manual, lib.roots.iter().map(Scope::root).collect())
}

/// The tracks of `lib` not marked missing, sorted by path.
pub(super) fn live(store: &dyn InspectStore, lib: &LibraryConfig) -> Vec<InspectTrack> {
    let mut v: Vec<InspectTrack> =
        store.inspect_tracks(lib.id).into_iter().filter(|t| !t.missing).collect();
    v.sort_by(|a, b| a.path.cmp(&b.path));
    v
}

/// Makes the store a scenario runs against, holding `lib`: library 1, as [`library`] makes it,
/// with every one of its roots. It takes the whole library because a scenario may give it more
/// than one root, and a store that keeps rows for them (SQLite) creates each here, as it can
/// place a path only under a root it holds. The library's excludes reach the scan through `lib`,
/// so the store need not keep them.
pub type Factory<S> = fn(&LibraryConfig) -> S;

/// Blocks until `condition` holds, failing the test with `what` after 30 seconds.
pub fn wait_until(what: &str, condition: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(30);
    while !condition() {
        assert!(Instant::now() < deadline, "{what}");
        std::thread::sleep(Duration::from_millis(1));
    }
}

/// Blocks until `scanner` is running the scan `id`, failing the test after 30 seconds.
pub(super) fn wait_until_running(scanner: &Scanner, id: ScanId) {
    let started = || scanner.running().is_some_and(|scan| scan.id == id);
    wait_until(&format!("scan {id} never started"), started);
}

/// Encode `wav` to `out` with the given ffmpeg codec arguments. Panics if ffmpeg is not on
/// `PATH`: the tests that encode need it.
pub fn encode(wav: &Path, out: &Path, args: &[&str]) {
    let status = Command::new("ffmpeg")
        .args(["-nostdin", "-v", "error", "-y", "-i"])
        .arg(wav)
        .args(args)
        .arg(out)
        .status()
        .expect("ffmpeg on PATH, which these tests need");
    assert!(status.success(), "ffmpeg failed encoding {}", out.display());
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio_key::audio_key;

    #[test]
    fn make_album_tracks_have_distinct_audio_keys() {
        let tmp = tempfile::tempdir().unwrap();
        make_album(tmp.path(), "A", "X", 3);
        make_album(tmp.path(), "B", "Y", 3);
        make_album(tmp.path(), "A", "Y", 3);
        let mut keys = Vec::new();
        for (artist, album) in [("A", "X"), ("B", "Y"), ("A", "Y")] {
            for i in 1..=3 {
                let p = tmp.path().join(artist).join(album).join(format!("{i:02} - Track {i}.wav"));
                keys.push(audio_key(&p).unwrap().expect("a WAV has an audio key"));
            }
        }
        for (i, key) in keys.iter().enumerate() {
            assert!(!keys[..i].contains(key), "track {i} shares an audio key");
        }
    }
}
