//! The Jewelcase scanner (`design/scanning.md`).
//!
//! Music on disk becomes rows in the index here, and only here
//! (`requirements/general.md` §3.2). The crate reads and never writes to a
//! library; it persists through the [`Store`] trait the server implements.
//!
//! Layout follows the design: `discover` walks, `tags` reads, `sidecar`
//! resolves, `identity` classifies, `scan` runs the pipeline over a scope,
//! `queue` coalesces triggers into scans, `triggers` feeds the queue from
//! the filesystem watcher and the schedule, and `analysis` is the one decode pass.
//! `jobs` is what analysis and placeholders make of a file they could not decode, `pool` runs
//! them for every library on one set of threads, and `worker` runs each background thread until
//! its owner drops it.
//! `confine` refuses paths through symlinks, which are never followed.
//! `audio_key` keys a file by its audio alone, so a retag or a move keeps its track.
//! [`TagSet`] and [`AudioProperties`] are what `tags` reads from every file,
//! and `lrc` turns synced lyrics into timed lines.

#[cfg(panic = "abort")]
compile_error!("the scanner turns parser panics into problems and needs unwinding");

mod analysis;
mod audio;
mod audio_key;
mod clock;
mod confine;
mod discover;
mod identity;
mod image;
mod jobs;
mod library;
mod lrc;
mod multi_value;
mod placeholders;
mod pool;
mod problems;
mod queue;
mod scan;
mod scope;
mod sidecar;
mod store;
mod tag_set;
mod tags;
#[cfg(feature = "testing")]
pub mod testing;
mod track;
mod triggers;
mod worker;

pub use analysis::fingerprint::{
    FINGERPRINT_MIN_VALUES, FINGERPRINT_SECONDS, Fingerprinted, MATCH_COVERAGE_MIN,
    MATCH_SCORE_MAX, comparable_fingerprint, same_recording, same_recording_of_comparable,
};
pub use analysis::{ANALYZER_VERSION, AnalysisResult, Analyzer};
pub use audio::AudioProperties;
pub use audio_key::{AUDIO_KEY_VERSION, AudioKey, audio_key};
pub use clock::now_ms;
pub use confine::without_links;
pub use image::{ImageInfo, describe as describe_image};
pub use jobs::RunReport;
pub use library::{LibraryConfig, LibraryId};
pub use lrc::SyncedLine;
pub use placeholders::Placeholders;
pub use pool::{Job, Pool};
pub use problems::{Problem, ProblemKind, UNOPENED, UNREAD, group_key as problem_group_key};
pub use queue::{Scanner, ScannerThread};
pub use scan::{Cursor, Scan, ScanId, ScanOptions, ScanProgress, ScanState, Trigger};
pub use scope::{Depth, Scope};
pub use sidecar::{Biography, SidecarImage, SidecarStamp};
pub use store::{
    AnalysisStore, Applied, Batch, FileToDecode, IndexedFile, IndexedFolder, KeyedTrack,
    PickedTrack, PlaceholderStore, ProblemLog, Rekey, Store, StoreError, TagsReread,
};
pub use tag_set::{Lyrics, PartialDate, TagSet, release_kind};
pub use tags::{
    AddedTagType, BUILT_IN_GENERATION, ReadError, TagTypes, read as read_tags, tag_type_keys,
};
pub use track::{Artwork, ArtworkSource, SortKeys, TrackId, TrackRecord};
pub use triggers::{scan_every, watch};
pub use worker::{Stop, Worker};
