//! The audio key: what binds a file to its track by its audio alone (`design/identity.md` §1).
//!
//! A tagger rewrites a file's tags and leaves its audio bytes alone, so the key is taken over
//! the audio region only, which each container's own locator finds: `flac`, `mp4`, `wav`,
//! `aiff`, `mpeg` (MP3 and ADTS, whose tail tags `tail` finds) and `ogg`. A FLAC that carries the
//! MD5 of its decoded audio is keyed by that MD5 and its region's length, reading no audio. An Ogg
//! file is keyed by its region's length and the page payloads of a sample from the region's
//! middle, so that renumbered pages change nothing, and an Opus file by its identification header
//! too. Any other file is keyed by its region's length and a sample from the region's middle. A
//! file whose region cannot be found has no key.
//!
//! Files are untrusted. Every size read from one is checked against the file's length, the
//! header reads are capped at [`HEADER_BUDGET`] bytes, the sample at [`SAMPLE_LEN`], and the
//! search for a frame or page boundary at [`SYNC_WINDOW`]. An Ogg file's header walk has its own
//! cap, in pages, since a cover makes its comment header span many, and its sample reads one page
//! more, so that the first page after the offset is always read whole. So a key costs at most
//! those whatever the file claims. lofty keeps its audio offsets to itself, so none of this goes
//! through it.

mod aiff;
mod flac;
mod mp4;
mod mpeg;
mod ogg;
mod source;
mod tail;
#[cfg(test)]
mod tests;
mod wav;

use std::io;
use std::path::Path;

use sha2::{Digest, Sha256};

use source::{Miss, Region, Source};

/// The recipe the key is computed by. A change to it changes the keys it gives, so tracks keyed
/// by an older one are keyed again.
pub const AUDIO_KEY_VERSION: u32 = 1;

/// The most audio bytes a key reads: the sample taken from the region's middle.
const SAMPLE_LEN: u64 = 64 * 1024;

/// The most bytes a key reads outside the sample and the sync window: ID3v2 and tail tag headers,
/// metadata block headers, chunk and atom headers, STREAMINFO, and an Ogg file's first packet
/// magic and `OpusHead`. A walk that would read more gives no key. Ogg page headers have their
/// own cap (`ogg::HEADER_PAGES`).
const HEADER_BUDGET: u64 = 32 * 1024;

/// How far a boundary is looked for: an MPEG or ADTS frame after the ID3v2 tags, and the first
/// whole Ogg page after the sample's offset, whose sample is read with this much more.
const SYNC_WINDOW: u64 = 32 * 1024;

/// The recipe tag of a key taken over a FLAC's STREAMINFO MD5.
const FLAC_MD5_RECIPE: &[u8] = b"jewelcase audio key 1: flac md5\0";

/// The recipe tag of a key taken over a sample of the audio region.
const SAMPLED_RECIPE: &[u8] = b"jewelcase audio key 1: sampled\0";

/// The recipe tag of a key taken over the page payloads of a sample of an Ogg Vorbis region.
const OGG_RECIPE: &[u8] = b"jewelcase audio key 1: ogg pages\0";

/// The recipe tag of a key taken over an Opus file's identification header and the page payloads
/// of a sample of its region.
const OPUS_RECIPE: &[u8] = b"jewelcase audio key 1: opus pages\0";

/// A file's audio key: the first 16 bytes of a SHA-256 over its audio, which a retag leaves as
/// it was.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct AudioKey([u8; 16]);

impl AudioKey {
    /// The key whose bytes are `bytes`, as a store holds them.
    pub const fn from_bytes(bytes: [u8; 16]) -> Self {
        Self(bytes)
    }

    /// The key's bytes.
    pub const fn as_bytes(&self) -> &[u8; 16] {
        &self.0
    }
}

/// The audio key of the file at `path`, by [`AUDIO_KEY_VERSION`]'s recipe. `None` when the file
/// is no container the key knows, or its audio region cannot be found; an error when the file
/// cannot be opened or read. Never panics. It reads at most 32 KiB of headers and either a 64 KiB
/// sample with a 32 KiB window to find a frame in (128 KiB in all), or, for Ogg, the headers of
/// at most 4,096 pages (282 bytes each) and a sample of 64 KiB, its 32 KiB window and one more
/// page of at most 65,307 bytes (about 1.3 MB in all).
pub fn audio_key(path: &Path) -> io::Result<Option<AudioKey>> {
    audio_key_from(&mut Source::open(path)?)
}

