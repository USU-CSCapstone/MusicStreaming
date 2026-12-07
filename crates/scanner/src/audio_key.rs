//! The audio key: what binds a file to its track by its audio alone (`design/identity.md` §1).
//!
//! A tagger rewrites a file's tags and leaves its audio bytes alone, so the key is taken over
//! the audio region only, which each container's own locator finds: `flac`, `mp4`, `wav` and
//! `aiff`. A FLAC that carries the MD5 of its decoded audio is keyed by that MD5 and its region's
//! length, reading no audio. Any other file is keyed by its region's length and a sample from the
//! region's middle. A file whose region cannot be found has no key.
//!
//! Files are untrusted. Every size read from one is checked against the file's length, the
//! header reads are capped at [`HEADER_BUDGET`] bytes, and the sample at [`SAMPLE_LEN`], so a key
//! costs at most the sample plus the budget whatever the file claims. lofty keeps its audio
//! offsets to itself, so none of this goes through it.

mod aiff;
mod flac;
mod mp4;
mod source;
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

/// The most bytes a key reads outside the sample: ID3v2 headers, metadata block headers, chunk
/// and atom headers, and STREAMINFO. A walk that would read more gives no key.
const HEADER_BUDGET: u64 = 32 * 1024;

/// The recipe tag of a key taken over a FLAC's STREAMINFO MD5.
const FLAC_MD5_RECIPE: &[u8] = b"jewelcase audio key 1: flac md5\0";

/// The recipe tag of a key taken over a sample of the audio region.
const SAMPLED_RECIPE: &[u8] = b"jewelcase audio key 1: sampled\0";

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
/// cannot be opened or read. Never panics, and reads at most a 64 KiB sample plus 32 KiB of
/// headers.
pub fn audio_key(path: &Path) -> io::Result<Option<AudioKey>> {
    let mut source = Source::open(path)?;
    match key_of(&mut source) {
        Ok(key) => Ok(Some(key)),
        Err(Miss::NoKey) => Ok(None),
        Err(Miss::Io(e)) => Err(e),
    }
}

/// What a key is taken over, once the region is found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Basis {
    /// A FLAC's STREAMINFO MD5 of its decoded audio, and its audio region's length.
    FlacMd5 { md5: [u8; 16], len: u64 },
    /// A sample from the middle of the audio region.
    Sampled(Region),
}

/// The key of the file `source` reads.
fn key_of(source: &mut Source) -> Result<AudioKey, Miss> {
    Ok(match locate(source)? {
        Basis::FlacMd5 { md5, len } => digest(FLAC_MD5_RECIPE, len, &md5),
        Basis::Sampled(region) => {
            let sample = source.sample(region, SAMPLE_LEN)?;
            digest(SAMPLED_RECIPE, region.len, &sample)
        }
    })
}

/// Finds the audio region of the file `source` reads, by its leading magic bytes and not its
/// name. A FLAC may follow an ID3v2 tag, as lofty reads it.
fn locate(source: &mut Source) -> Result<Basis, Miss> {
    let mut head = [0u8; 12];
    source.header(0, &mut head)?;
    if &head[4..8] == b"ftyp" {
        return mp4::locate(source).map(Basis::Sampled);
    }
    match (&head[0..4], &head[8..12]) {
        (b"RIFF", b"WAVE") => return wav::locate(source).map(Basis::Sampled),
        (b"FORM", b"AIFF" | b"AIFC") => return aiff::locate(source).map(Basis::Sampled),
        _ => {}
    }
    let start = id3v2_end(source, &head)?;
    let mut magic = [0u8; 4];
    source.header(start, &mut magic)?;
    if &magic == b"fLaC" { flac::locate(source, start) } else { Err(Miss::NoKey) }
}

/// Where the ID3v2 tag at the start of a file ends, given the file's first bytes `head`: 0 when
/// it starts with none.
fn id3v2_end(source: &Source, head: &[u8; 12]) -> Result<u64, Miss> {
    if &head[0..3] != b"ID3" {
        return Ok(0);
    }
    // The size is synchsafe: four bytes of seven bits each, the high bit always clear.
    let size = head[6..10].iter().try_fold(0u64, |size, &byte| {
        if byte & 0x80 == 0 { Some(size << 7 | u64::from(byte)) } else { None }
    });
    let size = size.ok_or(Miss::NoKey)?;
    let footer = if head[5] & 0x10 == 0 { 0 } else { 10 };
    let end = size.checked_add(10 + footer).ok_or(Miss::NoKey)?;
    if end > source.len() { Err(Miss::NoKey) } else { Ok(end) }
}

/// The key over `recipe`, the region's length `len`, and `body`: the MD5 or the sample.
fn digest(recipe: &[u8], len: u64, body: &[u8]) -> AudioKey {
    let hash =
        Sha256::new().chain_update(recipe).chain_update(len.to_le_bytes()).chain_update(body);
    let mut key = [0u8; 16];
    key.copy_from_slice(&hash.finalize()[..16]);
    AudioKey(key)
}
