//! Stage 4's search by content: the track a read file moved from, if any, among the tracks holding
//! its audio key whose files are gone (`design/identity.md` §1, "Candidates and 'gone'").

use std::cmp::Reverse;
use std::path::Path;

use super::file::Visit;
use super::files::Files;
use super::reconcile;
use crate::audio_key::AudioKey;
use crate::clock::system_time_ms;
use crate::confine::without_links_through;
use crate::discover::{Directory, check_root, gone};
use crate::store::{IndexedFile, KeyedTrack, StoreError};
use crate::tag_set::TagSet;
use crate::track::TrackRecord;

/// The track `record`'s file, one of `dir`'s, moved from, as a list of at most one for
/// [`crate::identity::identify`]: the best of the tracks of the library holding its audio key
/// whose files are gone ([`known_gone`], else [`is_gone`]), by [`best_first`]. `indexed` is what
/// the index holds at the file's path.
///
/// None when the file has no key, or the row at its path holds that key, which binds it by path
/// without asking the store. Otherwise the store is asked once ([`crate::Store::with_key`]), and
/// the holders are tested best first until one is gone, so a file whose key no other track holds
/// costs one seek, and a copy of a file left as it was one stat of that file. Neither the row at
/// the file's own path nor a track this scan has bound to another file ([`Visit::taken`]) is a
/// candidate: each track is taken once.
pub(super) fn moved_from(
    visit: &Visit<'_>,
    dir: &Directory,
    record: &TrackRecord,
    indexed: Option<&IndexedFile>,
) -> Result<Vec<KeyedTrack>, StoreError> {
    let ctx = visit.ctx;
    let Some(key) = record.audio_key else {
        return Ok(Vec::new());
    };
    if indexed.is_some_and(|ix| ix.audio_key == Some(key)) {
        return Ok(Vec::new());
    }
    let mut holders = ctx.store.with_key(ctx.library.id, key)?;
    holders.retain(|held| {
        indexed.is_none_or(|ix| ix.track_id != held.track_id) && !visit.taken(held.track_id)
    });
    let own = record.path.strip_prefix(&record.root).unwrap_or(&record.path);
    best_first(&mut holders, own, &record.tags, &record.display_title());
    let gone = |held: &KeyedTrack| known_gone(visit, dir, held) || is_gone(ctx.files, held, key);
    Ok(holders.into_iter().find(gone).into_iter().collect())
}

/// Orders the tracks `holders` holding a read file's key for a tie between several gone ones
/// (`design/identity.md` §1, "Binding order at stage 4"): first those whose album, disc, track
/// number and title are the file's, as `tags` and its display title `title` give them, then those
/// sharing more of their path with the file's, `own`, counted in whole components from the file
/// name up, each relative to its own root, then by ID, lowest first.
fn best_first(holders: &mut [KeyedTrack], own: &Path, tags: &TagSet, title: &str) {
    holders.sort_by_cached_key(|held| {
        let tagged_alike = held.album == tags.album
            && held.disc == tags.disc_number.unwrap_or(0)
            && held.track_number == tags.track_number
            && held.title == title;
        (Reverse(tagged_alike), Reverse(shared_tail(own, &held.path)), held.track_id)
    });
}

/// How many whole components `a` and `b` share at their ends: the file name, then each folder
/// above it.
fn shared_tail(a: &Path, b: &Path) -> usize {
    a.components().rev().zip(b.components().rev()).take_while(|(x, y)| x == y).count()
}

