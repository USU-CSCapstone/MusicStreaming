//! The tags taggers append after the audio: ID3v1 (with the enhanced `TAG+` block before it),
//! APEv2 or APEv1, Lyrics3 v1 and v2, and an ID3v2 tag with a footer, in any order.

use super::source::{Miss, Source};
use super::synchsafe;

/// An ID3v1 tag's length.
const ID3V1_LEN: u64 = 128;

/// The enhanced `TAG+` block's length, which sits straight before an ID3v1 tag.
const ID3V1_EXTENDED_LEN: u64 = 227;

/// An APE tag's footer, and its header when it has one.
const APE_FOOTER_LEN: u64 = 32;

/// The most lyrics a Lyrics3 v1 block holds, between `LYRICSBEGIN` and `LYRICSEND`.
const LYRICS3V1_MAX: u64 = 5100;

/// Where the tags at the end of a file whose content ends at `end` begin: `end` when there are
/// none. Each tag found is taken off, and the end searched again for another, until none is
/// found. A tag whose own sizes do not hold together gives no key.
pub(super) fn start(source: &mut Source, mut end: u64) -> Result<u64, Miss> {
    loop {
        let before = end;
        end = id3v1(source, end)?;
        end = ape(source, end)?;
        end = lyrics3v2(source, end)?;
        end = lyrics3v1(source, end)?;
        end = id3v2_footer(source, end)?;
        if end == before {
            return Ok(end);
        }
    }
}

/// `end` less an ID3v1 tag ending there, and the `TAG+` block before it.
fn id3v1(source: &mut Source, end: u64) -> Result<u64, Miss> {
    let Some(at) = end.checked_sub(ID3V1_LEN) else { return Ok(end) };
    if !has(source, at, b"TAG")? {
        return Ok(end);
    }
    match at.checked_sub(ID3V1_EXTENDED_LEN) {
        Some(extended) if has(source, extended, b"TAG+")? => Ok(extended),
        _ => Ok(at),
    }
}

/// `end` less an APE tag whose footer ends there, and its header when its flags say it has one.
fn ape(source: &mut Source, end: u64) -> Result<u64, Miss> {
    let Some(at) = end.checked_sub(APE_FOOTER_LEN) else { return Ok(end) };
    let mut footer = [0u8; APE_FOOTER_LEN as usize];
    source.header(at, &mut footer)?;
    if &footer[0..8] != b"APETAGEX" {
        return Ok(end);
    }
    // The size counts the items and the footer, not the header.
    let size = u64::from(u32::from_le_bytes([footer[12], footer[13], footer[14], footer[15]]));
    let flags = u32::from_le_bytes([footer[20], footer[21], footer[22], footer[23]]);
    let header = if flags & 1 << 31 == 0 { 0 } else { APE_FOOTER_LEN };
    if size < APE_FOOTER_LEN {
        return Err(Miss::NoKey);
    }
    end.checked_sub(size).and_then(|start| start.checked_sub(header)).ok_or(Miss::NoKey)
}

/// `end` less a Lyrics3 v2 block ending there: `LYRICSBEGIN`, its fields, their length in six
/// digits, and `LYRICS200`.
fn lyrics3v2(source: &mut Source, end: u64) -> Result<u64, Miss> {
    let Some(at) = end.checked_sub(15) else { return Ok(end) };
    let mut trailer = [0u8; 15];
    source.header(at, &mut trailer)?;
    if &trailer[6..15] != b"LYRICS200" {
        return Ok(end);
    }
    let size = trailer[..6].iter().try_fold(0u64, |size, &digit| {
        digit.is_ascii_digit().then(|| size * 10 + u64::from(digit - b'0'))
    });
    let start = size.and_then(|size| at.checked_sub(size)).ok_or(Miss::NoKey)?;
    if has(source, start, b"LYRICSBEGIN")? { Ok(start) } else { Err(Miss::NoKey) }
}

/// `end` less a Lyrics3 v1 block ending there: `LYRICSBEGIN`, at most 5100 bytes of lyrics, and
/// `LYRICSEND`. Its start is the last `LYRICSBEGIN` within reach.
fn lyrics3v1(source: &mut Source, end: u64) -> Result<u64, Miss> {
    const BEGIN: &[u8] = b"LYRICSBEGIN";
    let Some(at) = end.checked_sub(9) else { return Ok(end) };
    if !has(source, at, b"LYRICSEND")? {
        return Ok(end);
    }
    let reach = at.min(LYRICS3V1_MAX + 11);
    let from = at - reach;
    let mut block = vec![0u8; usize::try_from(reach).map_err(|_| Miss::NoKey)?];
    source.header(from, &mut block)?;
    let begin = block.windows(BEGIN.len()).rposition(|w| w == BEGIN).ok_or(Miss::NoKey)?;
    from.checked_add(u64::try_from(begin).map_err(|_| Miss::NoKey)?).ok_or(Miss::NoKey)
}

/// `end` less an ID3v2 tag whose footer (`3DI`) ends there.
fn id3v2_footer(source: &mut Source, end: u64) -> Result<u64, Miss> {
    let Some(at) = end.checked_sub(10) else { return Ok(end) };
    let mut footer = [0u8; 10];
    source.header(at, &mut footer)?;
    if &footer[0..3] != b"3DI" {
        return Ok(end);
    }
    let size = synchsafe(&footer[6..10]).ok_or(Miss::NoKey)?;
    at.checked_sub(size).and_then(|start| start.checked_sub(10)).ok_or(Miss::NoKey)
}

/// Whether the bytes at `at` are `magic`.
fn has(source: &mut Source, at: u64, magic: &[u8]) -> Result<bool, Miss> {
    let mut bytes = [0u8; 11];
    let bytes = bytes.get_mut(..magic.len()).ok_or(Miss::NoKey)?;
    if at.checked_add(bytes.len() as u64).is_none_or(|end| end > source.len()) {
        return Ok(false);
    }
    source.header(at, bytes)?;
    Ok(bytes == magic)
}
