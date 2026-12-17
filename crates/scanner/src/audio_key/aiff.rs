//! AIFF and AIFF-C: the sound data of the `SSND` chunk.

use super::source::{Miss, Region, Source};

/// The region of the AIFF `source` reads: the sound data of its first `SSND` chunk, which starts
/// the chunk's own offset field past the chunk's 8-byte offset and block size fields. Chunks are
/// walked from after the `FORM` header, each padded to an even length.
pub(super) fn locate(source: &mut Source) -> Result<Region, Miss> {
    let mut pos = 12u64;
    loop {
        let mut header = [0u8; 8];
        source.header(pos, &mut header)?;
        let size = u64::from(u32::from_be_bytes([header[4], header[5], header[6], header[7]]));
        let body = pos.checked_add(8).ok_or(Miss::NoKey)?;
        if &header[0..4] == b"SSND" {
            let mut fields = [0u8; 8];
            source.header(body, &mut fields)?;
            let offset =
                u64::from(u32::from_be_bytes([fields[0], fields[1], fields[2], fields[3]]));
            let skip = offset.checked_add(8).ok_or(Miss::NoKey)?;
            let len = size.checked_sub(skip).ok_or(Miss::NoKey)?;
            return source.region(body.checked_add(skip).ok_or(Miss::NoKey)?, len);
        }
        pos = body.checked_add(size + (size & 1)).ok_or(Miss::NoKey)?;
    }
}
