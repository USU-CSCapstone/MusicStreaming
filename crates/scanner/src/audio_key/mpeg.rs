//! MPEG audio Layer III (MP3) and ADTS (raw AAC): from the first frame to the tail tags.

use super::SYNC_WINDOW;
use super::source::{Miss, Region, Source};
use super::tail;

/// The bytes a frame header is read from: ADTS keeps its frame length in the sixth.
const HEADER_LEN: usize = 6;

/// MPEG-1 Layer III bitrates in kbit/s, by the header's bitrate index.
const MPEG1_BITRATES: [u64; 15] =
    [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];

/// MPEG-2 and 2.5 Layer III bitrates in kbit/s, by the header's bitrate index.
const MPEG2_BITRATES: [u64; 15] = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

/// The ADTS sampling frequency indexes that name a rate.
const ADTS_RATES: u8 = 13;

/// A frame header: the length of its frame, and what the header of the frame after it must
/// share with it (the sync, version, layer and sampling rate).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Frame {
    len: u64,
    shape: [u8; 2],
}

/// The region of the MP3 or ADTS stream whose ID3v2 tags end at `start`: from the first frame
/// within [`SYNC_WINDOW`] whose header is followed, at the length it gives, by a header of the
/// same shape or by the tail tags, to where the tail tags begin. A sync that has no such frame
/// after it is a false one, found in junk or in a frame's data, and the search goes on past it.
pub(super) fn locate(source: &mut Source, start: u64) -> Result<Region, Miss> {
    let end = tail::start(source, source.len())?;
    let span = end.checked_sub(start).ok_or(Miss::NoKey)?.min(SYNC_WINDOW);
    let window = source.span(start, span)?;
    for (i, head) in window.windows(HEADER_LEN).enumerate() {
        let Some(frame) = frame(head) else { continue };
        let at =
            start.checked_add(u64::try_from(i).map_err(|_| Miss::NoKey)?).ok_or(Miss::NoKey)?;
        let next = at.checked_add(frame.len).ok_or(Miss::NoKey)?;
        if next == end || followed(source, &window, start, next, end, frame)? {
            return source.region(at, end.checked_sub(at).ok_or(Miss::NoKey)?);
        }
    }
    Err(Miss::NoKey)
}

/// Whether a frame of `frame`'s shape starts at `next`, before `end`: read from `window`, which
/// starts at `start`, when it holds it, else from the file.
fn followed(
    source: &mut Source,
    window: &[u8],
    start: u64,
    next: u64,
    end: u64,
    frame: Frame,
) -> Result<bool, Miss> {
    if next.checked_add(HEADER_LEN as u64).is_none_or(|header_end| header_end > end) {
        return Ok(false);
    }
    let offset = usize::try_from(next - start).ok();
    let in_window = offset.and_then(|o| window.get(o..o.checked_add(HEADER_LEN)?));
    let after = match in_window {
        Some(bytes) => self::frame(bytes),
        None => {
            let mut bytes = [0u8; HEADER_LEN];
            source.header(next, &mut bytes)?;
            self::frame(&bytes)
        }
    };
    Ok(after.is_some_and(|after| after.shape == frame.shape))
}

/// The frame whose header starts `head`, when it is a valid MP3 or ADTS frame header. MPEG layers
/// I and II, which the scanner does not play, and free-format MP3, whose frames give no length,
/// are not.
fn frame(head: &[u8]) -> Option<Frame> {
    let &[0xFF, b1, b2, b3, b4, b5] = head else { return None };
    if b1 & 0xE0 != 0xE0 {
        return None;
    }
    // ADTS has a 12-bit sync and layer 0, which MPEG reserves.
    if b1 & 0x16 == 0x10 { adts(b1, b2, b3, b4, b5) } else { mp3(b1, b2) }
}

/// An MP3 frame header, from its second and third bytes.
fn mp3(b1: u8, b2: u8) -> Option<Frame> {
    let version = (b1 >> 3) & 3;
    let layer = (b1 >> 1) & 3;
    let bitrate = usize::from(b2 >> 4);
    let rate = usize::from((b2 >> 2) & 3);
    let padding = u64::from((b2 >> 1) & 1);
    if version == 1 || layer != 1 || bitrate == 0 || bitrate == 15 || rate == 3 {
        return None;
    }
    let (bitrates, rates, factor): (_, [u64; 3], u64) = match version {
        3 => (&MPEG1_BITRATES, [44_100, 48_000, 32_000], 144),
        2 => (&MPEG2_BITRATES, [22_050, 24_000, 16_000], 72),
        _ => (&MPEG2_BITRATES, [11_025, 12_000, 8_000], 72),
    };
    let len = factor * bitrates.get(bitrate)? * 1000 / rates.get(rate)? + padding;
    Some(Frame { len, shape: [b1 & 0xFE, b2 & 0x0C] })
}

/// An ADTS frame header, from its second to sixth bytes.
fn adts(b1: u8, b2: u8, b3: u8, b4: u8, b5: u8) -> Option<Frame> {
    if (b2 >> 2) & 0x0F >= ADTS_RATES {
        return None;
    }
    let len = u64::from(b3 & 3) << 11 | u64::from(b4) << 3 | u64::from(b5 >> 5);
    let header = if b1 & 1 == 1 { 7 } else { 9 };
    (len > header).then_some(Frame { len, shape: [b1, b2 & 0xFC] })
}
