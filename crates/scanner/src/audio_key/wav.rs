//! WAV: the `data` chunk.

use super::source::{Miss, Region, Source};

/// The region of the WAV `source` reads: the body of its first `data` chunk. Chunks are walked
/// from after the `RIFF`/`WAVE` header, each padded to an even length.
pub(super) fn locate(source: &mut Source) -> Result<Region, Miss> {
    let mut pos = 12u64;
    loop {
        let mut header = [0u8; 8];
        source.header(pos, &mut header)?;
        let size = u64::from(u32::from_le_bytes([header[4], header[5], header[6], header[7]]));
        let body = pos.checked_add(8).ok_or(Miss::NoKey)?;
        if &header[0..4] == b"data" {
            return source.region(body, size);
        }
        pos = body.checked_add(size + (size & 1)).ok_or(Miss::NoKey)?;
    }
}
