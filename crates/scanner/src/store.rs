//! Persistence as the scanner sees it (`design/scanning.md` §1, §7).
//!
//! The scanner never opens SQLite. A scan hands the [`Store`] batches and asks it a handful of
//! questions. Analysis and placeholders are each given a narrower trait, [`AnalysisStore`] or
//! [`PlaceholderStore`], so a background job reaches only its own queue and results and the
//! [`ProblemLog`] it records problems in, and none of a scan's batches or questions. The server's
//! SQLite store implements them all.

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};

use crate::analysis::AnalysisResult;
use crate::audio_key::AudioKey;
use crate::confine::{not_a_file, without_links};
use crate::library::LibraryId;
use crate::problems::Problem;
use crate::scan::{Scan, Trigger};
use crate::scope::Scope;
use crate::sidecar::SidecarStamp;
use crate::tags::TagTypes;
use crate::track::{TrackId, TrackRecord};

/// What the store already knows about a file. Enough for the skip check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexedFile {
    pub track_id: TrackId,
    pub size: u64,
    pub mtime_ms: u64,
    pub missing: bool,
    /// The stamp of the sidecars it resolved when last read, so a sidecar added, changed or
    /// removed beside an unchanged file is noticed (`requirements/scanning.md` §7).
    pub sidecar_stamp: SidecarStamp,
    /// The generation of tag types it was last read with ([`crate::TagTypes::generation`]), so
    /// an unchanged file is read again for a type added since (`requirements/tags.md` §2).
    pub tags_generation: u32,
    /// Its audio key as last stored, if it had one.
    pub audio_key: Option<AudioKey>,
    /// The recipe version the stored key was made by ([`crate::AUDIO_KEY_VERSION`]); 0 for a track
    /// read before keys were stored.
    pub audio_key_version: u32,
}

/// What the index holds directly in one folder ([`Store::indexed_in`]), by name as the store
/// keeps it: UTF-8, with any invalid sequence replaced, as [`std::ffi::OsStr::to_string_lossy`]
/// gives it.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct IndexedFolder {
    /// The tracks whose files are directly in the folder, missing or not, by file name.
    pub files: HashMap<String, IndexedFile>,
    /// The name of each folder directly in it under which a track lies, at any depth.
    pub folders: Vec<String>,
}

impl IndexedFolder {
    /// Removes and returns what the index holds for the file at `path`, which lies directly in
    /// the folder, so [`IndexedFolder::files`] keeps only the tracks no listed file has taken.
    pub fn take(&mut self, path: &Path) -> Option<IndexedFile> {
        self.files.remove(path.file_name()?.to_string_lossy().as_ref())
    }
}

/// A track holding an audio key ([`Store::with_key`]): where its file was last found, what it was
/// then, and the tags a tie between several holders is broken on (`design/identity.md` §1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyedTrack {
    pub track_id: TrackId,
    /// The library root its file lies under, as the library's config names it.
    pub root: PathBuf,
    /// Its file's path relative to `root`.
    pub path: PathBuf,
    pub size: u64,
    pub mtime_ms: u64,
    pub missing: bool,
    /// The album title as the file was tagged.
    pub album: Option<String>,
    /// Its disc number, 0 when the file had none.
    pub disc: u32,
    pub track_number: Option<u32>,
    /// Its display title ([`TrackRecord::display_title`]).
    pub title: String,
}

/// The tags read again from an unchanged file whose track was read with an older generation of
/// tag types ([`IndexedFile::tags_generation`]). The file is as it was, so only its tags are
/// written, of every type, with the generation they were read with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TagsReread {
    pub track_id: TrackId,
    /// Its tag values by type, as [`crate::TagSet::tag_values`].
    pub tag_values: BTreeMap<String, Vec<String>>,
    /// The generation of tag types they were read with ([`crate::TagTypes::generation`]).
    pub tags_generation: u32,
}

/// A key read again from an unchanged file whose track holds one by an older recipe, or none. The
/// file is as it was, so only the key and its version are written.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rekey {
    pub track_id: TrackId,
    pub audio_key: Option<AudioKey>,
    /// [`crate::AUDIO_KEY_VERSION`], or 0 when the file could not be read for a key.
    pub audio_key_version: u32,
}

