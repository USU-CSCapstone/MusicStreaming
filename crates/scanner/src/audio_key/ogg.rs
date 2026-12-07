//! Ogg Vorbis and Ogg Opus: the pages after the header packets, to the end of the file.
//!
//! A retag rewrites the comment header, and with it the pages after it: their sequence numbers
//! and so their CRCs. The region's length counts whole pages, which a renumbering leaves the same
//! size, and the sample takes the page payloads only, so neither changes.

use super::source::{Miss, Region, Source};
use super::{Basis, SAMPLE_LEN, SYNC_WINDOW};

/// A page header's fixed part, before its segment table.
const PAGE_HEADER_LEN: usize = 27;

/// Where a page header holds its CRC.
const CRC_AT: usize = 22;

/// The longest identification header an Opus file can have: 19 bytes, and a channel mapping
/// table of at most 2 + 255.
const OPUS_HEAD_MAX: u64 = 19 + 2 + 255;

/// The longest page header: the fixed part and a segment table of 255 entries.
const MAX_PAGE_HEADER_LEN: u64 = PAGE_HEADER_LEN as u64 + 255;

/// The longest page: its header and 255 segments of 255 bytes.
const MAX_PAGE_LEN: u64 = MAX_PAGE_HEADER_LEN + 255 * 255;

/// The most pages the header walk reads the headers of, outside the shared budget, since a
/// comment packet holding a cover spans many. Taggers and muxers write the comment packet in
/// pages of 4 KiB (libogg, ffmpeg, mutagen) to 8 KiB (lofty), so 4,096 pages hold a comment packet
/// of 16 to 32 MB, a cover of 12 to 24 MB once base64 has grown it, and the walk reads at most
/// 4,096 page headers of [`MAX_PAGE_HEADER_LEN`] bytes, about 1.1 MB.
const HEADER_PAGES: u64 = 4096;

/// The most bytes the header walk reads outside the shared budget.
#[cfg(test)]
pub(super) const WALK_LIMIT: u64 = HEADER_PAGES * MAX_PAGE_HEADER_LEN;

/// How many bytes from the sample's offset the sample's pages are payloads within. A page starts
/// within [`MAX_PAGE_LEN`] of the offset, well inside this.
const SAMPLE_WINDOW: u64 = SAMPLE_LEN + SYNC_WINDOW;

/// The bytes a sample reads: its window, and one page more, so the first page in the window,
/// whose CRC is checked whole, always ends inside what was read.
pub(super) const SAMPLE_SPAN: u64 = SAMPLE_WINDOW + MAX_PAGE_LEN;

/// The region of the Ogg file `source` reads: from the page after the one its last header packet
/// ends in, 3 for Vorbis and 2 for Opus, to the end of the file. Only the page headers are read,
/// at most [`HEADER_PAGES`] of them, and of the payloads only the first packet's: its first 8
/// bytes, to tell the codec, and all of it for Opus. Other codecs, a header page of another
/// stream, and header packets over more pages give no key.
pub(super) fn locate(source: &mut Source) -> Result<Basis, Miss> {
    let first = page_at(source, 0)?;
    let (headers, opus_head) = identify(source, &first)?;
    let mut packets = 0usize;
    let mut page = first.clone();
    let mut pages = 1u64;
    loop {
        if page.serial != first.serial {
            return Err(Miss::NoKey);
        }
        packets += page.lacing.iter().filter(|&&value| value < 255).count();
        let next = page.at.checked_add(page.len).ok_or(Miss::NoKey)?;
        if packets >= headers {
            let len = source.len().checked_sub(next).ok_or(Miss::NoKey)?;
            let region = source.region(next, len)?;
            return Ok(Basis::OggPages { region, opus_head });
        }
        pages += 1;
        if pages > HEADER_PAGES {
            return Err(Miss::NoKey);
        }
        page = page_at(source, next)?;
    }
}

/// The page payloads of a sample of `region`: from the first page at or after the sample's
/// offset, within a page's length of it, whose CRC checks, the payloads of it and the pages after
/// it, up to [`SAMPLE_LEN`] bytes and within [`SAMPLE_WINDOW`] of the offset. The offset is the
/// one a sample of the whole region would start at, so the pages are the same ones however the
/// pages before them were renumbered. The first page is read whole to check its CRC, even where
/// it ends past the window. A sample with no payload gives no key.
pub(super) fn sample(source: &mut Source, region: Region) -> Result<Vec<u8>, Miss> {
    let n = region.len.min(SAMPLE_LEN);
    let offset = region.start.checked_add((region.len - n) / 2).ok_or(Miss::NoKey)?;
    let end = region.start.checked_add(region.len).ok_or(Miss::NoKey)?;
    let span = end.checked_sub(offset).ok_or(Miss::NoKey)?.min(SAMPLE_SPAN);
    let read = source.span(offset, span)?;
    let cap = usize::try_from(SAMPLE_LEN).map_err(|_| Miss::NoKey)?;
    let clip = usize::try_from(span.min(SAMPLE_WINDOW)).map_err(|_| Miss::NoKey)?;

    // The first page's header must end inside the window, where its payload is taken from, and
    // the page must start within a page's length of the offset, as it does in a whole file.
    let checks = |i: usize| {
        let page = read.get(i..)?;
        let (header_len, len) = layout(page)?;
        if i.checked_add(header_len)? > clip {
            return None;
        }
        page.get(..len).filter(|page| crc_holds(page))
    };
    let reach = clip.min(usize::try_from(MAX_PAGE_LEN).map_err(|_| Miss::NoKey)?);
    let mut at = (0..reach).find(|&i| checks(i).is_some()).ok_or(Miss::NoKey)?;
    let window = read.get(..clip).ok_or(Miss::NoKey)?;
    let mut payload = Vec::with_capacity(cap.min(window.len()));
    while payload.len() < cap {
        let Some(page) = window.get(at..) else { break };
        let Some((header_len, len)) = layout(page) else { break };
        let body = page.get(header_len..len.min(page.len())).unwrap_or_default();
        let take = body.len().min(cap - payload.len());
        payload.extend_from_slice(body.get(..take).unwrap_or_default());
        let Some(next) = at.checked_add(len) else { break };
        at = next;
    }
    // Pages with no payload say nothing of the audio.
    if payload.is_empty() { Err(Miss::NoKey) } else { Ok(payload) }
}

