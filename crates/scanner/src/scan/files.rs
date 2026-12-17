//! The reads a scan makes of a file to key it and of a gone candidate's file to test it
//! (`design/identity.md` §1), through one seam, so a test can count them, or stand in for a
//! filesystem the host does not have.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use crate::audio_key::{AudioKey, audio_key};

/// How a scan stats a key holder's file, resolves its real path, and reads files for their audio
/// keys. The scan runs with [`Disk`]; a test wraps it to count what a scan reads.
pub trait Files {
    /// What stands at `path` now, not following a symlink there.
    fn stat(&self, path: &Path) -> io::Result<fs::Metadata>;
    /// The real path of `path`, every link on the way resolved, as [`fs::canonicalize`] gives it,
    /// for the check that no link stands below a holder's root ([`crate::without_links`]).
    fn canonicalize(&self, path: &Path) -> io::Result<PathBuf>;
    /// The audio key of the file at `path`, as [`audio_key`] makes it.
    fn audio_key(&self, path: &Path) -> io::Result<Option<AudioKey>>;
}

/// The filesystem itself.
pub struct Disk;

impl Files for Disk {
    fn stat(&self, path: &Path) -> io::Result<fs::Metadata> {
        fs::symlink_metadata(path)
    }

    fn canonicalize(&self, path: &Path) -> io::Result<PathBuf> {
        fs::canonicalize(path)
    }

    fn audio_key(&self, path: &Path) -> io::Result<Option<AudioKey>> {
        audio_key(path)
    }
}