/// One transaction's worth of outcomes (`design/scanning.md` §7). An unchanged file is in none
/// of them, so a folder of unchanged files writes nothing.
#[derive(Debug, Default, Clone)]
pub struct Batch {
    /// New and updated tracks, written in this order. Before each is written, any other present
    /// track whose file is at its path goes missing where it stood, as one in `missing` does: the
    /// scan never names it, and its own file binds it again when the scan reaches it
    /// (`design/identity.md` §1). One naming a track that no longer exists is refused
    /// ([`Applied::refused`]).
    pub upserts: Vec<TrackRecord>,
    /// Unchanged files whose tags were read again for tag types added since their last read.
    pub rereads: Vec<TagsReread>,
    /// Unchanged files whose audio key was made by an older recipe, or not at all, and was made
    /// again.
    pub rekeys: Vec<Rekey>,
    /// Missing tracks whose files are back unchanged: clear the mark.
    pub returned: Vec<TrackId>,
    /// Tracks whose files their folder no longer lists, or under a folder its parent no longer
    /// lists: mark them missing.
    pub missing: Vec<TrackId>,
    pub problems: Vec<Problem>,
    /// Paths that scanned or listed successfully, or no longer exist: clear any problems
    /// recorded for them. Applied before `problems`, so a path in both keeps the problem this
    /// batch records.
    pub cleared: Vec<PathBuf>,
    /// Paths of files whose tags were read again: clear a problem saying the file could not be
    /// opened or its tags read ([`crate::problems::UNREAD`]), and leave any other, such as a
    /// background decode's verdict, which the analysis a reread keeps would never record again.
    pub cleared_unread: Vec<PathBuf>,
    /// The scan row to save in the same transaction, so its cursor and progress always agree
    /// with what the store holds. Its missing count is saved raised by the tracks the batch marks
    /// missing that were not already ([`Applied::missing`]).
    pub scan: Option<Scan>,
}

impl Batch {
    /// How many tracks and problems the batch writes, which is what sizes it.
    pub fn size(&self) -> usize {
        self.upserts.len()
            + self.rereads.len()
            + self.rekeys.len()
            + self.returned.len()
            + self.missing.len()
            + self.problems.len()
    }
}

/// What applying a [`Batch`] did that the scan goes on from ([`Store::apply`]).
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Applied {
    /// The tracks it marked missing that were not already: those in [`Batch::missing`], and those
    /// an upsert displaced from its path that the batch leaves missing, so a swap applied in one
    /// batch names none. The scan counts them, and takes one off the count again when it binds
    /// the track to a file at a new path (`design/scanning.md` §13).
    pub missing: Vec<TrackId>,
    /// The track IDs of upserts it refused, writing nothing for them, because no such track exists
    /// any longer: it was purged while the scan held it. An ID that is gone stays gone
    /// (`design/identity.md` §1). The index holds no row for the file, so the next scan reads it as
    /// new.
    pub refused: Vec<TrackId>,
}

/// A persistence failure. A scan that hits one suspends at its last persisted cursor, and a
/// background job backs off as `jobs` describes.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("store: {0}")]
pub struct StoreError(pub String);

/// A track the analysis queue handed out, with its file's size and mtime when it was picked,
/// which [`AnalysisStore::store_analysis`] checks before storing its result.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PickedTrack {
    pub id: TrackId,
    pub size: u64,
    pub mtime_ms: u64,
}

/// A library file as the store recorded it: one a background job decodes, which it reaches only
/// through [`FileToDecode::open`], or one the server serves.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileToDecode {
    /// The library root the file lies under.
    pub root: PathBuf,
    /// The file's path, under `root`.
    pub path: PathBuf,
}

impl FileToDecode {
    /// The real path to decode, once the file opens. Refused when a symlink sits below the root
    /// or the file is not a regular one (`confine`), and an error when the file is gone,
    /// out of reach, or not permitted.
    pub fn open(&self) -> io::Result<PathBuf> {
        let real = without_links(&self.root, &self.path)?;
        if !fs::metadata(&real)?.is_file() {
            return Err(not_a_file());
        }
        // Unlike a stat, an open fails on a file that may not be read, and NFS revalidates it.
        File::open(&real)?;
        Ok(real)
    }
}

/// Everything a scan and the queue need from persistence. Implementations are synchronous; the
/// scanner calls them from its own blocking threads. Every method of this trait and the narrower
/// ones below can fail with a [`StoreError`], which the caller handles, so a failure is never
/// mistaken for an answer.
pub trait Store: Send + Sync {
    // --- scans ---
    /// Persist a new scan of `scopes` in `library` under `trigger`, queued, and return it with
    /// the id the store assigned.
    fn create_scan(
        &self,
        library: LibraryId,
        trigger: Trigger,
        scopes: &[Scope],
    ) -> Result<Scan, StoreError>;
    /// Save `scan`'s state, cursor, progress and times over its row on its own, as a scan starts
    /// or ends or the queue cancels it. A flush saves the row with its batch ([`Batch::scan`]).
    fn update_scan(&self, scan: &Scan) -> Result<(), StoreError>;
    /// Scans left in `Running` or `Queued` by a previous process, for resume. A row that cannot
    /// be read is left out, so it does not stop the others resuming, and marked suspended, since
    /// it can never resume.
    fn interrupted_scans(&self, library: LibraryId) -> Result<Vec<Scan>, StoreError>;

