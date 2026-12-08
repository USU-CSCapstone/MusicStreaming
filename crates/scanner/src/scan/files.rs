//! The reads a scan makes of a file to key it and of a gone candidate's file to test it
//! (`design/identity.md` §1), through one seam, so a test can count them.

use std::fs;
use std::io;
use std::path::Path;

use crate::audio_key::{AudioKey, audio_key};

/// How a scan stats a key holder's file and reads files for their audio keys. The scan runs with
/// [`Disk`]; a test wraps it to count what a scan reads.
pub trait Files {
    /// What stands at `path` now, not following a symlink there.
    fn stat(&self, path: &Path) -> io::Result<fs::Metadata>;
    /// The audio key of the file at `path`, as [`audio_key`] makes it.
    fn audio_key(&self, path: &Path) -> io::Result<Option<AudioKey>>;
}

/// The filesystem itself.
pub struct Disk;

impl Files for Disk {
    fn stat(&self, path: &Path) -> io::Result<fs::Metadata> {
        fs::symlink_metadata(path)
    }

    fn audio_key(&self, path: &Path) -> io::Result<Option<AudioKey>> {
        audio_key(path)
    }
}