/// Whether the scan knows that the file of `held` is gone without a stat (`design/identity.md` §1,
/// "Candidates and 'gone'"): the batch in hand marks the track missing ([`Visit::marked`]); or its
/// file lay in `dir`, the folder being walked, whose listing lacks its name
/// ([`reconcile::lacks`]), and whose root answers, since that folder listed. Either way the store
/// holds the track missing once the batch is flushed, so it is gone as it would be had the batch
/// been flushed already.
///
/// A stat of its path could still find the file: on a filesystem that ignores case and keeps it
/// (exFAT, vfat, a CIFS share, ext4 with casefold), a Linux host resolves a name renamed by case
/// alone, `Album` to `album` or `A.flac` to `a.flac`, under its old case as well, and keeps that
/// case in the real path. The listing names the file in its new case alone, and that file is the
/// one being read.
fn known_gone(visit: &Visit<'_>, dir: &Directory, held: &KeyedTrack) -> bool {
    visit.marked(held.track_id) || unlisted_in(dir, held)
}

/// Whether the file of `held` lay in `dir`, the folder being walked, and its listing lacks the
/// file's name ([`reconcile::lacks`]). Another folder is not `dir` though it differ by case alone:
/// its tracks are known gone through the marks of its parent's reconcile.
fn unlisted_in(dir: &Directory, held: &KeyedTrack) -> bool {
    let path = held.root.join(&held.path);
    let name = path.file_name().and_then(|name| name.to_str());
    path.parent() == Some(dir.path.as_path())
        && name.is_some_and(|name| reconcile::lacks(dir, name))
}

/// Whether the file of `held`, a track holding `key`, is gone (`design/identity.md` §1): the
/// track is marked missing; or its root answers and nothing is at its path; or a file is there
/// that differs from the row in size or mtime and no longer holds `key`. A file at its path as the
/// row has it costs one stat; one that differs, a stat and a key read through `files`.
///
/// Nothing behind a symlink is read (`requirements/scanning.md` §5): a path with a link anywhere
/// below its root is refused before either read, as the walk skips it, and so counts as absent.
/// Both reads take the real path the check gives, and the check is made again before the key
/// read, so a folder swapped for a link in between is not followed either. The check resolves
/// real paths through `files` too.
///
/// A file that cannot be stat'ed or read for its key for any reason but its absence is not gone,
/// so nothing is taken from a track whose file may still be there, and neither is one under a
/// root that does not answer: an unmounted share is not a mass move.
fn is_gone(files: &dyn Files, held: &KeyedTrack, key: AudioKey) -> bool {
    if held.missing {
        return true;
    }
    let path = held.root.join(&held.path);
    let confined = || without_links_through(&held.root, &path, |at| files.canonicalize(at));
    let real = match confined() {
        Ok(real) => real,
        Err(e) if gone(&e) => return absent(held),
        Err(_) => return false,
    };
    match files.stat(&real) {
        // A file there means its root answers.
        Ok(meta) if meta.is_file() => {
            let mtime_ms = meta.modified().map(system_time_ms).unwrap_or(0);
            let changed = meta.len() != held.size || mtime_ms != held.mtime_ms;
            let still = || confined().is_ok_and(|again| again == real);
            changed && still() && files.audio_key(&real).is_ok_and(|now| now != Some(key))
        }
        // A folder or a link stands where its file was, which the walk does not read as it.
        Ok(_) => absent(held),
        Err(e) if gone(&e) => absent(held),
        Err(_) => false,
    }
}

/// Whether `held`'s file, which nothing at its stored path stands for, is gone: when its root
/// answers, and its stored path names its file. A path the store holds is text, any sequence that
/// was not UTF-8 replaced ([`std::ffi::OsStr::to_string_lossy`]), so a path holding the
/// replacement character may name a file other than its own, and a track present at one is never
/// gone by absence.
fn absent(held: &KeyedTrack) -> bool {
    !lossy(&held.path) && check_root(&held.root).is_ok()
}