    // --- files ---
    /// What the index holds directly in the folder `dir`, read in one pass however much lies
    /// below it; nothing when no root of `library` holds `dir`.
    fn indexed_in(&self, library: LibraryId, dir: &Path) -> Result<IndexedFolder, StoreError>;
    /// Every track of `library` holding audio key `key`, present and missing, in no particular
    /// order; never another library's, and none whose root is no longer one of `library`'s. A
    /// scan asks this once per file it reads, so it costs a seek, however large the library.
    fn with_key(&self, library: LibraryId, key: AudioKey) -> Result<Vec<KeyedTrack>, StoreError>;
    /// Apply one batch atomically, with the scan row it carries, and append its net effect to the
    /// change feed, and return the tracks it marked missing that were not already and the upserts
    /// it refused ([`Applied`]). Upserts are written in order, each displacing any other
    /// present track at its path ([`Batch::upserts`]). An upserted track keeps its analysis only
    /// while its file's size and mtime are unchanged. A track whose tags were read again keeps
    /// everything but its tags, and is in the feed only when they changed. Both record the
    /// generation of tag types they were read with. An error means nothing in the batch, its scan
    /// row included, was persisted.
    fn apply(&self, library: LibraryId, batch: Batch) -> Result<Applied, StoreError>;
    /// The paths with a recorded problem that `scope` reaches: under it, or for a Directory
    /// scope directly in it ([`Scope::contains_file`]).
    fn problems_under(&self, library: LibraryId, scope: &Scope)
    -> Result<Vec<PathBuf>, StoreError>;

    // --- tag types ---
    /// The tag types a scan reads: the built-in ones and those plugins added, with the store's
    /// generation of them, which rises whenever they change and never falls
    /// ([`TagTypes::with`]).
    fn tag_types(&self) -> Result<TagTypes, StoreError>;
}

/// Where a background job records what it made of a file it could not decode, and clears the
/// problem saying a file could not be opened once it opens (`jobs`). Each call stands alone,
/// outside any scan's batch.
pub trait ProblemLog: Send + Sync {
    /// Records `problem`, replacing any problem recorded for its path.
    fn record_problem(&self, library: LibraryId, problem: Problem) -> Result<(), StoreError>;
    /// Clears a problem saying the file at `path` could not be opened
    /// ([`crate::problems::UNOPENED`]), and leaves any other.
    fn clear_unopened(&self, library: LibraryId, path: &Path) -> Result<(), StoreError>;
}

/// The analysis queue and its results (`design/scanning.md` §12).
pub trait AnalysisStore: ProblemLog {
    /// Tracks whose results come from an analyzer older than `analyzer_version`, most useful
    /// first, each with its file. A track never analyzed is at version 0.
    fn next_unanalyzed(
        &self,
        library: LibraryId,
        analyzer_version: u32,
        limit: usize,
    ) -> Result<Vec<(PickedTrack, FileToDecode)>, StoreError>;
    /// Stores `result` on `track`, its loudness, waveform and fingerprint together, unless its
    /// file's size or mtime is no longer the one it was picked with. An empty fingerprint stores
    /// none and removes the one held, and the track still counts as analysed.
    fn store_analysis(
        &self,
        library: LibraryId,
        track: PickedTrack,
        result: AnalysisResult,
    ) -> Result<(), StoreError>;
}

/// The images still without a placeholder, and their placeholders (`crate::Placeholders`).
pub trait PlaceholderStore: ProblemLog {
    /// Images with no placeholder yet, by content hash, each with a file to decode it from.
    fn next_without_placeholder(
        &self,
        library: LibraryId,
        limit: usize,
    ) -> Result<Vec<(Vec<u8>, FileToDecode)>, StoreError>;
    /// Stores the placeholder of the image with content `hash`. Empty means it could not be
    /// decoded, so it is not tried again until its content changes.
    fn store_placeholder(
        &self,
        library: LibraryId,
        hash: &[u8],
        placeholder: Vec<u8>,
    ) -> Result<(), StoreError>;
}
