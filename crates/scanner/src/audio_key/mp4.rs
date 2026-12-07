//! MP4: the payload of the one top-level `mdat` atom.

use super::source::{Miss, Region, Source};

/// The region of the MP4 `source` reads. Only the top-level atom headers are read: an atom's
/// 32-bit size, a 64-bit `largesize` when that size is 1, and the rest of the file when it is 0.
///
/// A fragmented file has no key: one with a `moof` or `sidx` atom, or a second `mdat`. Its first
/// `mdat` holds only the first fragment, which two different tracks can share. So the walk goes
/// on past the `mdat` to the end of the file, and ends early, keeping the region, only at a tail
/// that does not hold together as atoms.
pub(super) fn locate(source: &mut Source) -> Result<Region, Miss> {
    let mut pos = 0u64;
    let mut found: Option<Region> = None;
    loop {
        // A tail too short to hold an atom header holds no fragment.
        if let Some(region) = found
            && source.len().saturating_sub(pos) < 8
        {
            return Ok(region);
        }
        let mut header = [0u8; 8];
        source.header(pos, &mut header)?;
        let kind = &header[4..8];
        if kind == b"moof" || kind == b"sidx" || (kind == b"mdat" && found.is_some()) {
            return Err(Miss::NoKey);
        }
        let size = u32::from_be_bytes([header[0], header[1], header[2], header[3]]);
        let (header_len, size) = match size {
            0 => (8, source.len().checked_sub(pos).ok_or(Miss::NoKey)?),
            1 => {
                let mut large = [0u8; 8];
                source.header(pos.checked_add(8).ok_or(Miss::NoKey)?, &mut large)?;
                (16, u64::from_be_bytes(large))
            }
            n => (8, u64::from(n)),
        };
        let end = pos.checked_add(size).filter(|&end| size >= header_len && end <= source.len());
        let Some(end) = end else {
            // An atom that does not fit: before the `mdat` there is no region, after it the walk
            // can go no further.
            return found.ok_or(Miss::NoKey);
        };
        if kind == b"mdat" {
            let body = pos.checked_add(header_len).ok_or(Miss::NoKey)?;
            let payload = size.checked_sub(header_len).ok_or(Miss::NoKey)?;
            found = Some(source.region(body, payload)?);
        }
        pos = end;
    }
}