/// Whether `path` may have lost a name that was not UTF-8 on its way into the store.
fn lossy(path: &Path) -> bool {
    path.to_str().is_none_or(|text| text.contains(char::REPLACEMENT_CHARACTER))
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::collections::{BTreeMap, BTreeSet};
    use std::fs;
    use std::io;
    use std::path::PathBuf;
    use std::time::{Duration, SystemTime};

    use super::*;
    use crate::discover::FileStat;
    use crate::scan::files::Disk;
    use crate::track::TrackId;

    fn key(byte: u8) -> AudioKey {
        AudioKey::from_bytes([byte; 16])
    }

    /// Track `id` holding a key at `path` under `root`, present, with `size` and `mtime_ms`.
    fn held(id: TrackId, root: &Path, path: &str, size: u64, mtime_ms: u64) -> KeyedTrack {
        KeyedTrack {
            track_id: id,
            root: root.to_path_buf(),
            path: PathBuf::from(path),
            size,
            mtime_ms,
            missing: false,
            album: None,
            disc: 0,
            track_number: None,
            title: String::new(),
        }
    }

    /// [`Disk`], counting stats and key reads, and giving `key_now` for every file.
    struct Keyed {
        key_now: io::Result<Option<AudioKey>>,
        stats: Cell<usize>,
        reads: Cell<usize>,
    }

    impl Files for Keyed {
        fn stat(&self, path: &Path) -> io::Result<fs::Metadata> {
            self.stats.set(self.stats.get() + 1);
            Disk.stat(path)
        }
        fn canonicalize(&self, path: &Path) -> io::Result<PathBuf> {
            Disk.canonicalize(path)
        }
        fn audio_key(&self, _: &Path) -> io::Result<Option<AudioKey>> {
            self.reads.set(self.reads.get() + 1);
            match &self.key_now {
                Ok(k) => Ok(*k),
                Err(e) => Err(io::Error::new(e.kind(), "read failed")),
            }
        }
    }

    fn keyed(key_now: io::Result<Option<AudioKey>>) -> Keyed {
        Keyed { key_now, stats: Cell::new(0), reads: Cell::new(0) }
    }

    /// A root holding `a.wav`, written with 3 bytes at mtime 1,000 s, and the row for it.
    fn rooted() -> (tempfile::TempDir, KeyedTrack) {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("a.wav");
        fs::write(&file, b"abc").unwrap();
        let at = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000);
        fs::File::options().write(true).open(&file).unwrap().set_modified(at).unwrap();
        let row = held(1, tmp.path(), "a.wav", 3, 1_000_000);
        (tmp, row)
    }

    #[test]
    fn a_missing_track_is_gone_without_a_stat() {
        let mut row = held(1, Path::new("/nowhere"), "a.wav", 1, 1);
        row.missing = true;
        let files = keyed(Ok(None));
        assert!(is_gone(&files, &row, key(1)));
        assert_eq!((files.stats.get(), files.reads.get()), (0, 0));
    }

    #[test]
    fn a_file_as_the_row_has_it_is_not_gone_and_not_read() {
        let (_tmp, row) = rooted();
        let files = keyed(Ok(Some(key(2))));
        assert!(!is_gone(&files, &row, key(1)));
        assert_eq!((files.stats.get(), files.reads.get()), (1, 0));
    }

    #[test]
    fn a_changed_file_is_gone_only_once_its_key_is_not_the_tracks() {
        let (_tmp, mut row) = rooted();
        row.size = 4;
        assert!(!is_gone(&keyed(Ok(Some(key(1)))), &row, key(1)), "retagged in place");
        assert!(is_gone(&keyed(Ok(Some(key(2)))), &row, key(1)), "other audio there now");
        assert!(is_gone(&keyed(Ok(None)), &row, key(1)), "audio with no key there now");
        let failed = keyed(Err(io::Error::other("I/O error")));
        assert!(!is_gone(&failed, &row, key(1)), "a file that cannot be read may be the track's");
    }

    #[test]
    fn an_absent_file_is_gone_only_under_a_root_that_answers() {
        let (tmp, _) = rooted();
        let away = held(1, tmp.path(), "b.wav", 3, 1_000_000);
        assert!(is_gone(&Disk, &away, key(1)));
        let empty = tempfile::tempdir().unwrap();
        let unmounted = held(1, empty.path(), "a.wav", 3, 1_000_000);
        assert!(!is_gone(&Disk, &unmounted, key(1)), "an empty root does not answer");
        let unreachable = held(1, &tmp.path().join("no root"), "a.wav", 3, 1_000_000);
        assert!(!is_gone(&Disk, &unreachable, key(1)));
    }

    /// A stored path that lost a name that was not UTF-8 names no file, so its track is not gone
    /// by absence, though a missing one still is.
    #[test]
    fn a_lossy_path_is_never_gone_by_absence() {
        let (tmp, _) = rooted();
        let mut lost = held(1, tmp.path(), "caf\u{FFFD}.wav", 3, 1_000_000);
        assert!(!is_gone(&Disk, &lost, key(1)));
        lost.missing = true;
        assert!(is_gone(&Disk, &lost, key(1)));
        assert!(lossy(Path::new("A/\u{FFFD}/b.wav")));
        assert!(!lossy(Path::new("A/café/b.wav")));
    }

    /// A holder lies in the folder walked only where its root and path name that folder, case and
    /// all, and that folder's listing lacks it only where it does not name its file.
    #[test]
    fn only_the_folder_walked_lacks_a_holder() {
        let listing = Directory {
            path: PathBuf::from("/m/P"),
            listed: true,
            candidates: Vec::new(),
            files: BTreeMap::from([("song.wav".into(), FileStat { size: 1, mtime_ms: 1 })]),
            folders: BTreeSet::new(),
            skipped_links: Vec::new(),
            unreadable: Vec::new(),
        };
        let (m, n) = (Path::new("/m"), Path::new("/n"));
        assert!(unlisted_in(&listing, &held(1, m, "P/Song.wav", 1, 1)));
        assert!(!unlisted_in(&listing, &held(1, m, "P/song.wav", 1, 1)), "listed");
        assert!(!unlisted_in(&listing, &held(1, m, "p/Song.wav", 1, 1)), "another folder");
        assert!(!unlisted_in(&listing, &held(1, m, "P/Sub/Song.wav", 1, 1)), "a folder below");
        assert!(!unlisted_in(&listing, &held(1, n, "P/Song.wav", 1, 1)), "another root");
    }

    #[test]
    fn the_shared_tail_counts_whole_components() {
        assert_eq!(shared_tail(Path::new("Q/A/x.wav"), Path::new("P/A/x.wav")), 2);
        assert_eq!(shared_tail(Path::new("Q/A/x.wav"), Path::new("P/B/x.wav")), 1);
        assert_eq!(shared_tail(Path::new("Q/AA/x.wav"), Path::new("P/A/x.wav")), 1);
        assert_eq!(shared_tail(Path::new("x.wav"), Path::new("y.wav")), 0);
    }

    /// Tags that match beat a longer shared path, which beats a lower ID.
    #[test]
    fn holders_are_ordered_by_tags_then_path_then_id() {
        let root = Path::new("/m");
        let tags = TagSet { album: Some("X".into()), track_number: Some(1), ..TagSet::default() };
        let tagged = |id, path: &str| {
            let mut row = held(id, root, path, 1, 1);
            (row.album, row.track_number, row.title) = (Some("X".into()), Some(1), "One".into());
            row
        };
        let mut holders = vec![
            held(1, root, "Q/A/one.wav", 1, 1),
            tagged(5, "P/B/other.wav"),
            tagged(4, "P/A/one.wav"),
            tagged(3, "R/C/one.wav"),
            tagged(2, "S/C/one.wav"),
        ];
        best_first(&mut holders, Path::new("Q/A/one.wav"), &tags, "One");
        let order: Vec<TrackId> = holders.iter().map(|h| h.track_id).collect();
        assert_eq!(order, [4, 2, 3, 5, 1]);
    }
}
