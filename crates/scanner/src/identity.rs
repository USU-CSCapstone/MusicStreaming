//! Stage 4: track identity (`design/scanning.md` §6, `design/identity.md` §1).
//!
//! A read file is bound to a track by its audio key first and its path second, so a file moved,
//! renamed or retagged keeps its track (`requirements/scanning.md` §6), and a copy is a track of
//! its own (§9). This classifies every file that was read; a file skipped at stage 2, or a known
//! file stage 3 cannot read, keeps the track the index holds at its path without reaching it.
//!
//! The decision itself is pure. The scan finds what it is made from: the row stage 2 found at the
//! file's path, the key stage 3 made, and the tracks holding that key whose files are gone, which
//! the scan orders best first (`scan::bind`).

use crate::audio_key::AudioKey;
use crate::store::{IndexedFile, KeyedTrack};
use crate::track::TrackId;

/// What a read file is to the index.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Identity {
    /// Never seen before.
    New,
    /// The track the index holds at the file's path: the same audio retagged or touched, or with
    /// its audio replaced.
    Updated { track_id: TrackId },
    /// A track whose file was elsewhere and is gone from there: the file moved here.
    Moved { track_id: TrackId },
}

/// Decides what a read file is from what the index held at its path in stage 2, `indexed`, its
/// audio key `key`, and the tracks holding that key whose files are gone, `gone`, best first
/// (`design/identity.md` §1, "Binding order at stage 4"):
///
/// 1. the row at its path holds its key: that track;
/// 2. otherwise a gone track holds its key: the first, moved here;
/// 3. otherwise the row at its path, which holds another key or none: that track, its audio
///    replaced;
/// 4. otherwise a new track.
///
/// A file with no key is bound by its path alone and never matched by content, whatever `gone`
/// holds.
pub fn identify(
    indexed: Option<&IndexedFile>,
    key: Option<AudioKey>,
    gone: &[KeyedTrack],
) -> Identity {
    let Some(key) = key else {
        return by_path(indexed);
    };
    match indexed {
        Some(ix) if ix.audio_key == Some(key) => Identity::Updated { track_id: ix.track_id },
        _ => match gone.first() {
            Some(moved) => Identity::Moved { track_id: moved.track_id },
            None => by_path(indexed),
        },
    }
}

/// The track at the file's path, or a new one.
fn by_path(indexed: Option<&IndexedFile>) -> Identity {
    match indexed {
        Some(ix) => Identity::Updated { track_id: ix.track_id },
        None => Identity::New,
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    fn key(byte: u8) -> AudioKey {
        AudioKey::from_bytes([byte; 16])
    }

    /// The row at the file's path: track 1, holding `held`.
    fn at_path(held: Option<AudioKey>) -> IndexedFile {
        IndexedFile {
            track_id: 1,
            size: 1,
            mtime_ms: 1,
            missing: false,
            sidecar_stamp: 0,
            tags_generation: 0,
            audio_key: held,
            audio_key_version: 1,
        }
    }

    /// A gone track `id` elsewhere.
    fn gone(id: TrackId) -> KeyedTrack {
        KeyedTrack {
            track_id: id,
            root: PathBuf::from("/m"),
            path: PathBuf::from("old.flac"),
            size: 1,
            mtime_ms: 1,
            missing: true,
            album: None,
            disc: 0,
            track_number: None,
            title: "old".into(),
        }
    }

    #[test]
    fn the_row_holding_the_key_wins_over_a_gone_track() {
        let ix = at_path(Some(key(1)));
        let found = identify(Some(&ix), Some(key(1)), &[gone(2)]);
        assert_eq!(found, Identity::Updated { track_id: 1 });
    }

    #[test]
    fn a_gone_track_wins_over_the_row_holding_another_key() {
        let ix = at_path(Some(key(9)));
        assert_eq!(
            identify(Some(&ix), Some(key(1)), &[gone(2), gone(3)]),
            Identity::Moved { track_id: 2 }
        );
        let unkeyed = at_path(None);
        assert_eq!(
            identify(Some(&unkeyed), Some(key(1)), &[gone(3)]),
            Identity::Moved { track_id: 3 }
        );
        assert_eq!(identify(None, Some(key(1)), &[gone(4)]), Identity::Moved { track_id: 4 });
    }

    #[test]
    fn with_nothing_gone_the_path_decides() {
        let ix = at_path(Some(key(9)));
        assert_eq!(identify(Some(&ix), Some(key(1)), &[]), Identity::Updated { track_id: 1 });
        assert_eq!(identify(None, Some(key(1)), &[]), Identity::New);
    }

    #[test]
    fn a_file_without_a_key_is_never_matched_by_content() {
        let ix = at_path(None);
        assert_eq!(identify(Some(&ix), None, &[gone(2)]), Identity::Updated { track_id: 1 });
        assert_eq!(identify(None, None, &[gone(2)]), Identity::New);
    }
}
