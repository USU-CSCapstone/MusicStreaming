//! Scenarios for the analysis queue as a whole (`design/scanning.md` §12).

use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use jewelcase_ffmpeg::{Config, Ffmpeg};
use lofty::config::WriteOptions;
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::prelude::*;
use lofty::tag::{Tag, TagType};

use super::reanalysis::{modified, set_modified};
use super::{Factory, InspectStore, PNG, encode, library, scan_library, write_sine_wav};
use crate::analysis::Analyzer;
use crate::worker::Stop;

/// One pass analyzes every indexed track, judging a broken one, and the next finds nothing left:
/// a broken file is not decoded again. The good file's loudness is measured.
pub fn queue_drains_and_broken_files_do_not_repeat<S: InspectStore + 'static>(make: Factory<S>) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("lib");
    write_sine_wav(&root.join("ok.wav"), 440.0, 0.2, 0.5);
    fs::write(root.join("bad.mp3"), b"ID3\x03\x00\x00\x00\x00\x00\x00garbage garbage garbage")
        .unwrap();

    let lib = library(&root);
    let store = Arc::new(make(&lib));
    scan_library(store.as_ref(), &lib);
    // The garbage MP3 may or may not pass tag reading; make sure something
    // is indexed either way so analysis has work.
    let indexed = store.inspect_tracks(lib.id).len();
    assert!(indexed >= 1);

    let analyzer = Analyzer::new(Ffmpeg::new(Config::default()).unwrap(), store.clone());
    let first = analyzer.run_once(lib.id, 10, &Stop::never());
    assert_eq!(first.done + first.failed, indexed);
    assert!(first.done >= 1);
    let second = analyzer.run_once(lib.id, 10, &Stop::never());
    assert_eq!(second.done + second.failed, 0, "nothing left to do");
    let tracks = store.inspect_tracks(lib.id);
    assert!(tracks.into_iter().find(|t| t.path.ends_with("ok.wav")).unwrap().measured);
}

