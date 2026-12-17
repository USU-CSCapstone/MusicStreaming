//! FLAC: the frames after the last metadata block, to the end of the file.

use super::Basis;
use super::source::{Miss, Source};

/// The STREAMINFO block's length, which the format fixes.
const STREAMINFO_LEN: u64 = 34;

/// Where the MD5 of the decoded audio sits in STREAMINFO.
const MD5_AT: usize = 18;

/// The block type no metadata block may have.
const INVALID_BLOCK: u8 = 127;

/// The basis of the FLAC whose `fLaC` marker is at `at`: its STREAMINFO MD5 and its region's
/// length when the MD5 is set, else its region to sample. Only the block headers and STREAMINFO
/// are read, never another block's body.
pub(super) fn locate(source: &mut Source, at: u64) -> Result<Basis, Miss> {
    let mut pos = at.checked_add(4).ok_or(Miss::NoKey)?;
    let (mut last, kind, len) = block_header(source, pos)?;
    // STREAMINFO comes first, always.
    if kind != 0 || len < STREAMINFO_LEN {
        return Err(Miss::NoKey);
    }
    let mut info = [0u8; STREAMINFO_LEN as usize];
    source.header(pos.checked_add(4).ok_or(Miss::NoKey)?, &mut info)?;
    let mut md5 = [0u8; 16];
    md5.copy_from_slice(&info[MD5_AT..]);

    pos = next_block(pos, len)?;
    while !last {
        let (is_last, kind, len) = block_header(source, pos)?;
        if kind == INVALID_BLOCK {
            return Err(Miss::NoKey);
        }
        last = is_last;
        pos = next_block(pos, len)?;
    }

    let region = source.region(pos, source.len().checked_sub(pos).ok_or(Miss::NoKey)?)?;
    if md5 == [0; 16] {
        // An encoder that did not work out the MD5 leaves it zero.
        Ok(Basis::Sampled(region))
    } else {
        Ok(Basis::FlacMd5 { md5, len: region.len })
    }
}

/// The metadata block header at `pos`: whether the block is the last, its type and its length.
fn block_header(source: &mut Source, pos: u64) -> Result<(bool, u8, u64), Miss> {
    let mut header = [0u8; 4];
    source.header(pos, &mut header)?;
    let len = u64::from(header[1]) << 16 | u64::from(header[2]) << 8 | u64::from(header[3]);
    Ok((header[0] & 0x80 != 0, header[0] & 0x7F, len))
}

/// Where the block after the one at `pos`, `len` bytes long, starts.
fn next_block(pos: u64, len: u64) -> Result<u64, Miss> {
    pos.checked_add(4).and_then(|p| p.checked_add(len)).ok_or(Miss::NoKey)
}