/// [`audio_key`] of what `source` reads.
fn audio_key_from(source: &mut Source) -> io::Result<Option<AudioKey>> {
    match key_of(source) {
        Ok(key) => Ok(Some(key)),
        Err(Miss::NoKey) => Ok(None),
        Err(Miss::Io(e)) => Err(e),
    }
}

/// What a key is taken over, once the region is found.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Basis {
    /// A FLAC's STREAMINFO MD5 of its decoded audio, and its audio region's length.
    FlacMd5 { md5: [u8; 16], len: u64 },
    /// A sample from the middle of the audio region.
    Sampled(Region),
    /// The page payloads of a sample from the middle of an Ogg file's audio pages, and for Opus
    /// its identification header packet, which holds the output gain a decoder applies.
    OggPages { region: Region, opus_head: Option<Vec<u8>> },
}

/// The key of the file `source` reads.
fn key_of(source: &mut Source) -> Result<AudioKey, Miss> {
    Ok(match locate(source)? {
        Basis::FlacMd5 { md5, len } => digest(FLAC_MD5_RECIPE, len, &[&md5]),
        Basis::Sampled(region) => {
            let sample = source.sample(region, SAMPLE_LEN)?;
            digest(SAMPLED_RECIPE, region.len, &[&sample])
        }
        Basis::OggPages { region, opus_head: None } => {
            let sample = ogg::sample(source, region)?;
            digest(OGG_RECIPE, region.len, &[&sample])
        }
        Basis::OggPages { region, opus_head: Some(head) } => {
            let sample = ogg::sample(source, region)?;
            let head_len = u64::try_from(head.len()).map_err(|_| Miss::NoKey)?.to_le_bytes();
            digest(OPUS_RECIPE, region.len, &[&head_len, &head, &sample])
        }
    })
}

/// Finds the audio region of the file `source` reads, by its leading magic bytes and not its
/// name. A FLAC, an MP3 or an ADTS stream may follow ID3v2 tags, as lofty reads them, and an MP3
/// or ADTS stream some junk too.
fn locate(source: &mut Source) -> Result<Basis, Miss> {
    let mut head = [0u8; 12];
    source.header(0, &mut head)?;
    if &head[4..8] == b"ftyp" {
        return mp4::locate(source).map(Basis::Sampled);
    }
    match (&head[0..4], &head[8..12]) {
        (b"RIFF", b"WAVE") => return wav::locate(source).map(Basis::Sampled),
        (b"FORM", b"AIFF" | b"AIFC") => return aiff::locate(source).map(Basis::Sampled),
        (b"OggS", _) => return ogg::locate(source),
        _ => {}
    }
    let start = id3v2_end(source, 0)?;
    if source.len().saturating_sub(start) >= 4 {
        let mut magic = [0u8; 4];
        source.header(start, &mut magic)?;
        if &magic == b"fLaC" {
            return flac::locate(source, start);
        }
    }
    mpeg::locate(source, start).map(Basis::Sampled)
}

/// Where the ID3v2 tags from `at` end, one after another: `at` when there are none.
fn id3v2_end(source: &mut Source, mut at: u64) -> Result<u64, Miss> {
    loop {
        if source.len().saturating_sub(at) < 10 {
            return Ok(at);
        }
        let mut header = [0u8; 10];
        source.header(at, &mut header)?;
        if &header[0..3] != b"ID3" {
            return Ok(at);
        }
        let size = synchsafe(&header[6..10]).ok_or(Miss::NoKey)?;
        let footer = if header[5] & 0x10 == 0 { 0 } else { 10 };
        let end = at.checked_add(size).and_then(|end| end.checked_add(10 + footer));
        at = end.filter(|&end| end <= source.len()).ok_or(Miss::NoKey)?;
    }
}

/// An ID3v2 size: four bytes of seven bits each, the high bit always clear.
fn synchsafe(bytes: &[u8]) -> Option<u64> {
    bytes.iter().try_fold(0u64, |size, &byte| {
        if byte & 0x80 == 0 { Some(size << 7 | u64::from(byte)) } else { None }
    })
}

/// The key over `recipe`, the region's length `len`, and `parts`: the MD5, or the sample and
/// what goes with it.
fn digest(recipe: &[u8], len: u64, parts: &[&[u8]]) -> AudioKey {
    let mut hash = Sha256::new().chain_update(recipe).chain_update(len.to_le_bytes());
    for part in parts {
        hash.update(part);
    }
    let mut key = [0u8; 16];
    key.copy_from_slice(&hash.finalize()[..16]);
    AudioKey(key)
}
