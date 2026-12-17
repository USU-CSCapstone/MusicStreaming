//! A filesystem that ignores case and keeps it, as a Linux host mounts exFAT, vfat, a CIFS share or
//! ext4 with casefold, stood in for through a scan's [`Files`] on any host.

use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

use crate::audio_key::AudioKey;
use crate::scan::{Disk, Files};

/// [`Disk`], but each name on a path is found whatever its case, and a real path keeps the case it
/// was asked for, as glibc's `realpath` does on such a mount. So a file renamed by case alone is
/// found at its old path too, the same file. The walk lists each name as it is on disk.
pub(super) struct Casefold;

impl Files for Casefold {
    fn stat(&self, path: &Path) -> io::Result<fs::Metadata> {
        Disk.stat(&on_disk(path)?)
    }

    fn canonicalize(&self, path: &Path) -> io::Result<PathBuf> {
        Ok(recased(&Disk.canonicalize(&on_disk(path)?)?, path))
    }

    fn audio_key(&self, path: &Path) -> io::Result<Option<AudioKey>> {
        Disk.audio_key(&on_disk(path)?)
    }
}

/// `path` with each name not on disk as it is replaced by one its folder lists that differs from
/// it by case alone. `NotFound` where there is none.
fn on_disk(path: &Path) -> io::Result<PathBuf> {
    let mut found = PathBuf::new();
    for part in path.components() {
        let Component::Normal(name) = part else {
            found.push(part);
            continue;
        };
        if fs::symlink_metadata(found.join(name)).is_ok() {
            found.push(name);
            continue;
        }
        let mut listed = fs::read_dir(&found)?.filter_map(Result::ok).map(|e| e.file_name());
        let name = listed.find(|listed| listed.eq_ignore_ascii_case(name));
        found.push(name.ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?);
    }
    Ok(found)
}

/// `real` with as many of its last names as it shares with `asked`, but for case, in the case
/// `asked` gives them.
fn recased(real: &Path, asked: &Path) -> PathBuf {
    let alike = |(r, a): &(Component, Component)| r.as_os_str().eq_ignore_ascii_case(a.as_os_str());
    let shared = real.components().rev().zip(asked.components().rev()).take_while(alike).count();
    let kept = real.components().count() - shared;
    let tail = asked.components().count() - shared;
    real.components().take(kept).chain(asked.components().skip(tail)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder renamed by case alone is found, and resolved, under its old case, through a link
    /// to the root as through none.
    #[test]
    fn a_name_is_found_whatever_its_case_and_keeps_the_case_asked() {
        let tmp = tempfile::tempdir().unwrap();
        let (real, root) = (tmp.path().join("real"), tmp.path().join("root"));
        fs::create_dir_all(real.join("album")).unwrap();
        fs::write(real.join("album/one.wav"), b"abc").unwrap();
        std::os::unix::fs::symlink(&real, &root).unwrap();

        let asked = root.join("Album/One.wav");
        assert_eq!(Casefold.stat(&asked).unwrap().len(), 3);
        let resolved = Casefold.canonicalize(&asked).unwrap();
        assert_eq!(resolved, real.canonicalize().unwrap().join("Album/One.wav"));
        let missing = Casefold.stat(&root.join("Albums/one.wav")).unwrap_err();
        assert_eq!(missing.kind(), io::ErrorKind::NotFound);
    }
}