/// A track's audio revision is raised once for a file replaced by other audio, a re-encode at
/// another bitrate or another signal, and kept for a retag that grows the tags and embeds art (a
/// FLAC tagged in place, an M4A remuxed, an MP3 given a trailing ID3v1 tag) and for a FLAC
/// re-compressed at another level: its fingerprint is the same before and after. A first
/// analysis raises nothing.
pub fn replaced_audio_raises_the_revision_and_a_retag_keeps_it<S: InspectStore + 'static>(
    make: Factory<S>,
) {
    let tmp = tempfile::tempdir().unwrap();
    let (src, other) = (tmp.path().join("a.wav"), tmp.path().join("b.wav"));
    write_sine_wav(&src, 440.0, 0.5, 1.5);
    write_sine_wav(&other, 660.0, 0.5, 1.5);
    let root = tmp.path().join("lib");
    fs::create_dir_all(&root).unwrap();
    let file = |name: &str| root.join(name);
    let mp3 = ["-c:a", "libmp3lame", "-q:a", "2"];
    encode(&src, &file("retagged.flac"), &["-c:a", "flac"]);
    encode(&src, &file("remuxed.m4a"), &["-c:a", "aac", "-b:a", "256k"]);
    encode(&src, &file("trailing.mp3"), &mp3);
    encode(&src, &file("recompressed.flac"), &["-c:a", "flac"]);
    encode(&src, &file("reencoded.mp3"), &mp3);
    encode(&src, &file("replaced.flac"), &["-c:a", "flac"]);

    let lib = library(&root);
    let store = Arc::new(make(&lib));
    scan_library(store.as_ref(), &lib);
    let analyzer = Analyzer::new(Ffmpeg::new(Config::default()).unwrap(), store.clone());
    assert_eq!(analyzer.run_once(lib.id, 10, &Stop::never()).done, 6);
    let fingerprint = |name: &str| {
        let result = analyzer.analyze_file(&file(name), &Stop::never()).unwrap();
        result.audio_hash.expect("a fingerprint")
    };
    let names = [
        "recompressed.flac",
        "reencoded.mp3",
        "remuxed.m4a",
        "replaced.flac",
        "retagged.flac",
        "trailing.mp3",
    ];
    let before = names.map(fingerprint);
    let sizes = names.map(|name| fs::metadata(file(name)).unwrap().len());

    let (mut tag, art) = (Tag::new(TagType::VorbisComments), tagged_art());
    tag.insert_text(ItemKey::TrackTitle, "Retagged".into());
    tag.insert_text(ItemKey::Comment, "x".repeat(20_000));
    tag.push_picture(art.clone());
    tag.save_to_path(file("retagged.flac"), WriteOptions::default()).unwrap();
    remux_with_art(&file("remuxed.m4a"), &tmp.path().join("remuxed.m4a"), tmp.path());
    let mut id3v2 = Tag::new(TagType::Id3v2);
    id3v2.insert_text(ItemKey::TrackTitle, "Trailing".into());
    id3v2.push_picture(art);
    id3v2.save_to_path(file("trailing.mp3"), WriteOptions::default()).unwrap();
    let mut id3v1 = Tag::new(TagType::Id3v1);
    id3v1.insert_text(ItemKey::TrackTitle, "Trailing".into());
    id3v1.save_to_path(file("trailing.mp3"), WriteOptions::default()).unwrap();
    encode(&src, &file("recompressed.flac"), &["-c:a", "flac", "-compression_level", "0"]);
    encode(&src, &file("reencoded.mp3"), &["-c:a", "libmp3lame", "-b:a", "128k"]);
    encode(&other, &file("replaced.flac"), &["-c:a", "flac"]);
    for (name, size) in names.iter().zip(sizes) {
        // Every file changed by its size, its time, or both, as the scan sees it.
        let path = file(name);
        assert_ne!(fs::metadata(&path).unwrap().len(), size, "{name}'s size");
        set_modified(&path, modified(&path) + Duration::from_secs(5));
    }

    let after = names.map(fingerprint);
    let same: Vec<bool> = before.iter().zip(&after).map(|(b, a)| b == a).collect();
    assert_eq!(same, [true, false, true, false, true, true], "{names:?}");
    assert_eq!(scan_library(store.as_ref(), &lib).progress.updated, 6);
    // The three with the audio they had (the retag, the remux, the trailing tag) keep their
    // analysis, as a retag does; the others are analysed again.
    assert_eq!(analyzer.run_once(lib.id, 10, &Stop::never()).done, 3);
    let revisions: Vec<i64> = store.inspect_tracks(lib.id).iter().map(|t| t.audio_rev).collect();
    assert_eq!(revisions, [0, 1, 0, 1, 0, 0], "{names:?}");
}

/// [`PNG`] as a front cover.
fn tagged_art() -> Picture {
    let picture = Picture::unchecked(PNG.to_vec()).pic_type(PictureType::CoverFront);
    picture.mime_type(MimeType::Png).build()
}

/// Remuxes `path` without re-encoding, through `scratch` in `dir`, with a new title, a long
/// comment and [`PNG`] as its cover, its index moved to the front, as a tagger may.
fn remux_with_art(path: &Path, scratch: &Path, dir: &Path) {
    let cover = dir.join("cover.png");
    fs::write(&cover, PNG).unwrap();
    let comment = format!("comment={}", "x".repeat(20_000));
    let status = Command::new("ffmpeg")
        .args(["-nostdin", "-v", "error", "-y", "-i"])
        .arg(path)
        .arg("-i")
        .arg(&cover)
        .args(["-map", "0:a", "-map", "1", "-c", "copy", "-disposition:v", "attached_pic"])
        .args(["-metadata", "title=Remuxed", "-metadata", &comment])
        .args(["-movflags", "+faststart"])
        .arg(scratch)
        .status()
        .expect("ffmpeg on PATH, which these tests need");
    assert!(status.success(), "ffmpeg failed remuxing {}", path.display());
    fs::rename(scratch, path).unwrap();
}