/// A page header, as the header walk reads it.
#[derive(Debug, Clone)]
struct Page {
    /// Where the page starts.
    at: u64,
    serial: u32,
    lacing: Vec<u8>,
    /// The whole page's length: header, segment table and payload.
    len: u64,
}

impl Page {
    /// Where the page's payload starts.
    fn payload(&self) -> Option<u64> {
        self.at.checked_add(u64::try_from(PAGE_HEADER_LEN + self.lacing.len()).ok()?)
    }
}

/// The header of the page at `at`, read outside the budget: the walk bounds it by pages.
fn page_at(source: &mut Source, at: u64) -> Result<Page, Miss> {
    let mut header = [0u8; PAGE_HEADER_LEN];
    source.walk(at, &mut header)?;
    if &header[0..4] != b"OggS" || header[4] != 0 {
        return Err(Miss::NoKey);
    }
    let serial = u32::from_le_bytes([header[14], header[15], header[16], header[17]]);
    let mut lacing = vec![0u8; usize::from(header[26])];
    let table = at.checked_add(PAGE_HEADER_LEN as u64).ok_or(Miss::NoKey)?;
    source.walk(table, &mut lacing)?;
    let payload: u64 = lacing.iter().map(|&value| u64::from(value)).sum();
    let len = u64::try_from(PAGE_HEADER_LEN + lacing.len()).map_err(|_| Miss::NoKey)? + payload;
    Ok(Page { at, serial, lacing, len })
}

/// How many header packets the stream whose first page is `first` has, and for Opus its
/// identification header, read from the first packet: Vorbis's starts `\x01vorbis`, Opus's
/// `OpusHead`. The first packet ends on the first page in both.
fn identify(source: &mut Source, first: &Page) -> Result<(usize, Option<Vec<u8>>), Miss> {
    let ends = first.lacing.iter().position(|&value| value < 255).ok_or(Miss::NoKey)?;
    let packet: u64 = first.lacing[..=ends].iter().map(|&value| u64::from(value)).sum();
    let at = first.payload().ok_or(Miss::NoKey)?;
    if packet < 8 {
        return Err(Miss::NoKey);
    }
    let mut magic = [0u8; 8];
    source.header(at, &mut magic)?;
    if &magic[..7] == b"\x01vorbis" {
        Ok((3, None))
    } else if &magic == b"OpusHead" && (19..=OPUS_HEAD_MAX).contains(&packet) {
        let mut head = vec![0u8; usize::try_from(packet).map_err(|_| Miss::NoKey)?];
        source.header(at, &mut head)?;
        Ok((2, Some(head)))
    } else {
        Err(Miss::NoKey)
    }
}

/// The header and whole length of the page `bytes` starts with, when it starts with one whose
/// header `bytes` holds.
fn layout(bytes: &[u8]) -> Option<(usize, usize)> {
    let header = bytes.get(..PAGE_HEADER_LEN)?;
    if &header[0..4] != b"OggS" || header[4] != 0 {
        return None;
    }
    let header_len = PAGE_HEADER_LEN + usize::from(header[26]);
    let lacing = bytes.get(PAGE_HEADER_LEN..header_len)?;
    Some((header_len, header_len + lacing.iter().map(|&value| usize::from(value)).sum::<usize>()))
}

/// Whether the CRC in the whole page `page` is the page's.
fn crc_holds(page: &[u8]) -> bool {
    page.get(CRC_AT..CRC_AT + 4).is_some_and(|stored| stored == crc(page).to_le_bytes())
}

/// The Ogg CRC of the page `page`, taken with its CRC field as zeroes: CRC-32 with polynomial
/// `0x04C11DB7`, no reflection, starting at 0 and not inverted.
pub(super) fn crc(page: &[u8]) -> u32 {
    page.iter().enumerate().fold(0u32, |crc, (i, &byte)| {
        let byte = if (CRC_AT..CRC_AT + 4).contains(&i) { 0 } else { byte };
        let index = usize::from(crc.to_be_bytes()[0] ^ byte);
        crc << 8 ^ CRC_TABLE[index]
    })
}

/// The CRC's table, one entry per byte value.
const CRC_TABLE: [u32; 256] = {
    let mut table = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut r = (i as u32) << 24;
        let mut bit = 0;
        while bit < 8 {
            r = if r & 0x8000_0000 == 0 { r << 1 } else { r << 1 ^ 0x04C1_1DB7 };
            bit += 1;
        }
        table[i] = r;
        i += 1;
    }
    table
};
