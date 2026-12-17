//! The file a key reads, with its reads bounded: headers against a budget, Ogg page headers by
//! the walk's page count, the sample and windows by their length, and all of them inside the
//! file.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;

use super::HEADER_BUDGET;

/// Why a key was not given: the file has none, or reading it failed.
#[derive(Debug)]
pub(super) enum Miss {
    /// The region could not be found: an unknown container, a structure that does not hold
    /// together, a size that overflows or reaches past the file, or a walk past the budget.
    NoKey,
    /// The file could not be read.
    Io(io::Error),
}

impl From<io::Error> for Miss {
    /// A file shorter than its own headers say has no key; any other failure is the read's.
    fn from(e: io::Error) -> Self {
        if e.kind() == io::ErrorKind::UnexpectedEof { Self::NoKey } else { Self::Io(e) }
    }
}

/// A file's audio region: `len` bytes from `start`, inside the file and never empty.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Region {
    pub start: u64,
    pub len: u64,
}

/// What a key reads from: a file, or in tests any bytes.
pub(super) trait Input: Read + Seek {}

impl<T: Read + Seek> Input for T {}

/// The bytes a key has read, by how, so tests can hold each to its own bound.
#[cfg(test)]
#[derive(Debug, Default, Clone, Copy)]
pub(super) struct Reads {
    /// Through [`Source::header`], against the budget.
    pub header: u64,
    /// Through [`Source::walk`]: Ogg page headers.
    pub walk: u64,
    /// Through [`Source::span`]: samples and windows.
    pub span: u64,
}

/// An open file and what is left of its header budget.
pub(super) struct Source {
    input: Box<dyn Input>,
    len: u64,
    budget: u64,
    #[cfg(test)]
    pub reads: Reads,
}

impl Source {
    /// Opens the file at `path` for reading.
    pub fn open(path: &Path) -> io::Result<Self> {
        let file = File::open(path)?;
        let len = file.metadata()?.len();
        Ok(Self::new(Box::new(file), len))
    }

    /// Reads `input`, which is `len` bytes long, with the whole header budget.
    pub fn new(input: Box<dyn Input>, len: u64) -> Self {
        Self {
            input,
            len,
            budget: HEADER_BUDGET,
            #[cfg(test)]
            reads: Reads::default(),
        }
    }

    /// The file's length when it was opened.
    pub fn len(&self) -> u64 {
        self.len
    }

    /// Fills `buf` with the header bytes at `at`, charging them to the budget. [`Miss::NoKey`]
    /// when they reach past the file or the budget.
    pub fn header(&mut self, at: u64, buf: &mut [u8]) -> Result<(), Miss> {
        let n = u64::try_from(buf.len()).map_err(|_| Miss::NoKey)?;
        let end = at.checked_add(n).ok_or(Miss::NoKey)?;
        if end > self.len || n > self.budget {
            return Err(Miss::NoKey);
        }
        self.budget -= n;
        #[cfg(test)]
        {
            self.reads.header += n;
        }
        self.read_at(at, buf)
    }

    /// Fills `buf` with the bytes at `at`, which must lie inside the file. Not charged to the
    /// budget: the Ogg page walk bounds these reads itself, by the pages it walks and a page
    /// header's length.
    pub fn walk(&mut self, at: u64, buf: &mut [u8]) -> Result<(), Miss> {
        let n = u64::try_from(buf.len()).map_err(|_| Miss::NoKey)?;
        if at.checked_add(n).is_none_or(|end| end > self.len) {
            return Err(Miss::NoKey);
        }
        #[cfg(test)]
        {
            self.reads.walk += n;
        }
        self.read_at(at, buf)
    }

    /// The region `len` bytes from `start`, when it is not empty and ends inside the file.
    pub fn region(&self, start: u64, len: u64) -> Result<Region, Miss> {
        let end = start.checked_add(len).ok_or(Miss::NoKey)?;
        if len == 0 || end > self.len { Err(Miss::NoKey) } else { Ok(Region { start, len }) }
    }

    /// The `max` bytes from the middle of `region`, or the whole region when it is shorter.
    pub fn sample(&mut self, region: Region, max: u64) -> Result<Vec<u8>, Miss> {
        let n = region.len.min(max);
        let skip = (region.len - n) / 2;
        let at = region.start.checked_add(skip).ok_or(Miss::NoKey)?;
        self.span(at, n)
    }

    /// The `len` bytes at `at`, which must lie inside the file. Not charged to the budget: the
    /// caller bounds `len` by a constant, the sample or the sync window.
    pub fn span(&mut self, at: u64, len: u64) -> Result<Vec<u8>, Miss> {
        let end = at.checked_add(len).ok_or(Miss::NoKey)?;
        if end > self.len {
            return Err(Miss::NoKey);
        }
        let mut buf = vec![0; usize::try_from(len).map_err(|_| Miss::NoKey)?];
        #[cfg(test)]
        {
            self.reads.span += len;
        }
        self.read_at(at, &mut buf)?;
        Ok(buf)
    }

    /// Fills `buf` with the bytes at `at`.
    fn read_at(&mut self, at: u64, buf: &mut [u8]) -> Result<(), Miss> {
        self.input.seek(SeekFrom::Start(at))?;
        self.input.read_exact(buf)?;
        Ok(())
    }
}
